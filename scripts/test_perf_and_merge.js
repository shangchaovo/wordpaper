#!/usr/bin/env node
'use strict';

/* Permanent regression suite for v2.7.6:
 *  1. 15-namespace chronological multi-device merge (js/state-merge.js)
 *  2. Legacy mirror conflict auto-reconciliation & bulk dismiss (lib/storage.js)
 *  3. Two live satellites concurrently pushing review + engine + settings -> 0 conflicts
 *     + CSRF-protected DELETE /api/sync/conflicts?all=1
 *  4. Server HTTP gzip compression, static /data/*.json ETag/304, & ?keys= delta state
 *  5. Companion adaptive Patrick JXA loop compilation/symbols & HTTP gzip/ETag
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const StateMerge = require('../js/state-merge');
const { openStorage } = require('../lib/storage');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(err => err ? reject(err) : resolve(port));
    });
  });
}

function rawHttpGet(base, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, base);
    const req = http.request(u, { method: 'GET', headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode || 0,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function waitForHealth(base, child, output, healthPath = '/healthz') {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error('process exited early:\n' + output.join(''));
    try {
      const r = await fetch(base + healthPath);
      if (r.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 70));
  }
  throw new Error('server did not become ready:\n' + output.join(''));
}

async function startServer(port, dataDir, mode) {
  const output = [];
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port),
      HOST: '127.0.0.1',
      WORDPAPER_MODE: mode,
      WORDPAPER_DATA_DIR: dataDir,
      NODE_ENV: 'test',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', c => output.push(c.toString()));
  child.stderr.on('data', c => output.push(c.toString()));
  const base = `http://127.0.0.1:${port}`;
  await waitForHealth(base, child, output, '/healthz');
  return { child, base, output };
}

async function stopChild(child) {
  if (!child || child.exitCode != null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 5000);
    child.once('exit', () => { clearTimeout(t); resolve(); });
  });
}

async function api(base, opts) {
  const r = await fetch(base + opts.path, {
    method: opts.method || 'GET',
    headers: Object.assign(
      { Origin: base },
      opts.cookie ? { Cookie: opts.cookie } : {},
      opts.csrf ? { 'X-CSRF-Token': opts.csrf } : {},
      opts.headers || {},
      opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}
    ),
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let json = null;
  try { json = await r.json(); } catch {}
  return { status: r.status, json, setCookie: r.headers.get('set-cookie') || '' };
}

/* ---------------- 1. 15-Namespace Chronological StateMerge Tests ---------------- */
function testStateMergeAllNamespaces() {
  const T0 = 1_760_000_000_000;
  const T1 = T0 + 10_000;
  const T2 = T0 + 25_000;
  const T3 = T0 + 40_000;

  // 1a. Concurrent review edits to the SAME word at different timestamps:
  // events merged chronologically, newer schedule wins, additive counters preserved.
  const baseWord = {
    word: { word: 'ponder', phonetic: '/ˈpɒndə/', meaning: '沉思' },
    stage: 1,
    due: T0 + 1800_000,
    scheduledAt: T0,
    learnedAt: T0 - 60_000,
    lastSeenAt: T0,
    reviewCount: 1,
    failCount: 0,
    events: [{ type: 'remembered', at: T0, fromStage: 0, toStage: 1 }],
  };
  const localWord = {
    ...baseWord,
    stage: 2,
    due: T1 + 43_200_000,
    scheduledAt: T1,
    lastSeenAt: T1,
    reviewCount: 2,
    events: [...baseWord.events, { type: 'remembered', at: T1, fromStage: 1, toStage: 2 }],
  };
  const remoteWord = {
    ...baseWord,
    stage: 3,
    due: T2 + 86_400_000,
    scheduledAt: T2,
    lastSeenAt: T2,
    reviewCount: 2,
    failCount: 1,
    events: [...baseWord.events, { type: 'fuzzy', at: T2, fromStage: 1, toStage: 3 }],
  };
  const revMerged = StateMerge.merge(
    'review',
    { ielts: { cursor: 1, groups: {}, words: { 'ponder|/ˈpɒndə/': baseWord } } },
    { ielts: { cursor: 2, groups: {}, words: { 'ponder|/ˈpɒndə/': localWord } } },
    { ielts: { cursor: 3, groups: {}, words: { 'ponder|/ˈpɒndə/': remoteWord } } },
    { localUpdatedAt: T1, remoteUpdatedAt: T2 }
  );
  assert.ok(!revMerged.conflict, 'timed concurrent review edits to same word must merge without conflict');
  const mergedPonder = revMerged.value.ielts.words['ponder|/ˈpɒndə/'];
  assert.equal(revMerged.value.ielts.cursor, 3);
  assert.equal(mergedPonder.stage, 3, 'newer T2 schedule must win');
  assert.equal(mergedPonder.due, T2 + 86_400_000);
  assert.equal(mergedPonder.reviewCount, 3, 'reviewCount must add delta from both devices (1 + 1 + 1)');
  assert.equal(mergedPonder.failCount, 1);
  assert.deepEqual(mergedPonder.events.map(e => e.at), [T0, T1, T2], 'events must be unioned & chronologically sorted');

  // 1b. Rule A: real user answer on Mac A beats late automated overdue-demotion on Mac B!
  const localUserAns = {
    ...baseWord,
    stage: 2,
    due: T1 + 43_200_000,
    scheduledAt: T1,
    lastSeenAt: T1,
    reviewCount: 2,
    events: [...baseWord.events, { type: 'remembered', at: T1, fromStage: 1, toStage: 2 }],
  };
  const remoteLateOverdue = {
    ...baseWord,
    stage: 0,
    due: T3 + 300_000,
    scheduledAt: T3,
    overdue: { appliedAt: T3, fromStage: 1, toStage: 0 },
    events: [...baseWord.events, { type: 'overdue-demotion', at: T3, fromStage: 1, toStage: 0, due: baseWord.due, deadline: T3 - 1000 }],
  };
  const ruleA = StateMerge.merge(
    'review',
    { ielts: { cursor: 1, groups: {}, words: { 'ponder|/ˈpɒndə/': baseWord } } },
    { ielts: { cursor: 1, groups: {}, words: { 'ponder|/ˈpɒndə/': localUserAns } } },
    { ielts: { cursor: 1, groups: {}, words: { 'ponder|/ˈpɒndə/': remoteLateOverdue } } },
    { localUpdatedAt: T1, remoteUpdatedAt: T3 }
  );
  assert.ok(!ruleA.conflict);
  const wA = ruleA.value.ielts.words['ponder|/ˈpɒndə/'];
  assert.equal(wA.stage, 2, 'Rule A: real user answer must beat late automated overdue-demotion');
  assert.equal(wA.due, T1 + 43_200_000);

  // 1c. Duplicate same-schedule overdue-demotion events (5s apart on two Macs) deduplicated to 1 keeping earlier at!
  const od1 = {
    ...baseWord,
    stage: 0,
    due: T1 + 300_000,
    scheduledAt: T1,
    overdue: { appliedAt: T1, fromStage: 1, toStage: 0 },
    events: [...baseWord.events, { type: 'overdue-demotion', at: T1, fromStage: 1, toStage: 0, due: baseWord.due, deadline: T1 - 500 }],
  };
  const od2 = {
    ...baseWord,
    stage: 0,
    due: T1 + 305_000,
    scheduledAt: T1 + 5000,
    overdue: { appliedAt: T1 + 5000, fromStage: 1, toStage: 0 },
    events: [...baseWord.events, { type: 'overdue-demotion', at: T1 + 5000, fromStage: 1, toStage: 0, due: baseWord.due, deadline: T1 - 500 }],
  };
  const dedup = StateMerge.merge(
    'review',
    { ielts: { cursor: 1, groups: {}, words: { 'ponder|/ˈpɒndə/': baseWord } } },
    { ielts: { cursor: 1, groups: {}, words: { 'ponder|/ˈpɒndə/': od1 } } },
    { ielts: { cursor: 1, groups: {}, words: { 'ponder|/ˈpɒndə/': od2 } } },
    { localUpdatedAt: T1, remoteUpdatedAt: T1 + 5000 }
  );
  assert.ok(!dedup.conflict);
  const odEvents = dedup.value.ielts.words['ponder|/ˈpɒndə/'].events.filter(e => e.type === 'overdue-demotion');
  assert.equal(odEvents.length, 1, 'duplicate same-schedule overdue-demotion must dedup to 1 event');
  assert.equal(odEvents[0].at, T1, 'dedup must keep the earlier overdue-demotion timestamp');

  // 1d. Untimed review fixture guard still returns conflict (test_desktop_sync compatibility)
  const untimed = StateMerge.merge(
    'review',
    { ielts: { words: { 'a|': { stage: 0, due: 0 } } } },
    { ielts: { words: { 'a|': { stage: 1, due: 0 } } } },
    { ielts: { words: { 'a|': { stage: 2, due: 1000 } } } }
  );
  assert.equal(untimed.conflict, true, 'untimed same-word review conflict must remain protected');

  // 1e. dailyPlan, knownWords, engine, settings (LWW + podcastPrefs sets + delete-vs-edit guard), cursors & simple LWW
  const dp = StateMerge.merge(
    'dailyPlan',
    { enabled: true, dailyTarget: 20, activityStartedAt: T0, checkins: { '2026-12-07': true }, learnedByDay: { '2026-12-08': 5 } },
    { enabled: true, dailyTarget: 30, activityStartedAt: T0 - 5000, checkins: { '2026-12-07': true, '2026-12-08': true }, learnedByDay: { '2026-12-08': 12, '2026-12-09': 3 } },
    { enabled: true, dailyTarget: 25, activityStartedAt: T0, checkins: { '2026-12-07': true, '2026-12-09': true }, learnedByDay: { '2026-12-08': 9, '2026-12-09': 8 } },
    { localUpdatedAt: T2, remoteUpdatedAt: T1 }
  );
  assert.ok(!dp.conflict);
  assert.equal(dp.value.dailyTarget, 30, 'newer local dailyTarget wins');
  assert.equal(dp.value.activityStartedAt, T0 - 5000, 'min(activityStartedAt) preserved');
  assert.deepEqual(Object.keys(dp.value.checkins).sort(), ['2026-12-07', '2026-12-08', '2026-12-09']);
  assert.equal(dp.value.learnedByDay['2026-12-08'], 12);
  assert.equal(dp.value.learnedByDay['2026-12-09'], 8);

  const kw = StateMerge.merge(
    'knownWords',
    { ielts: ['alpha', 'beta'] },
    { ielts: ['alpha', 'gamma'] },
    { ielts: ['alpha', 'beta', 'delta'] }
  );
  assert.ok(!kw.conflict);
  assert.deepEqual(new Set(kw.value.ielts), new Set(['alpha', 'gamma', 'delta']));

  const eng = StateMerge.merge(
    'engine',
    { lastDay: '2026-12-08', frozen: { library: 'ielts', dateStr: '2026-12-08', words: ['a'], updatedAt: T0 } },
    { lastDay: '2026-12-09', frozen: { library: 'ielts', dateStr: '2026-12-09', words: ['b'], updatedAt: T2 } },
    { lastDay: '2026-12-09', frozen: { library: 'ielts', dateStr: '2026-12-09', words: ['c'], updatedAt: T1 } },
    { localUpdatedAt: T2, remoteUpdatedAt: T1 }
  );
  assert.ok(!eng.conflict);
  assert.deepEqual(eng.value.frozen.words, ['b'], 'newer frozen.updatedAt must win');

  const st = StateMerge.merge(
    'settings',
    { theme: 'pearl', fontScale: 1, podcastPrefs: { autoSkipAd: true, ignoredVocabWords: ['guy'], pinnedVocabWords: ['ponder'] } },
    { theme: 'darkliquid', fontScale: 1.2, podcastPrefs: { autoSkipAd: true, ignoredVocabWords: ['guy', 'movie'], pinnedVocabWords: ['ponder'] } },
    { theme: 'cream', fontScale: 1, podcastPrefs: { autoSkipAd: false, ignoredVocabWords: ['guy'], pinnedVocabWords: ['ponder', 'miracle'] } },
    { localUpdatedAt: T2, remoteUpdatedAt: T1 }
  );
  assert.ok(!st.conflict);
  assert.equal(st.value.theme, 'darkliquid', 'same-key settings edit resolves via LWW timestamp');
  assert.equal(st.value.fontScale, 1.2);
  assert.equal(st.value.podcastPrefs.autoSkipAd, false);
  assert.deepEqual(new Set(st.value.podcastPrefs.ignoredVocabWords), new Set(['guy', 'movie']));
  assert.deepEqual(new Set(st.value.podcastPrefs.pinnedVocabWords), new Set(['ponder', 'miracle']));

  // Settings delete-vs-edit still conflicts (test_pairing.js compatibility)
  const stDel = StateMerge.merge(
    'settings',
    { theme: 'cream', customTitle: 'A' },
    { theme: 'cream' },
    { theme: 'cream', customTitle: 'B' },
    { localUpdatedAt: T2, remoteUpdatedAt: T1 }
  );
  assert.equal(stDel.conflict, true, 'delete-vs-edit on settings key must still report conflict');

  // Noise / UI / cursor namespaces never conflict
  for (const [ns, base, loc, rem] of [
    ['uiTheme', 'liquid', 'darkliquid', 'liquid'],
    ['moduleLayout', { a: 1 }, { a: 2 }, { a: 3 }],
    ['hiddenModules', ['x'], ['y'], ['z']],
    ['petMemoryCursor', { streamId: 's1', lastId: 10 }, { streamId: 's1', lastId: 25 }, { streamId: 's1', lastId: 18 }],
    ['petSyncCursor', { epoch: 2, library: 'ielts' }, { epoch: 5, library: 'ielts' }, { epoch: 4, library: 'ielts' }],
    ['seeded', false, true, false],
    ['dragHint', false, false, true],
  ]) {
    const res = StateMerge.merge(ns, base, loc, rem, { localUpdatedAt: T2, remoteUpdatedAt: T1 });
    assert.ok(!res.conflict, `${ns} must merge conflict-free`);
  }
  console.log('PASS 15-namespace chronological StateMerge (review Rule A/dedup/timed, dailyPlan, knownWords, engine, settings, cursors)');
}

