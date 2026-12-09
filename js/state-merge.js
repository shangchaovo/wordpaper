/* Chronological, conflict-minimizing 3-way and baseless state merge across all
 * 15 WordPaper namespaces. Preserves genuine delete-vs-edit and untimed
 * ambiguous conflicts for recovery while resolving multi-device concurrent
 * activity deterministically by timestamp. */
(function (root) {
  'use strict';

  const conflict = Symbol('conflict');
  const equal = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const posNum = value => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const own = (obj, key) => (obj && Object.hasOwn(obj, key) ? obj[key] : undefined);

  function getLearningActivity() {
    if (typeof module !== 'undefined' && module.exports) {
      try { return require('./learning-activity'); } catch { return null; }
    }
    return root && root.LearningActivity ? root.LearningActivity : null;
  }

  function preferLocal(meta) {
    const l = posNum(meta?.localUpdatedAt);
    const r = posNum(meta?.remoteUpdatedAt);
    if (l > 0 && r > 0) return l >= r;
    if (l > 0) return true;
    if (r > 0) return false;
    return true;
  }

  function hasMetaTimestamp(meta) {
    return posNum(meta?.localUpdatedAt) > 0 || posNum(meta?.remoteUpdatedAt) > 0;
  }

  function mergeStringSet(baseArr, localArr, remoteArr) {
    const lList = Array.isArray(localArr) ? localArr : [];
    const rList = Array.isArray(remoteArr) ? remoteArr : [];
    if (!Array.isArray(baseArr)) {
      const seen = new Set();
      const out = [];
      for (const item of [...lList, ...rList]) {
        if (typeof item !== 'string' || seen.has(item)) continue;
        seen.add(item);
        out.push(item);
      }
      return out;
    }
    const baseSet = new Set(baseArr);
    const localSet = new Set(lList);
    const remoteSet = new Set(rList);
    const keep = new Set();
    for (const item of baseSet) {
      if (localSet.has(item) && remoteSet.has(item)) keep.add(item);
    }
    for (const item of lList) {
      if (!baseSet.has(item)) keep.add(item);
    }
    for (const item of rList) {
      if (!baseSet.has(item)) keep.add(item);
    }
    const seen = new Set();
    const out = [];
    for (const item of [...lList, ...rList]) {
      if (typeof item !== 'string' || !keep.has(item) || seen.has(item)) continue;
      seen.add(item);
      out.push(item);
    }
    return out;
  }

  // ── Review per-word chronological merge ───────────────────────────────────
  function isUserReviewEvent(ev) {
    return Boolean(ev && typeof ev === 'object' && ev.type !== 'overdue-demotion' && ev.type !== 'legacy' && posNum(ev.at) > 0);
  }

  function petQuizAt(pq) {
    if (!record(pq)) return 0;
    return Math.max(posNum(pq.lastAt), posNum(pq.at));
  }

  function hasWordTimestamp(w) {
    if (!record(w)) return false;
    if (posNum(w.lastSeenAt) > 0 || posNum(w.scheduledAt) > 0 || posNum(w.learnedAt) > 0) return true;
    if (posNum(w.overdue?.appliedAt) > 0 || posNum(w.lastUndo?.at) > 0 || petQuizAt(w.petQuiz) > 0) return true;
    if (Array.isArray(w.events) && w.events.some(ev => ev && typeof ev === 'object' && posNum(ev.at) > 0)) return true;
    return false;
  }

  function maxUserEventAt(w) {
    let best = 0;
    if (Array.isArray(w?.events)) {
      for (const ev of w.events) {
        if (isUserReviewEvent(ev)) best = Math.max(best, posNum(ev.at));
      }
    }
    return best;
  }

  function wordAnyAt(w) {
    let best = Math.max(
      posNum(w?.scheduledAt),
      posNum(w?.overdue?.appliedAt),
      posNum(w?.lastSeenAt),
      posNum(w?.learnedAt),
      posNum(w?.lastUndo?.at),
      petQuizAt(w?.petQuiz),
    );
    if (Array.isArray(w?.events)) {
      for (const ev of w.events) {
        if (ev && typeof ev === 'object') best = Math.max(best, posNum(ev.at));
      }
    }
    return best;
  }

  function mergeReviewEvents(localEvents, remoteEvents) {
    const exactMap = new Map();
    const overdueMap = new Map();
    const combined = [
      ...(Array.isArray(localEvents) ? localEvents : []),
      ...(Array.isArray(remoteEvents) ? remoteEvents : []),
    ];
    for (const ev of combined) {
      if (!ev || typeof ev !== 'object') continue;
      const type = String(ev.type || '');
      const at = Number(ev.at) || 0;
      if (type === 'overdue-demotion') {
        const schedKey = `${Number(ev.fromStage)}|${Number(ev.toStage)}|${Number(ev.due)}|${Number(ev.deadline)}`;
        const prev = overdueMap.get(schedKey);
        if (!prev || (at > 0 && (posNum(prev.at) === 0 || at < posNum(prev.at)))) {
          overdueMap.set(schedKey, ev);
        }
        continue;
      }
      const key = `${type}|${at}`;
      if (!exactMap.has(key)) exactMap.set(key, ev);
    }
    const merged = [...exactMap.values(), ...overdueMap.values()];
    merged.sort((a, b) => {
      const diff = (Number(a.at) || 0) - (Number(b.at) || 0);
      if (diff !== 0) return diff;
      return String(a.type || '').localeCompare(String(b.type || ''));
    });
    return merged.slice(-64);
  }

  function mergeReviewWord(baseWord, localWord, remoteWord, meta) {
    if (!record(localWord) || !record(remoteWord)) return conflict;
    // Preserve atomic conflict guard when neither side carries real timestamps
    // (e.g. untimed synthetic schedule/undo fixtures).
    if (!hasWordTimestamp(localWord) && !hasWordTimestamp(remoteWord)) return conflict;

    const mergedEvents = mergeReviewEvents(localWord.events, remoteWord.events);
    const baseUserEventAt = maxUserEventAt(baseWord);
    const baseSeenAt = posNum(baseWord?.lastSeenAt);
    const baseUserAt = Math.max(baseUserEventAt, posNum(baseWord?.lastUndo?.at), baseSeenAt, petQuizAt(baseWord?.petQuiz));

    const sideUserAt = w => {
      const seen = posNum(w.lastSeenAt);
      return Math.max(
        maxUserEventAt(w),
        posNum(w.lastUndo?.at),
        petQuizAt(w.petQuiz),
        seen > baseSeenAt ? seen : 0,
      );
    };
    const localUserAt = sideUserAt(localWord);
    const remoteUserAt = sideUserAt(remoteWord);
    const localAnyAt = wordAnyAt(localWord);
    const remoteAnyAt = wordAnyAt(remoteWord);

    const localHasNewUser = localUserAt > baseUserAt;
    const remoteHasNewUser = remoteUserAt > baseUserAt;
    const isOnlyOverdue = (w, hasNewUser) => (
      !hasNewUser &&
      record(w.overdue) &&
      !equal(w.overdue, baseWord?.overdue) &&
      posNum(w.scheduledAt) === posNum(baseWord?.scheduledAt) &&
      !w.manualMastered
    );
    const localOnlyOverdue = isOnlyOverdue(localWord, localHasNewUser);
    const remoteOnlyOverdue = isOnlyOverdue(remoteWord, remoteHasNewUser);

    let winnerSide = 'remote';
    // Rule A: real user action always beats a late automated overdue-demotion.
    if (localHasNewUser && remoteOnlyOverdue) {
      winnerSide = 'local';
    } else if (remoteHasNewUser && localOnlyOverdue) {
      winnerSide = 'remote';
    } else if (localUserAt !== remoteUserAt) {
      // Rule B: chronological comparison with deterministic tie-breakers.
      winnerSide = localUserAt > remoteUserAt ? 'local' : 'remote';
    } else if (localAnyAt !== remoteAnyAt) {
      winnerSide = localAnyAt > remoteAnyAt ? 'local' : 'remote';
    } else if (posNum(meta?.localUpdatedAt) !== posNum(meta?.remoteUpdatedAt) && hasMetaTimestamp(meta)) {
      winnerSide = preferLocal(meta) ? 'local' : 'remote';
    } else if ((Number(localWord.stage) || 0) !== (Number(remoteWord.stage) || 0)) {
      winnerSide = (Number(localWord.stage) || 0) > (Number(remoteWord.stage) || 0) ? 'local' : 'remote';
    } else if ((Number(localWord.due) || 0) !== (Number(remoteWord.due) || 0)) {
      winnerSide = (Number(localWord.due) || 0) > (Number(remoteWord.due) || 0) ? 'local' : 'remote';
    } else {
      winnerSide = 'remote';
    }

    const winner = winnerSide === 'local' ? localWord : remoteWord;
    const loser = winnerSide === 'local' ? remoteWord : localWord;
    const winnerUserAt = winnerSide === 'local' ? localUserAt : remoteUserAt;

    const out = { ...winner };
    if (record(out.overdue) && winnerUserAt > posNum(out.overdue.appliedAt)) {
      delete out.overdue;
    }

    if (record(winner.word) && record(loser.word)) {
      const wObj = { ...loser.word };
      for (const [k, v] of Object.entries(winner.word)) {
        if (v !== '' && v != null) wObj[k] = v;
        else if (!Object.hasOwn(wObj, k)) wObj[k] = v;
      }
      out.word = wObj;
    } else if (!winner.word && loser.word) {
      out.word = loser.word;
    }

    out.events = mergedEvents;

    const learnedCandidates = [posNum(localWord.learnedAt), posNum(remoteWord.learnedAt)].filter(n => n > 0);
    if (learnedCandidates.length) out.learnedAt = Math.min(...learnedCandidates);

    const seenCandidates = [posNum(localWord.lastSeenAt), posNum(remoteWord.lastSeenAt)].filter(n => n > 0);
    if (seenCandidates.length) out.lastSeenAt = Math.max(...seenCandidates);

    if (record(localWord.petQuiz) || record(remoteWord.petQuiz)) {
      if (!record(localWord.petQuiz)) out.petQuiz = remoteWord.petQuiz;
      else if (!record(remoteWord.petQuiz)) out.petQuiz = localWord.petQuiz;
      else {
        const lPq = petQuizAt(localWord.petQuiz);
        const rPq = petQuizAt(remoteWord.petQuiz);
        if (lPq !== rPq) out.petQuiz = lPq > rPq ? localWord.petQuiz : remoteWord.petQuiz;
        else if ((Number(localWord.petQuiz.count) || 0) !== (Number(remoteWord.petQuiz.count) || 0)) {
          out.petQuiz = (Number(localWord.petQuiz.count) || 0) > (Number(remoteWord.petQuiz.count) || 0)
            ? localWord.petQuiz : remoteWord.petQuiz;
        } else {
          out.petQuiz = winner.petQuiz || loser.petQuiz;
        }
      }
    }

    for (const field of ['learnedCount', 'reviewCount', 'successCount', 'failCount', 'fuzzyCount']) {
      if (!Object.hasOwn(localWord, field) && !Object.hasOwn(remoteWord, field)) continue;
      const lVal = Number(localWord[field]) || 0;
      const rVal = Number(remoteWord[field]) || 0;
      if (record(baseWord)) {
        const bVal = Number(baseWord[field]) || 0;
        if (lVal === bVal && rVal !== bVal) out[field] = rVal;
        else if (rVal === bVal && lVal !== bVal) out[field] = lVal;
        else if (lVal > bVal && rVal > bVal) out[field] = bVal + (lVal - bVal) + (rVal - bVal);
        else out[field] = Number(winner[field]) || 0;
      } else {
        out[field] = Math.max(lVal, rVal);
      }
    }

    return out;
  }

  function mergeReviewGroup(baseGroup, localGroup, remoteGroup, meta) {
    if (equal(localGroup, remoteGroup) || (baseGroup !== undefined && equal(baseGroup, remoteGroup))) return localGroup;
    if (baseGroup !== undefined && equal(baseGroup, localGroup)) return remoteGroup;
    if (localGroup === undefined || remoteGroup === undefined) {
      return baseGroup !== undefined ? conflict : (localGroup !== undefined ? localGroup : remoteGroup);
    }
    if (!record(localGroup) || !record(remoteGroup)) return preferLocal(meta) ? localGroup : remoteGroup;
    const lAt = posNum(localGroup.learnedAt);
    const rAt = posNum(remoteGroup.learnedAt);
    const winner = lAt !== rAt ? (lAt > rAt ? localGroup : remoteGroup) : (preferLocal(meta) ? localGroup : remoteGroup);
    const loser = winner === localGroup ? remoteGroup : localGroup;
    const out = { ...loser, ...winner };
    out.stage = Math.max(Number(localGroup.stage) || 0, Number(remoteGroup.stage) || 0);
    if (lAt > 0 || rAt > 0) out.learnedAt = Math.max(lAt, rAt);
    if (Array.isArray(localGroup.learnedLog) || Array.isArray(remoteGroup.learnedLog)) {
      const logs = Array.from(new Set([
        ...(Array.isArray(localGroup.learnedLog) ? localGroup.learnedLog : []),
        ...(Array.isArray(remoteGroup.learnedLog) ? remoteGroup.learnedLog : []),
      ])).sort((a, b) => (Number(a) || 0) - (Number(b) || 0));
      out.learnedLog = logs;
    }
    if (Object.hasOwn(localGroup, 'learnedCount') || Object.hasOwn(remoteGroup, 'learnedCount')) {
      out.learnedCount = Math.max(Number(localGroup.learnedCount) || 0, Number(remoteGroup.learnedCount) || 0);
    }
    return out;
  }

  function mergeReviewLibrary(baseLib, localLib, remoteLib, meta) {
    if (equal(localLib, remoteLib) || (baseLib !== undefined && equal(baseLib, remoteLib))) return localLib;
    if (baseLib !== undefined && equal(baseLib, localLib)) return remoteLib;
    if (localLib === undefined || remoteLib === undefined) {
      return baseLib !== undefined ? conflict : (localLib !== undefined ? localLib : remoteLib);
    }
    if (!record(localLib) || !record(remoteLib)) return conflict;

    const out = Object.create(null);
    const keys = new Set([...Object.keys(localLib), ...Object.keys(remoteLib)]);
    for (const key of keys) {
      const bVal = own(baseLib, key);
      const lVal = own(localLib, key);
      const rVal = own(remoteLib, key);

      if (key === 'cursor') {
        if (equal(lVal, rVal) || (baseLib !== undefined && equal(bVal, rVal))) {
          if (lVal !== undefined) out.cursor = lVal;
        } else if (baseLib !== undefined && equal(bVal, lVal)) {
          if (rVal !== undefined) out.cursor = rVal;
        } else {
          out.cursor = Math.max(Number(lVal) || 0, Number(rVal) || 0);
        }
        continue;
      }

      if (key === 'groups') {
        if (equal(lVal, rVal) || (baseLib !== undefined && equal(bVal, rVal))) {
          if (lVal !== undefined) out.groups = lVal;
        } else if (baseLib !== undefined && equal(bVal, lVal)) {
          if (rVal !== undefined) out.groups = rVal;
        } else if (record(lVal) && record(rVal)) {
          const groups = Object.create(null);
          const gKeys = new Set([...Object.keys(lVal), ...Object.keys(rVal)]);
          for (const gk of gKeys) {
            const g = mergeReviewGroup(own(bVal, gk), own(lVal, gk), own(rVal, gk), meta);
            if (g === conflict) return conflict;
            if (g !== undefined) groups[gk] = g;
          }
          out.groups = groups;
        } else {
          out.groups = lVal !== undefined && rVal !== undefined ? (preferLocal(meta) ? lVal : rVal) : (lVal ?? rVal);
        }
        continue;
      }

      if (key === 'words') {
        if (equal(lVal, rVal) || (baseLib !== undefined && equal(bVal, rVal))) {
          if (lVal !== undefined) out.words = lVal;
        } else if (baseLib !== undefined && equal(bVal, lVal)) {
          if (rVal !== undefined) out.words = rVal;
        } else if (record(lVal) && record(rVal)) {
          const words = Object.create(null);
          const wKeys = new Set([...Object.keys(lVal), ...Object.keys(rVal)]);
          for (const wk of wKeys) {
            const bW = own(bVal, wk);
            const lW = own(lVal, wk);
            const rW = own(rVal, wk);
            if (equal(lW, rW) || (baseLib !== undefined && equal(bW, rW))) {
              if (lW !== undefined) words[wk] = lW;
            } else if (baseLib !== undefined && equal(bW, lW)) {
              if (rW !== undefined) words[wk] = rW;
            } else if (lW === undefined || rW === undefined) {
              if (bW !== undefined) return conflict;
              words[wk] = lW !== undefined ? lW : rW;
            } else {
              const mergedWord = mergeReviewWord(bW, lW, rW, meta);
              if (mergedWord === conflict) return conflict;
              words[wk] = mergedWord;
            }
          }
          out.words = words;
        } else if (lVal === undefined || rVal === undefined) {
          if (bVal !== undefined) return conflict;
          const chosen = lVal !== undefined ? lVal : rVal;
          if (chosen !== undefined) out.words = chosen;
        } else {
          return conflict;
        }
        continue;
      }

      if (equal(lVal, rVal) || (baseLib !== undefined && equal(bVal, rVal))) {
        if (lVal !== undefined) out[key] = lVal;
      } else if (baseLib !== undefined && equal(bVal, lVal)) {
        if (rVal !== undefined) out[key] = rVal;
      } else {
        const chosen = preferLocal(meta) ? lVal : rVal;
        if (chosen !== undefined) out[key] = chosen;
      }
    }
    return out;
  }

  function mergeReview(base, local, remote, meta) {
    if (equal(local, remote) || (base !== undefined && equal(base, remote))) return local;
    if (base !== undefined && equal(base, local)) return remote;
    if (!record(local) || !record(remote)) {
      if (base === undefined) return local !== undefined && local !== null ? local : remote;
      return conflict;
    }
    const out = Object.create(null);
    for (const libId of new Set([...Object.keys(local), ...Object.keys(remote)])) {
      const mergedLib = mergeReviewLibrary(own(base, libId), own(local, libId), own(remote, libId), meta);
      if (mergedLib === conflict) return conflict;
      if (mergedLib !== undefined) out[libId] = mergedLib;
    }
    return out;
  }

  // ── Other namespaces ──────────────────────────────────────────────────────
  function mergeKnownWords(base, local, remote) {
    if (equal(local, remote) || (base !== undefined && equal(base, remote))) return local;
    if (base !== undefined && equal(base, local)) return remote;
    const lObj = record(local) ? local : {};
    const rObj = record(remote) ? remote : {};
    const bObj = record(base) ? base : undefined;
    const out = Object.create(null);
    for (const lib of new Set([...Object.keys(lObj), ...Object.keys(rObj)])) {
      const bArr = own(bObj, lib);
      const lArr = own(lObj, lib);
      const rArr = own(rObj, lib);
      if (equal(lArr, rArr) || (bObj !== undefined && equal(bArr, rArr))) {
        if (lArr !== undefined) out[lib] = lArr;
        continue;
      }
      if (bObj !== undefined && equal(bArr, lArr)) {
        if (rArr !== undefined) out[lib] = rArr;
        continue;
      }
      const merged = mergeStringSet(bArr, lArr, rArr);
      if (merged.length || (lArr !== undefined && rArr !== undefined)) out[lib] = merged;
    }
    return out;
  }

  function mergeCheckinEntry(bVal, lVal, rVal, meta) {
    if (equal(lVal, rVal) || (bVal !== undefined && equal(bVal, rVal))) return lVal;
    if (bVal !== undefined && equal(bVal, lVal)) return rVal;
    if (lVal === undefined) return rVal;
    if (rVal === undefined) return lVal;
    const countOf = v => record(v) ? (Number(v.count) || 0) : (Number(v) || 0);
    const lc = countOf(lVal);
    const rc = countOf(rVal);
    if (record(lVal) && record(rVal)) {
      const winner = lc !== rc ? (lc > rc ? lVal : rVal) : (preferLocal(meta) ? lVal : rVal);
      const loser = winner === lVal ? rVal : lVal;
      return { ...loser, ...winner, count: Math.max(lc, rc) };
    }
    if (record(lVal)) return { ...lVal, count: Math.max(lc, rc) };
    if (record(rVal)) return { ...rVal, count: Math.max(lc, rc) };
    return Math.max(lc, rc);
  }

  function mergeDailyPlan(base, local, remote, meta) {
    if (equal(local, remote) || (base !== undefined && equal(base, remote))) return local;
    if (base !== undefined && equal(base, local)) return remote;
    if (!record(local) || !record(remote)) return preferLocal(meta) ? local : remote;
    const bObj = record(base) ? base : undefined;
    const out = Object.create(null);
    for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
      const bVal = own(bObj, key);
      const lVal = own(local, key);
      const rVal = own(remote, key);
      if (key === 'learnedByDay') {
        const lMap = record(lVal) ? lVal : {};
        const rMap = record(rVal) ? rVal : {};
        const days = Object.create(null);
        for (const day of new Set([...Object.keys(lMap), ...Object.keys(rMap)])) {
          days[day] = Math.max(Number(lMap[day]) || 0, Number(rMap[day]) || 0);
        }
        out.learnedByDay = days;
        continue;
      }
      if (key === 'checkins') {
        const lMap = record(lVal) ? lVal : {};
        const rMap = record(rVal) ? rVal : {};
        const bMap = record(bVal) ? bVal : undefined;
        const days = Object.create(null);
        for (const day of new Set([...Object.keys(lMap), ...Object.keys(rMap)])) {
          const val = mergeCheckinEntry(own(bMap, day), own(lMap, day), own(rMap, day), meta);
          if (val !== undefined) days[day] = val;
        }
        out.checkins = days;
        continue;
      }
      if (key === 'activityStartedAt') {
        const vals = [posNum(lVal), posNum(rVal)].filter(n => n > 0);
        if (vals.length) out.activityStartedAt = Math.min(...vals);
        continue;
      }
      if (equal(lVal, rVal) || (bObj !== undefined && equal(bVal, rVal))) {
        if (lVal !== undefined) out[key] = lVal;
      } else if (bObj !== undefined && equal(bVal, lVal)) {
        if (rVal !== undefined) out[key] = rVal;
      } else {
        const chosen = preferLocal(meta) ? lVal : rVal;
        if (chosen !== undefined) out[key] = chosen;
      }
    }
    return out;
  }

  function mergeEngine(base, local, remote, meta) {
    if (equal(local, remote) || (base !== undefined && equal(base, remote))) return local;
    if (base !== undefined && equal(base, local)) return remote;
    if (!record(local) || !record(remote)) return preferLocal(meta) ? local : remote;
    const bObj = record(base) ? base : undefined;
    const out = Object.create(null);
    for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
      const bVal = own(bObj, key);
      const lVal = own(local, key);
      const rVal = own(remote, key);
      if (key === 'lastDay') {
        const ls = typeof lVal === 'string' ? lVal : '';
        const rs = typeof rVal === 'string' ? rVal : '';
        if (ls && rs) out.lastDay = ls >= rs ? ls : rs;
        else if (ls || rs) out.lastDay = ls || rs;
        continue;
      }
      if (key === 'frozen') {
        if (equal(lVal, rVal) || (bObj !== undefined && equal(bVal, rVal))) {
          if (lVal !== undefined) out.frozen = lVal;
        } else if (bObj !== undefined && equal(bVal, lVal)) {
          if (rVal !== undefined) out.frozen = rVal;
        } else if (record(lVal) && record(rVal)) {
          const lUpd = posNum(lVal.updatedAt);
          const rUpd = posNum(rVal.updatedAt);
          if (lUpd !== rUpd) out.frozen = lUpd > rUpd ? lVal : rVal;
          else {
            const ld = String(lVal.dateStr || '');
            const rd = String(rVal.dateStr || '');
            if (ld !== rd) out.frozen = ld > rd ? lVal : rVal;
            else out.frozen = preferLocal(meta) ? lVal : rVal;
          }
        } else {
          const chosen = lVal !== undefined && rVal !== undefined ? (preferLocal(meta) ? lVal : rVal) : (lVal ?? rVal);
          if (chosen !== undefined) out.frozen = chosen;
        }
        continue;
      }
      if (equal(lVal, rVal) || (bObj !== undefined && equal(bVal, rVal))) {
        if (lVal !== undefined) out[key] = lVal;
      } else if (bObj !== undefined && equal(bVal, lVal)) {
        if (rVal !== undefined) out[key] = rVal;
      } else {
        const chosen = preferLocal(meta) ? lVal : rVal;
        if (chosen !== undefined) out[key] = chosen;
      }
    }
    return out;
  }

  function mergePetMemoryCursor(base, local, remote, meta) {
    if (equal(local, remote) || (base !== undefined && equal(base, remote))) return local;
    if (base !== undefined && equal(base, local)) return remote;
    if (record(local) && record(remote)) {
      const lStream = String(local.streamId || '');
      const rStream = String(remote.streamId || '');
      if (lStream === rStream) {
        return {
          ...remote,
          ...local,
          streamId: lStream,
          lastId: Math.max(Number(local.lastId) || 0, Number(remote.lastId) || 0),
        };
      }
    }
    return preferLocal(meta) ? local : remote;
  }

  function mergePetSyncCursor(base, local, remote, meta) {
    if (equal(local, remote) || (base !== undefined && equal(base, remote))) return local;
    if (base !== undefined && equal(base, local)) return remote;
    if (record(local) && record(remote)) {
      const lLib = String(local.library || '');
      const rLib = String(remote.library || '');
      if (lLib === rLib) {
        return {
          ...remote,
          ...local,
          library: lLib,
          epoch: Math.max(Number(local.epoch) || 0, Number(remote.epoch) || 0),
        };
      }
    }
    return preferLocal(meta) ? local : remote;
  }

  function mergeSimpleLww(base, local, remote, meta) {
    if (equal(local, remote) || (base !== undefined && equal(base, remote))) return local;
    if (base !== undefined && equal(base, local)) return remote;
    return preferLocal(meta) ? local : remote;
  }

  // ── Settings & Lists (customWords, reminders) ─────────────────────────────
  function byId(items, keyFor) {
    if (!Array.isArray(items)) return null;
    const map = new Map();
    for (const item of items) {
      const id = keyFor(item);
      if (typeof id !== 'string' || !id || map.has(id)) return null;
      map.set(id, item);
    }
    return map;
  }

  function mergeListItem(base, local, remote) {
    if (equal(local, remote) || equal(base, remote)) return local;
    if (equal(base, local)) return remote;
    if (local === undefined || remote === undefined) return conflict;
    if ((base !== undefined && !record(base)) || !record(local) || !record(remote)) return conflict;
    const bothTimed = posNum(local.updatedAt) > 0 && posNum(remote.updatedAt) > 0;
    const localNewer = posNum(local.updatedAt) >= posNum(remote.updatedAt);
    const result = Object.create(null);
    for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
      const bVal = own(base, key);
      const lVal = own(local, key);
      const rVal = own(remote, key);
      if (equal(lVal, rVal) || equal(bVal, rVal)) {
        if (lVal !== undefined) result[key] = lVal;
      } else if (equal(bVal, lVal)) {
        if (rVal !== undefined) result[key] = rVal;
      } else if (lVal === undefined || rVal === undefined) {
        return conflict;
      } else if (bothTimed) {
        result[key] = localNewer ? lVal : rVal;
      } else {
        return conflict;
      }
    }
    return result;
  }

  function mergeList(ns, base, local, remote) {
    const keyFor = ns === 'reminders' ? item => item?.id : item =>
      typeof item?.word === 'string' && item.word ? JSON.stringify([item.word, item.phonetic || '']) : null;
    const [before, ours, theirs] = [base, local, remote].map(value => byId(value, keyFor));
    if (!before || !ours || !theirs) return conflict;
    const common = id => before.has(id) && ours.has(id) && theirs.has(id);
    const [initialOrder, localOrder, remoteOrder] = [before, ours, theirs].map(map => [...map.keys()].filter(common));
    if (!equal(localOrder, initialOrder) && !equal(remoteOrder, initialOrder) && !equal(localOrder, remoteOrder)) return conflict;
    const first = equal(localOrder, initialOrder) ? theirs : ours;
    const ids = new Set([...first.keys(), ...ours.keys(), ...theirs.keys()]);
    const merged = [];
    for (const id of ids) {
      const item = mergeListItem(before.get(id), ours.get(id), theirs.get(id));
      if (item === conflict) return conflict;
      if (item !== undefined) merged.push(item);
    }
    return merged;
  }

  const PODCAST_SET_KEYS = new Set(['ignoredVocabWords', 'pinnedVocabWords']);

  function mergeSettings(base, local, remote, meta, depth, inPodcastPrefs) {
    if (equal(local, remote) || equal(base, remote)) return local;
    if (equal(base, local)) return remote;
    // Preserve delete-vs-edit conflicts (e.g. a key dropped on one device while edited on the other).
    if (local === undefined || remote === undefined || depth >= 32) return conflict;
    if (record(local) && record(remote) && (base === undefined || record(base))) {
      const result = Object.create(null);
      for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
        const bVal = own(base, key);
        const lVal = own(local, key);
        const rVal = own(remote, key);
        if (inPodcastPrefs && PODCAST_SET_KEYS.has(key) && (Array.isArray(lVal) || Array.isArray(rVal))) {
          if (lVal === undefined || rVal === undefined) {
            if (bVal !== undefined && !equal(bVal, lVal ?? rVal)) return conflict;
            const chosen = lVal ?? rVal;
            if (chosen !== undefined) result[key] = chosen;
          } else {
            result[key] = mergeStringSet(bVal, lVal, rVal);
          }
          continue;
        }
        const value = mergeSettings(bVal, lVal, rVal, meta, depth + 1, depth === 0 && key === 'podcastPrefs');
        if (value === conflict) return conflict;
        if (value !== undefined) result[key] = value;
      }
      return result;
    }
    if (hasMetaTimestamp(meta)) return preferLocal(meta) ? local : remote;
    return conflict;
  }

  function merge(ns, base, local, remote, meta = {}) {
    const b = base === null ? undefined : base;
    let value;
    switch (ns) {
      case 'learningActivity': {
        const la = getLearningActivity();
        value = la ? la.merge(remote, local) : (preferLocal(meta) ? local : remote);
        break;
      }
      case 'review':
        value = mergeReview(b, local, remote, meta);
        break;
      case 'knownWords':
        value = mergeKnownWords(b, local, remote);
        break;
      case 'dailyPlan':
        value = mergeDailyPlan(b, local, remote, meta);
        break;
      case 'engine':
        value = mergeEngine(b, local, remote, meta);
        break;
      case 'petMemoryCursor':
        value = mergePetMemoryCursor(b, local, remote, meta);
        break;
      case 'petSyncCursor':
        value = mergePetSyncCursor(b, local, remote, meta);
        break;
      case 'uiTheme':
      case 'moduleLayout':
      case 'hiddenModules':
        value = mergeSimpleLww(b, local, remote, meta);
        break;
      case 'seeded':
      case 'dragHint':
        value = Boolean(local || remote);
        break;
      case 'settings':
        value = mergeSettings(b, local, remote, meta, 0, false);
        break;
      case 'customWords':
      case 'reminders':
        if (equal(local, remote) || equal(b, remote)) value = local;
        else if (equal(b, local)) value = remote;
        else if (local === undefined || remote === undefined) value = conflict;
        else value = mergeList(ns, b || [], local, remote);
        break;
      default:
        return { conflict: true };
    }
    return value === conflict ? { conflict: true } : { value };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { merge };
  else root.StateMerge = { merge };
})(typeof window !== 'undefined' ? window : globalThis);
