'use strict';
const policy = require('../js/srs-policy');

// Cache { raw, revision, nextDeadline } per (db, userId) so periodic 30s ticks
// skip both JSON.parse and BEGIN IMMEDIATE write locks when nothing is due.
const reconcileCache = new WeakMap();

function getCacheBucket(db) {
  let map = reconcileCache.get(db);
  if (!map) {
    map = new Map();
    reconcileCache.set(db, map);
  }
  return map;
}

function parseReviewJson(raw) {
  if (!raw) return {};
  const value = JSON.parse(raw);
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function earliestDeadline(all, now) {
  let min = Infinity;
  for (const bucket of Object.values(all || {})) {
    if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
    for (const group of Object.values(bucket.groups || {})) {
      if (!Array.isArray(group?.words)) continue;
      for (const word of group.words) {
        if (!word || !word.word) continue;
        const key = String(word.word) + '|' + String(word.meaning || '');
        if (!bucket.words || !bucket.words[key]) return 0;
      }
    }
    for (const item of Object.values(bucket.words || {})) {
      const info = policy.status(item, now);
      if (info && !info.handled && Number.isFinite(info.deadline) && info.deadline < min) {
        min = info.deadline;
      }
    }
  }
  return min;
}

// The server and companion share this transaction. Polling or concurrent
// readers cannot demote the same missed review twice, or overwrite an answer.
function reconcile(db, userId, now = Date.now()) {
  // Older SQLite wrappers expose only exec/prepare. A savepoint works both
  // inside their caller's transaction and as their outermost transaction.
  const useSavepoint = db.isTransaction !== false;
  const cacheBucket = !useSavepoint ? getCacheBucket(db) : null;
  const cacheKey = String(userId);

  if (!useSavepoint) {
    const readRow = db.prepare("SELECT value_json, revision FROM user_state WHERE user_id=? AND namespace='review'").get(userId);
    if (!readRow) {
      cacheBucket.delete(cacheKey);
      return { all: {}, changes: [] };
    }
    const cached = cacheBucket.get(cacheKey);
    if (cached && cached.raw === readRow.value_json && cached.revision === readRow.revision && now < cached.nextDeadline) {
      const raw = readRow.value_json;
      return {
        get all() { return parseReviewJson(raw); },
        changes: [],
      };
    }
    const previewAll = parseReviewJson(readRow.value_json);
    const previewChanges = policy.apply(previewAll, now);
    if (!previewChanges.length) {
      cacheBucket.set(cacheKey, {
        raw: readRow.value_json,
        revision: readRow.revision,
        nextDeadline: earliestDeadline(previewAll, now),
      });
      return { all: previewAll, changes: [] };
    }
  }

  if (useSavepoint) db.exec('SAVEPOINT review_policy');
  else if (db.beginUserState) db.beginUserState(userId);
  else db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare("SELECT value_json, revision FROM user_state WHERE user_id=? AND namespace='review'").get(userId);
    const all = parseReviewJson(row ? row.value_json : null);
    const changes = policy.apply(all, now);
    let finalRaw = row ? row.value_json : null;
    let finalRev = row ? row.revision : 0;
    if (changes.length) {
      finalRaw = JSON.stringify(all);
      finalRev = Number(row.revision) + 1;
      db.prepare("UPDATE user_state SET value_json=?, revision=revision+1, updated_at=? WHERE user_id=? AND namespace='review'")
        .run(finalRaw, now, userId);
      const paired = db.prepare("SELECT value FROM app_meta WHERE key='upstream_pairing'").get();
      if (paired && Number(JSON.parse(paired.value).localUserId) === Number(userId)) {
        const queued = db.prepare("SELECT value FROM app_meta WHERE key='upstream_queue'").get();
        const queue = queued ? JSON.parse(queued.value) : {};
        const entry = queue.review || { baseRevision: Number(row.revision), baseValue: JSON.parse(row.value_json) };
        queue.review = { ...entry, value: all };
        db.prepare("INSERT INTO app_meta(key,value) VALUES('upstream_queue',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(queue));
      }
    }
    db.exec(useSavepoint ? 'RELEASE review_policy' : 'COMMIT');
    if (cacheBucket && finalRaw != null) {
      cacheBucket.set(cacheKey, {
        raw: finalRaw,
        revision: finalRev,
        nextDeadline: earliestDeadline(all, now),
      });
    }
    return { all, changes };
  } catch (error) {
    try {
      db.exec(useSavepoint ? 'ROLLBACK TO review_policy; RELEASE review_policy' : 'ROLLBACK');
    } catch {}
    throw error;
  }
}
module.exports = { reconcile };