/* ---------------- 2. Storage Legacy Conflict Reconciliation & Bulk Dismiss ---------------- */
function testStorageConflictReconciliation() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-reconcile-'));
  const storage = openStorage(tmpDir);
  try {
    const user = storage.createUser('reconcile_u', 'reconcile_u', 'mirror$locked');
    const pair = { url: 'https://cloud.example', user: { id: 99 }, localUserId: user.id };
    storage.metaSet('upstream_pairing', JSON.stringify(pair));

    const T0 = Date.now() - 60_000;
    const T1 = T0 + 15_000;
    const baseReview = {
      ielts: {
          cursor: 1,
          groups: {},
          words: {
            'ponder|': { word: { word: 'ponder' }, stage: 1, due: T0 + 1800_000, scheduledAt: T0, lastSeenAt: T0, reviewCount: 1, events: [{ type: 'remembered', at: T0 }] },
        },
      },
    };
    const conflictReview = {
      ielts: {
          cursor: 2,
          groups: {},
          words: {
            'ponder|': { word: { word: 'ponder' }, stage: 2, due: T1 + 43_200_000, scheduledAt: T1, lastSeenAt: T1, reviewCount: 2, events: [{ type: 'remembered', at: T0 }, { type: 'remembered', at: T1 }] },
        },
      },
    };
    storage.putState(user.id, 'review', baseReview, 0);
    storage.putState(user.id, 'dailyPlan', { checkins: { '2026-12-08': true }, learnedByDay: { '2026-12-08': 5 } }, 0);
    storage.putState(user.id, 'settings', { theme: 'pearl' }, 0);

    const { createHash, randomUUID } = require('node:crypto');
    const owner = createHash('sha256').update(JSON.stringify([pair.url, pair.user.id])).digest('hex');
    const prefix = `mirror_conflict:${owner}:`;
    const addConflict = (ns, value, savedAt) => {
      storage.metaSet(prefix + randomUUID(), JSON.stringify({ namespace: ns, savedAt, value }));
    };
    addConflict('petMemoryCursor', { streamId: 'old', lastId: 12 }, T0);
    addConflict('engine', { lastDay: '2026-12-08' }, T0);
    addConflict('uiTheme', 'darkliquid', T0);
    addConflict('review', conflictReview, T1);
    addConflict('dailyPlan', { checkins: { '2026-12-09': true }, learnedByDay: { '2026-12-08': 11, '2026-12-09': 4 } }, T1);
    addConflict('settings', { theme: 'cream' }, T1);
    addConflict('reminders', [{ id: 'r1', text: 'study' }], T1);

    assert.equal(storage.mirrorConflicts(user.id, true), 7);

    const r1 = storage.reconcileMirrorConflicts(user.id);
    assert.equal(r1.cleared, 5, 'must clear 3 noise + 2 mergeable conflicts');
    assert.equal(r1.merged, 2, 'must merge review + dailyPlan into live state');

    const remaining = storage.mirrorConflicts(user.id);
    assert.deepEqual(remaining.map(c => c.namespace).sort(), ['reminders', 'settings']);

    const live = storage.getState(user.id);
    assert.equal(live.state.review.ielts.words['ponder|'].stage, 2);
    assert.deepEqual(Object.keys(live.state.dailyPlan.checkins).sort(), ['2026-12-08', '2026-12-09']);
    assert.equal(live.state.dailyPlan.learnedByDay['2026-12-08'], 11);
    const q = JSON.parse(storage.metaGet('upstream_queue') || '{}');
    assert.ok(q.review && q.dailyPlan, 'merged review & dailyPlan must be queued for upstream push');

    const r2 = storage.reconcileMirrorConflicts(user.id);
    assert.equal(r2.cleared, 0);
    assert.equal(r2.merged, 0);

    storage.dismissAllMirrorConflicts(user.id);
    assert.equal(storage.mirrorConflicts(user.id, true), 0);
  } finally {
    storage.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('PASS storage.reconcileMirrorConflicts (noise pruned, review+dailyPlan merged & queued, settings/reminders kept, idempotent) + dismissAllMirrorConflicts');
}

/* ---------------- 3 & 4. Two Live Satellites Concurrent Push + HTTP Gzip/ETag/?keys= ---------------- */
async function testTwoSatellitesAndHttpPerf() {
  const upPort = await freePort();
  const satAPort = await freePort();
  const satBPort = await freePort();
  const dirUp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-v276-up-'));
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-v276-sata-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-v276-satb-'));

  let up = null, satA = null, satB = null;
  try {
    up = await startServer(upPort, dirUp, 'public');
    satA = await startServer(satAPort, dirA, 'local');
    satB = await startServer(satBPort, dirB, 'local');

    const reg = await api(up.base, { method: 'POST', path: '/api/auth/register', body: { username: 'dual_user', password: 'dual-device-password' } });
    assert.equal(reg.status, 201);
    const upAuth = { cookie: reg.setCookie.split(';')[0], csrf: reg.json.csrfToken };

    const T0 = Date.now() - 60_000;
    const fillerWords = {};
    for (let i = 0; i < 30; i++) {
      fillerWords[`word${i}|`] = { word: { word: `word${i}`, meaning: `释义 ${i} 示例文本用于测试压缩` }, stage: 1, due: T0 + 3600_000, scheduledAt: T0, lastSeenAt: T0, reviewCount: 1, events: [{ type: 'remembered', at: T0 }] };
    }
    fillerWords['ponder|'] = { word: { word: 'ponder', meaning: '沉思' }, stage: 1, due: T0 + 1800_000, scheduledAt: T0, lastSeenAt: T0, reviewCount: 1, events: [{ type: 'remembered', at: T0 }] };

    assert.equal((await api(up.base, { method: 'PUT', path: '/api/state/review', cookie: upAuth.cookie, csrf: upAuth.csrf, body: { value: { ielts: { cursor: 1, groups: {}, words: fillerWords } }, expectedRevision: 0 } })).status, 200);
    assert.equal((await api(up.base, { method: 'PUT', path: '/api/state/engine', cookie: upAuth.cookie, csrf: upAuth.csrf, body: { value: { lastDay: '2026-12-08', frozen: { library: 'ielts', dateStr: '2026-12-08', words: ['ponder'], updatedAt: T0 } }, expectedRevision: 0 } })).status, 200);
    assert.equal((await api(up.base, { method: 'PUT', path: '/api/state/settings', cookie: upAuth.cookie, csrf: upAuth.csrf, body: { value: { theme: 'pearl', podcastPrefs: { ignoredVocabWords: ['guy'], pinnedVocabWords: [] } }, expectedRevision: 0 } })).status, 200);

    // 4a. Server HTTP gzip + Vary + ?keys= delta state + static ETag/304
    const gzState = await rawHttpGet(up.base, '/api/state', { Cookie: upAuth.cookie, 'Accept-Encoding': 'gzip' });
    assert.equal(gzState.status, 200);
    assert.equal(gzState.headers['content-encoding'], 'gzip', 'GET /api/state >= 1KB must gzip when Accept-Encoding: gzip');
    assert.ok(String(gzState.headers['vary'] || '').toLowerCase().includes('accept-encoding'));
    const unzippedState = JSON.parse(zlib.gunzipSync(gzState.body).toString('utf8'));
    assert.ok(unzippedState.state.review && unzippedState.state.settings && unzippedState.state.engine);

    const deltaState = await api(up.base, { path: '/api/state?keys=review', cookie: upAuth.cookie });
    assert.equal(deltaState.status, 200);
    assert.equal(deltaState.json.partial, true);
    assert.deepEqual(Object.keys(deltaState.json.state), ['review']);

    const badKeys = await api(up.base, { path: '/api/state?keys=not_a_namespace', cookie: upAuth.cookie });
    assert.equal(badKeys.status, 400);

    const staticGz = await rawHttpGet(up.base, '/data/words_ielts.json', { 'Accept-Encoding': 'gzip' });
    assert.equal(staticGz.status, 200);
    assert.equal(staticGz.headers['content-encoding'], 'gzip');
    assert.ok(staticGz.headers['etag'], '/data/words_ielts.json must include ETag');
    const inflatedWords = JSON.parse(zlib.gunzipSync(staticGz.body).toString('utf8'));
    assert.ok(Array.isArray(inflatedWords) && inflatedWords.length > 100);

    const static304 = await rawHttpGet(up.base, '/data/words_ielts.json', { 'Accept-Encoding': 'gzip', 'If-None-Match': staticGz.headers['etag'] });
    assert.equal(static304.status, 304, 'matching If-None-Match must return 304 Not Modified');
    assert.equal(static304.body.length, 0);

    // 3a. Pair both satellites to upstream & concurrently push review + engine + settings
    const pA = await api(satA.base, { method: 'POST', path: '/api/pair', body: { url: up.base, identifier: 'dual_user', password: 'dual-device-password' } });
    const pB = await api(satB.base, { method: 'POST', path: '/api/pair', body: { url: up.base, identifier: 'dual_user', password: 'dual-device-password' } });
    assert.equal(pA.status, 200);
    assert.equal(pB.status, 200);
    const authA = { cookie: pA.setCookie.split(';')[0], csrf: pA.json.csrfToken };
    const authB = { cookie: pB.setCookie.split(';')[0], csrf: pB.json.csrfToken };

    const snapA0 = (await api(satA.base, { path: '/api/state', cookie: authA.cookie })).json;
    const snapB0 = (await api(satB.base, { path: '/api/state', cookie: authB.cookie })).json;

    const T1 = Date.now() - 5000;
    const T2 = Date.now() - 1000;
    const revA = structuredClone(snapA0.state.review);
    revA.ielts.words['ponder|'] = {
      ...revA.ielts.words['ponder|'],
      stage: 2, due: T1 + 43_200_000, scheduledAt: T1, lastSeenAt: T1, reviewCount: 2,
      events: [...revA.ielts.words['ponder|'].events, { type: 'remembered', at: T1, fromStage: 1, toStage: 2 }],
    };
    const revB = structuredClone(snapB0.state.review);
    revB.ielts.words['ponder|'] = {
      ...revB.ielts.words['ponder|'],
      stage: 3, due: T2 + 86_400_000, scheduledAt: T2, lastSeenAt: T2, reviewCount: 2,
      events: [...revB.ielts.words['ponder|'].events, { type: 'remembered', at: T2, fromStage: 1, toStage: 3 }],
    };

    const engA = { lastDay: '2026-12-09', frozen: { library: 'ielts', dateStr: '2026-12-09', words: ['alpha'], updatedAt: T1 } };
    const engB = { lastDay: '2026-12-09', frozen: { library: 'ielts', dateStr: '2026-12-09', words: ['beta'], updatedAt: T2 } };

    const setA = { theme: 'pearl', podcastPrefs: { ignoredVocabWords: ['guy', 'movie'], pinnedVocabWords: [] } };
    const setB = { theme: 'pearl', podcastPrefs: { ignoredVocabWords: ['guy'], pinnedVocabWords: ['ponder'] } };

    const [rRevA, rRevB, rEngA, rEngB, rSetA, rSetB] = await Promise.all([
      api(satA.base, { method: 'PUT', path: '/api/state/review', cookie: authA.cookie, csrf: authA.csrf, body: { value: revA, expectedRevision: snapA0.revisions.review } }),
      api(satB.base, { method: 'PUT', path: '/api/state/review', cookie: authB.cookie, csrf: authB.csrf, body: { value: revB, expectedRevision: snapB0.revisions.review } }),
      api(satA.base, { method: 'PUT', path: '/api/state/engine', cookie: authA.cookie, csrf: authA.csrf, body: { value: engA, expectedRevision: snapA0.revisions.engine } }),
      api(satB.base, { method: 'PUT', path: '/api/state/engine', cookie: authB.cookie, csrf: authB.csrf, body: { value: engB, expectedRevision: snapB0.revisions.engine } }),
      api(satA.base, { method: 'PUT', path: '/api/state/settings', cookie: authA.cookie, csrf: authA.csrf, body: { value: setA, expectedRevision: snapA0.revisions.settings } }),
      api(satB.base, { method: 'PUT', path: '/api/state/settings', cookie: authB.cookie, csrf: authB.csrf, body: { value: setB, expectedRevision: snapB0.revisions.settings } }),
    ]);
    for (const r of [rRevA, rRevB, rEngA, rEngB, rSetA, rSetB]) {
      assert.equal(r.status, 200, `concurrent satellite PUT should auto-merge with 200, got ${r.status}: ${JSON.stringify(r.json)}`);
    }

    const finalA = (await api(satA.base, { path: '/api/state', cookie: authA.cookie })).json;
    const finalB = (await api(satB.base, { path: '/api/state', cookie: authB.cookie })).json;
    assert.equal(finalA.conflictCount, 0, 'satA must have 0 conflicts after concurrent edits');
    assert.equal(finalB.conflictCount, 0, 'satB must have 0 conflicts after concurrent edits');
    assert.equal(finalA.state.review.ielts.words['ponder|'].stage, 3);
    assert.equal(finalB.state.review.ielts.words['ponder|'].stage, 3);
    assert.equal(finalA.state.review.ielts.words['ponder|'].events.length, 3, 'both concurrent review events must survive');
    assert.deepEqual(finalA.state.engine.frozen.words, ['beta'], 'newer frozen.updatedAt must win');
    assert.deepEqual(new Set(finalA.state.settings.podcastPrefs.ignoredVocabWords), new Set(['guy', 'movie']));
    assert.deepEqual(new Set(finalA.state.settings.podcastPrefs.pinnedVocabWords), new Set(['ponder']));

    // 3b. DELETE /api/sync/conflicts?all=1 CSRF protection & bulk clear
    const delNoCsrf = await api(satA.base, { method: 'DELETE', path: '/api/sync/conflicts?all=1', cookie: authA.cookie });
    assert.equal(delNoCsrf.status, 403, 'DELETE /api/sync/conflicts?all=1 must require CSRF');
    const delOk = await api(satA.base, { method: 'DELETE', path: '/api/sync/conflicts?all=1', cookie: authA.cookie, csrf: authA.csrf });
    assert.equal(delOk.status, 200);
    assert.equal(delOk.json.ok, true);
  } finally {
    await stopChild(satA?.child);
    await stopChild(satB?.child);
    await stopChild(up?.child);
    fs.rmSync(dirUp, { recursive: true, force: true });
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
  console.log('PASS 2-satellite concurrent push (0 conflicts) + DELETE /api/sync/conflicts?all=1 + HTTP gzip/ETag 304/?keys=');
}

/* ---------------- 5. Companion Adaptive Patrick JXA Loop & HTTP Gzip/ETag ---------------- */
async function testCompanionAdaptiveLoopAndCompression() {
  const src = fs.readFileSync(path.join(ROOT, 'companion.js'), 'utf8');
  const jxaPetSrc = fs.readFileSync(path.join(ROOT, 'lib/companion/jxa-pet.js'), 'utf8');
  const secHttpSrc = fs.readFileSync(path.join(ROOT, 'lib/companion/security-http.js'), 'utf8');
  const combined = src + '\n' + jxaPetSrc + '\n' + secHttpSrc;
  assert.ok(combined.includes('MAIN_BASE_SEC'), 'companion/jxa-pet must define adaptive MAIN_BASE_SEC');
  assert.ok(combined.includes('wakeMainLoop'), 'companion/jxa-pet must define wakeMainLoop');
  assert.ok(combined.includes('syncGripDisplay'), 'companion/jxa-pet must define dirty-checked syncGripDisplay');
  assert.ok(combined.includes('sendCompressed'), 'companion/security-http must define sendCompressed gzip helper');
  assert.ok(combined.includes('distantFuture'), 'companion/jxa-pet poll timers must park at NSDate.distantFuture when idle');
  new vm.Script(src, { filename: 'companion.js' });
  new vm.Script(jxaPetSrc, { filename: 'lib/companion/jxa-pet.js' });
  new vm.Script(secHttpSrc, { filename: 'lib/companion/security-http.js' });

  // Live companion HTTP gzip + ETag/304 check
  const compPort = await freePort();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-comp-v276-'));
  const output = [];
  const child = spawn(process.execPath, ['companion.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      WORDPAPER_TEST_MODE: '1',
      WORDPAPER_PORT: String(compPort),
      WORDPAPER_COMPANION_DATA_DIR: temp,
      WORDPAPER_STATE_PATH: path.join(temp, 'state.json'),
      WORDPAPER_CONFIG_PATH: path.join(temp, 'config.json'),
      WORDPAPER_CUSTOM_WORDS_PATH: path.join(temp, 'custom-words.json'),
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', c => output.push(c.toString()));
  child.stderr.on('data', c => output.push(c.toString()));
  const base = `http://127.0.0.1:${compPort}`;
  try {
    await waitForHealth(base, child, output, '/status.json');
    const gz = await rawHttpGet(base, '/data/words_ielts.json', { 'Accept-Encoding': 'gzip' });
    assert.equal(gz.status, 200);
    assert.equal(gz.headers['content-encoding'], 'gzip', 'companion static /data/*.json must support gzip');
    assert.ok(gz.headers['etag'], 'companion static /data/*.json must return ETag');
    const decoded = JSON.parse(zlib.gunzipSync(gz.body).toString('utf8'));
    assert.ok(Array.isArray(decoded) && decoded.length > 100);

    const notMod = await rawHttpGet(base, '/data/words_ielts.json', { 'Accept-Encoding': 'gzip', 'If-None-Match': gz.headers['etag'] });
    assert.equal(notMod.status, 304, 'companion must return 304 on matching If-None-Match');
  } finally {
    await stopChild(child);
    fs.rmSync(temp, { recursive: true, force: true });
  }
  console.log('PASS companion adaptive Patrick JXA symbols + live gzip/ETag 304');
}

(async () => {
  testStateMergeAllNamespaces();
  testStorageConflictReconciliation();
  await testTwoSatellitesAndHttpPerf();
  await testCompanionAdaptiveLoopAndCompression();
  console.log('✓ test_perf_and_merge passed');
})().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
