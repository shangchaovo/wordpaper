/* Account-backed state, browser guest storage, and static demo persistence. */
(function () {
  'use strict';
  const NS = 'wp:';
  const STATE_KEYS = [
    'settings', 'uiTheme', 'customWords', 'knownWords', 'reminders', 'engine',
    'review', 'seeded', 'moduleLayout', 'hiddenModules', 'petMemoryCursor', 'petSyncCursor', 'dragHint', 'dailyPlan', 'learningActivity',
  ];
  let cache = {};
  let revisions = {};
  let mirrorStamps = {};
  const writes = {};
  let confirmed = {};
  let pending = {};
  let currentUser = null;
  let csrfToken = '';
  let userPrefix = '';
  let availableLegacy = {};
  let localMode = false;   // 游客工作区或静态演示均由设备保存
  let guestMode = false;
  let workspaceChosen = false;
  let mirrored = false;
  let upstreamState = 'ok';
  let mirrorPending = 0;
  let mirrorConflictCount = 0;
  let serviceAvailable = true;
  let speechSettingsAvailable = false;
  const syncing = new Map();
  const timers = new Map();

  const DEFAULT_SETTINGS = {
    uiTheme: 'liquid',         // 'liquid' | 'darkliquid'（网站界面皮肤）
    library: 'ielts',          // see LIBRARIES in app.js (chuzhong/gaozhong/cet4/.../custom)
    layout: 'group',           // 唯一版式;旧数据里的 'poster' 会自动落到 group 渲染
    size: 'desktop-1920x1080',   // see SIZES in app.js (本软件不面向手机)
    theme: 'pearl',            // match the default Liquid interface with a clean glass wallpaper
    bgPattern: 'none',         // 'none'|'soft'|'dots'|'grid'|'diag'|'waves'|'blobs'
    wordsPerGroup: 6,          // words shown in 'group' layout (multi-col wraps 7+)
    wordCols: 0,               // 0 = 自动列数（按词数+宽高比），1-3 = 强制列数
    order: 'sequential',       // 'sequential' | 'random'
    // typography
    fontScale: 1.0,            // 0.7 – 1.7 multiplier on word sizes
    fontWeight: 700,           // word weight 400–800
    fontStyle: 'yuan',         // 'hei'|'song'|'kai'|'yuan'|'heiti' (system font stacks)
    inkOverride: '',           // '' = use theme.ink; else a css color for ALL text
    letterSpacing: 0,          // px letter spacing on the word
    lineHeight: 1.0,           // multiplier on row/line gaps
    // background
    bgImage: null,             // dataURL string of a user-uploaded photo (or null)
    bgScrim: 0.22,             // 0..1 light overlay over bgImage for legibility
    bgImagePos: { x: 0, y: 0 },// -1..1 cover-crop offset; drag empty preview area to adjust
    bgImageZoom: 1.14,         // keep a small safe crop so photos can pan on both axes
    // layout anchors + free nudge offsets (fractions of W/H, -1..1)
    anchorWords: 'center',     // 'top'|'center'|'bottom'
    anchorReminders: 'bottom', // 'top'|'center'|'bottom'
    offWords: { x: 0, y: 0 },  // drag nudge, fraction of W/H
    offReminders: { x: 0, y: 0 },
    // refresh
    autoRefreshDaily: true,    // new group each calendar day
    rotateEnabled: false,      // timed rotation (live mode)
    rotateMinutes: 30,         // rotation interval
    cycleEnabled: false,       // whole-page cycling words<->reminders in live mode
    cycleSeconds: 120,         // page cycle interval
    showPhonetic: true,
    showExample: true,
    showReminders: false,
    srsEnabled: true,          // 艾宾浩斯记忆轮换：到期的旧单词组混回壁纸复习
    petWallpaperSync: true,    // 壁纸/预览与小词灵当前页词同步（总闸，可关）
    antiTouch: true,           // require long-press to interact (live mode)
    antiTouchMs: 1200,         // long-press duration to unlock
    custom: {                  // custom text overlay (free-floating blocks)
      enabled: false,
      title: '',
      footer: '',
      pos: {},                 // { title:{x,y,scale}, footer:{x,y,scale} } fractions 0..1
    },
    podcastPrefs: {            // Apple Podcasts DAI skip & real-time vocab capture controls
      autoSkipAd: true,
      bilingualOrder: 'original-top', // 'original-top' | 'target-top'
      showVocabPanel: true,
      vocabPanelPosition: 'right', // 'right' | 'left' | 'bottom'
      vocabFilterStates: ['unlearned', 'learning'],
      excludeBasicWords: true,
      ignoredVocabWords: [],
      pinnedVocabWords: [],
    },
  };

  function parseJSON(raw, fallback) {
    try {
      if (raw == null) return fallback;
      return JSON.parse(raw);
    } catch (_) { return fallback; }
  }

  function localGet(storageKey, fallback) {
    try { return parseJSON(localStorage.getItem(storageKey), fallback); }
    catch (_) { return fallback; }
  }

  function emit(name, detail) {
    try { window.dispatchEvent(new CustomEvent(name, { detail: detail || {} })); } catch (_) {}
  }

  function updateUpstream(state) {
    if (!mirrored || !['ok', 'offline', 'reauth'].includes(state) || upstreamState === state) return;
    upstreamState = state;
    emit('wordpaper:upstream-status');
  }

  function updateMirror(response) {
    if (!mirrored) return;
    const previousPending = mirrorPending, previousConflicts = mirrorConflictCount;
    if (Number.isSafeInteger(response.pending)) mirrorPending = response.pending;
    if (Number.isSafeInteger(response.conflictCount)) mirrorConflictCount = response.conflictCount;
    if (response.queued === true) mirrorPending = Math.max(1, mirrorPending);
    if (response.upstream && upstreamState !== response.upstream) updateUpstream(response.upstream);
    else if (previousPending !== mirrorPending || previousConflicts !== mirrorConflictCount) emit('wordpaper:upstream-status');
  }

  function localConflicts() {
    if (!userPrefix || !currentUser) return [];
    const prefix = userPrefix + 'conflict:';
    const copies = [];
    for (let i = 0; i < localStorage.length; i++) {
      const id = localStorage.key(i);
      if (!id?.startsWith(prefix)) continue;
      const copy = localGet(id, null);
      const namespace = copy?.namespace || id.slice(prefix.length);
      if (copy && STATE_KEYS.includes(namespace)) copies.push({ ...copy, namespace, id, source: 'browser' });
    }
    return copies;
  }

  async function conflictCopies() {
    const local = localConflicts();
    if (!mirrored) return local;
    const response = await fetch('/api/sync/conflicts', { cache: 'no-store' });
    if (!response.ok) throw new Error('无法读取这台设备的冲突副本');
    const { conflicts } = await response.json();
    return local.concat(conflicts.map(copy => ({ ...copy, source: 'device' })));
  }

  async function dismissConflict(copy) {
    if (copy.source === 'device') {
      const response = await fetch('/api/sync/conflicts?id=' + encodeURIComponent(copy.id), {
        method: 'DELETE', headers: { 'X-CSRF-Token': csrfToken },
      });
      if (!response.ok) throw new Error('冲突副本未移除');
      mirrorConflictCount = Math.max(0, mirrorConflictCount - 1);
    } else if (copy.id.startsWith(userPrefix + 'conflict:')) localStorage.removeItem(copy.id);
    emit('wordpaper:upstream-status');
  }

  async function dismissAllConflicts() {
    if (mirrored) {
      const response = await fetch('/api/sync/conflicts?all=1', {
        method: 'DELETE', headers: { 'X-CSRF-Token': csrfToken },
      });
      if (!response.ok) throw new Error('冲突副本未移除');
      mirrorConflictCount = 0;
    }
    if (userPrefix) {
      const prefix = userPrefix + 'conflict:';
      const toRemove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const id = localStorage.key(i);
        if (id?.startsWith(prefix)) toRemove.push(id);
      }
      toRemove.forEach(function (id) { localStorage.removeItem(id); });
    }
    emit('wordpaper:upstream-status');
  }

  function connectionAvailable(available) {
    if (available === serviceAvailable) return;
    serviceAvailable = available;
    emit('wordpaper:upstream-status');
  }

  function stateRequest(passive = false, keys = null) {
    const filterKeys = Array.isArray(keys) && keys.length ? keys : null;
    const url = filterKeys ? '/api/state?keys=' + encodeURIComponent(filterKeys.join(',')) : '/api/state';
    const revPayload = filterKeys
      ? Object.fromEntries(filterKeys.filter(k => Object.prototype.hasOwnProperty.call(revisions, k)).map(k => [k, revisions[k]]))
      : revisions;
    const stampPayload = filterKeys
      ? Object.fromEntries(filterKeys.filter(k => Number.isSafeInteger(mirrorStamps[k])).map(k => [k, mirrorStamps[k]]))
      : mirrorStamps;
    return fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(45000),
      headers: { 'X-WordPaper-Revisions': JSON.stringify(revPayload),
        ...(passive ? { 'X-WordPaper-Passive': '1' } : {}),
        ...(mirrored ? { 'X-WordPaper-Updated-At': JSON.stringify(stampPayload) } : {}) } });
  }

  function validState(remote) {
    return !remote?.missing?.length && currentUser && remote?.user?.id === currentUser.id && remote.state && typeof remote.state === 'object' &&
      !Array.isArray(remote.state) && remote.revisions && typeof remote.revisions === 'object' &&
      Object.keys(remote.state).every(key => Number.isSafeInteger(remote.revisions[key]) && remote.revisions[key] > 0);
  }

  function localSet(storageKey, value) {
    try {
      const serialized = JSON.stringify(value);
      if (localStorage.getItem(storageKey) === serialized) return true;
      localStorage.setItem(storageKey, serialized);
      return true;
    } catch (error) {
      emit('wordpaper:storage-warning', { message: '浏览器本地缓存空间不足；数据仍会尝试保存到账号。', error: String(error && error.message || error) });
      return false;
    }
  }

  function sameJSON(a, b) {
    try { return JSON.stringify(a) === JSON.stringify(b); } catch (_) { return false; }
  }

  function read(key, fallback) {
    return Object.prototype.hasOwnProperty.call(cache, key) ? cache[key] : fallback;
  }

  function persistPending() {
    if (userPrefix) localSet(userPrefix + 'syncPending', pending);
  }

  const SYNC_DEBOUNCE_MS = {
    review: 450,
    learningActivity: 450,
    settings: 350,
  };

  function scheduleSync(key, delay) {
    clearTimeout(timers.get(key));
    const waitMs = delay == null ? (SYNC_DEBOUNCE_MS[key] || 100) : delay;
    timers.set(key, setTimeout(function () {
      timers.delete(key);
      if (typeof document !== 'undefined' && document.documentElement?.classList.contains('theme-snapshot')) {
        scheduleSync(key, 120);
        return;
      }
      syncKey(key);
    }, waitMs));
  }

  async function syncKey(key) {
    if (syncing.has(key)) return syncing.get(key);
    clearTimeout(timers.get(key));
    timers.delete(key);
    if (!pending[key] || !csrfToken) return true;
    const snapshot = { ...pending[key] };
    const writeSeq = writes[key] || 0;
    const serialized = JSON.stringify(snapshot.value);
    emit('wordpaper:sync-status', { state: 'saving' });

    const task = fetch('/api/state/' + encodeURIComponent(key), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
      body: JSON.stringify({ value: snapshot.value, expectedRevision: snapshot.expectedRevision }),
    }).then(async function (response) {
      const body = await response.json().catch(function () { return {}; });
      if (body.upstream) updateMirror(body);
      else if (body.queued === true && upstreamState !== 'reauth') updateUpstream('offline');
      else if (body.queued === false) updateUpstream('ok');
      if (response.status === 401) {
        location.assign('/login.html');
        throw new Error('登录已过期');
      }
      if (response.status === 409 && body.conflict === true && Number.isSafeInteger(body.revision) && Object.hasOwn(body, 'value')) {
        if (body.revision < snapshot.expectedRevision && !mirrored) throw new Error('云端版本早于本机记录，请先核对迁移结果');
        confirmed[key] = structuredClone(body.value);
        revisions[key] = Number(body.revision) || 0;
        if (JSON.stringify(body.value) === serialized) {
          const latest = pending[key];
          if (latest && JSON.stringify(latest.value) === serialized) delete pending[key];
          else if (latest) { latest.expectedRevision = revisions[key]; latest.baseValue = body.value; scheduleSync(key, 0); }
          persistPending();
          emit('wordpaper:sync-status', { state: Object.keys(pending).length ? 'saving' : 'saved' });
          return true;
        }
        const latest = pending[key];
        const canMerge = Boolean(latest) && !body.archived &&
          (Object.hasOwn(latest, 'baseValue') || !['settings', 'reminders', 'customWords'].includes(key));
        if (canMerge) {
          const meta = {
            localUpdatedAt: Number(latest.savedAt) || Date.now(),
            remoteUpdatedAt: Number(body.updatedAt) || 0,
          };
          const merged = window.StateMerge.merge(key, Object.hasOwn(latest, 'baseValue') ? latest.baseValue : null, latest.value, body.value, meta);
          if (!merged.conflict) {
            cache[key] = merged.value;
            pending[key] = {
              value: merged.value,
              baseValue: confirmed[key],
              expectedRevision: revisions[key],
              savedAt: Number(latest.savedAt) || Date.now(),
            };
            localSet(userPrefix + key, merged.value); persistPending();
            emit('wordpaper:state-applied', { keys: [key] });
            scheduleSync(key, 100);
            return true;
          }
        }
        // The mirror already archived exactly the version it received. Preserve
        // any newer edit still present in the browser as a separate copy.
        const archived = body.archived && JSON.stringify(latest.value) === serialized;
        if (body.archived) mirrorConflictCount = Math.max(1, mirrorConflictCount);
        const id = Date.now() + '-' + Math.random().toString(36).slice(2);
        if (!archived && !localSet(userPrefix + 'conflict:' + id, { namespace: key, value: latest.value, at: Date.now(), serverRevision: revisions[key] })) {
          throw new Error('请先释放浏览器空间以保存冲突副本');
        }
        cache[key] = body.value;
        localSet(userPrefix + key, body.value);
        delete pending[key];
        persistPending();
        emit('wordpaper:sync-status', { state: 'conflict', message: '另一台设备也修改了这份数据。打开「冲突副本」可查看并取回本机版本。' });
        emit('wordpaper:state-applied', { keys: [key] });
        return false;
      }
      if (!response.ok || !Number.isSafeInteger(body.revision) || body.revision <= 0) throw new Error(body.error || '保存失败');
      revisions[key] = Number(body.revision) || snapshot.expectedRevision + 1;
      const latest = pending[key];
      const hasServerValue = Object.hasOwn(body, 'value');
      const sameSinceSend = (writes[key] || 0) === writeSeq;
      confirmed[key] = hasServerValue ? structuredClone(body.value) : JSON.parse(serialized);
      if (key === 'learningActivity' && body.value) {
        cache[key] = window.LearningActivity.merge(body.value, latest?.value);
        localSet(userPrefix + key, cache[key]);
        if (latest && !sameSinceSend && JSON.stringify(latest.value) !== serialized) latest.value = cache[key];
      }
      const unchangedInFlight = latest && latest.expectedRevision === snapshot.expectedRevision &&
        (sameSinceSend || JSON.stringify(latest.value) === serialized);
      if (unchangedInFlight) {
        delete pending[key];
        if (mirrored && Number.isSafeInteger(body.updatedAt)) mirrorStamps[key] = body.updatedAt;
        if (hasServerValue && key !== 'learningActivity') {
          cache[key] = body.value; localSet(userPrefix + key, body.value);
          emit('wordpaper:state-applied', { keys: [key] });
        }
      } else if (latest) {
        // Rebase a browser edit made while the previous PUT was in flight.
        // If the device also merged changes, retry against the old revision
        // so the regular 409 recovery path can preserve competing edits.
        if (key !== 'learningActivity' && hasServerValue && JSON.stringify(body.value) !== serialized) {
          latest.baseValue = JSON.parse(serialized);
        } else {
          latest.expectedRevision = revisions[key];
          latest.baseValue = confirmed[key];
        }
        scheduleSync(key, 0);
      }
      persistPending();
      emit('wordpaper:sync-status', { state: Object.keys(pending).length ? 'saving' : 'saved' });
      return true;
    }).catch(function (error) {
      emit('wordpaper:sync-status', { state: 'error', message: '账号数据暂未保存：' + error.message });
      scheduleSync(key, 3000);
      return false;
    }).finally(function () {
      syncing.delete(key);
    });
    syncing.set(key, task);
    return task;
  }

  async function flush() {
    if (guestMode) return GuestWorkspace.flush();
    flushLocal();
    const keys = Object.keys(pending);
    if (!keys.length) return true;
    keys.forEach(function (key) {
      clearTimeout(timers.get(key));
      timers.delete(key);
    });
    const results = await Promise.all(keys.map(syncKey));
    return results.every(Boolean) && Object.keys(pending).length === 0;
  }

  // The local companion can advance SRS while this page stays open. Refresh
  // both the value and revision before consuming its already-persisted events.
  async function refreshKey(key) {
    if (!currentUser || !STATE_KEYS.includes(key)) return false;
    if (syncing.has(key)) await syncing.get(key);
    if (pending[key] && !await syncKey(key)) return false;
    const baseline = revisions[key], stamp = mirrorStamps[key], lastWrite = writes[key];
    try {
      const response = await stateRequest(false, [key]);
      if (!response.ok) { connectionAvailable(false); return false; }
      const remote = await response.json();
      if (!currentUser || revisions[key] !== baseline || mirrorStamps[key] !== stamp || writes[key] !== lastWrite || !remote.user || remote.user.id !== currentUser.id || pending[key] || syncing.has(key)) return false;
      if (!validState(remote)) { connectionAvailable(false); return false; }
      connectionAvailable(true);
      updateMirror(remote);
      if (remote.partial && !Object.hasOwn(remote.state, key)) return true;
      const remoteRev = Number(remote.revisions && remote.revisions[key]) || 0;
      const remoteStamp = mirrored ? remote.updatedAt?.[key] : undefined;
      if (!mirrored && remoteRev < (Number(revisions[key]) || 0)) return false;
      const sameMeta = remoteRev === (Number(revisions[key]) || 0) &&
        (!mirrored || (Number.isSafeInteger(remoteStamp) && remoteStamp === mirrorStamps[key]));
      if (sameMeta && Object.prototype.hasOwnProperty.call(cache, key)) return true;
      const value = remote.state[key];
      const changed = !Object.prototype.hasOwnProperty.call(cache, key) || !sameJSON(value, cache[key]);
      if (mirrored && Number.isSafeInteger(remoteStamp)) mirrorStamps[key] = remoteStamp;
      revisions[key] = remoteRev;
      if (changed) {
        cache[key] = value;
        confirmed[key] = structuredClone(value);
        localSet(userPrefix + key, value);
        emit('wordpaper:state-applied', { keys: [key] });
      } else if (!Object.prototype.hasOwnProperty.call(confirmed, key)) {
        confirmed[key] = structuredClone(value);
      }
      return true;
    } catch { connectionAvailable(false); return false; }
  }

  let remoteRefreshBusy = false;
  async function refreshRemote(canApply) {
    if (localMode || !currentUser || remoteRefreshBusy) return [];
    remoteRefreshBusy = true;
    const userId = currentUser.id;
    const baseline = { ...revisions }, stamps = { ...mirrorStamps }, localWrites = { ...writes };
    const inFlight = new Set([...Object.keys(pending), ...syncing.keys()]);
    try {
      const response = await stateRequest(true);
      if (response.status === 401) { location.assign('/login.html'); return []; }
      if (!response.ok) { connectionAvailable(false); return []; }
      const remote = await response.json();
      if (!currentUser || currentUser.id !== userId || remote.user?.id !== userId || (canApply && !canApply())) return [];
      if (!validState(remote)) { connectionAvailable(false); return []; }
      connectionAvailable(true);
      updateMirror(remote);
      const changed = [];
      STATE_KEYS.forEach(key => {
        if (remote.partial && !Object.hasOwn(remote.state, key)) return;
        const revision = Number(remote.revisions?.[key]) || 0;
        const remoteStamp = mirrored ? remote.updatedAt?.[key] : undefined;
        if (inFlight.has(key) || writes[key] !== localWrites[key] || revisions[key] !== baseline[key] || mirrorStamps[key] !== stamps[key]) return;
        if (pending[key] || syncing.has(key) || (!mirrored && revision < (Number(revisions[key]) || 0))) return;
        const sameMeta = revision === (Number(revisions[key]) || 0) &&
          (!mirrored || (Number.isSafeInteger(remoteStamp) && remoteStamp === mirrorStamps[key]));
        if (sameMeta && Object.prototype.hasOwnProperty.call(cache, key)) return;
        const value = remote.state?.[key];
        if (mirrored && Number.isSafeInteger(remoteStamp)) mirrorStamps[key] = remoteStamp;
        const contentChanged = !Object.prototype.hasOwnProperty.call(cache, key) || !sameJSON(value, cache[key]);
        revisions[key] = revision;
        if (!contentChanged) {
          if (!Object.prototype.hasOwnProperty.call(confirmed, key)) confirmed[key] = structuredClone(value);
          return;
        }
        cache[key] = value; confirmed[key] = structuredClone(value);
        localSet(userPrefix + key, value); changed.push(key);
      });
      return changed;
    } catch { connectionAvailable(false); return []; }
    finally { remoteRefreshBusy = false; }
  }

  /* settings 里带着背景照片的 dataURL（可达数 MB）；滑块每动一格都同步序列化 + 写
   * localStorage 会把主线程卡住。内存缓存立即生效，本地落盘合并到 250ms 一次，
   * 页面隐藏 / 关闭 / 登出前强制落盘。 */
  const localDirty = new Set();
  let pendingDirty = false;
  let localTimer = 0;
  function scheduleLocalFlush(delay) {
    if (!localTimer) {
      localTimer = setTimeout(function () {
        localTimer = 0;
        if (typeof document !== 'undefined' && document.documentElement?.classList.contains('theme-snapshot')) {
          scheduleLocalFlush(120);
          return;
        }
        flushLocal();
      }, delay == null ? 250 : delay);
    }
  }
  function flushLocal() {
    clearTimeout(localTimer);
    localTimer = 0;
    if (userPrefix) localDirty.forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(cache, key)) localSet(userPrefix + key, cache[key]);
    });
    localDirty.clear();
    if (pendingDirty) { pendingDirty = false; persistPending(); }
  }
  window.addEventListener('pagehide', flushLocal);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flushLocal(); });

  function queueWrite(key, value) {
    if (!STATE_KEYS.includes(key)) return false;
    cache[key] = value;
    writes[key] = (writes[key] || 0) + 1;
    delete mirrorStamps[key];
    if (guestMode) {
      GuestWorkspace.write(key, value);
      return true;
    }
    if (userPrefix) localDirty.add(key);
    if (key === 'uiTheme') localSet(NS + 'uiTheme', value); // harmless pre-paint preference, shared only on this browser
    if (currentUser) {
      const now = Date.now();
      if (!pending[key]) {
        pending[key] = {
          value,
          expectedRevision: Number(revisions[key]) || 0,
          baseValue: Object.prototype.hasOwnProperty.call(confirmed, key) ? confirmed[key] : null,
          savedAt: now,
        };
      } else {
        pending[key].value = value;
        pending[key].savedAt = now;
      }
      pendingDirty = true;
      if (['customWords', 'reminders'].includes(key) && !pending.review && !pending.learningActivity && !pending.settings) {
        pendingDirty = false;
        persistPending();
      }
      scheduleSync(key);
    }
    scheduleLocalFlush();
    return !!userPrefix;
  }

  function legacyState() {
    const state = {};
    STATE_KEYS.forEach(function (key) {
      const raw = localStorage.getItem(NS + key);
      if (raw != null) state[key] = parseJSON(raw, null);
    });
    return state;
  }

  async function init() {
    if (!workspaceChosen) {
      guestMode = Boolean(window.GuestWorkspace?.selected());
      workspaceChosen = true;
    }
    if (guestMode) {
      if (!GuestWorkspace.onGuestPage()) {
        location.replace(GuestWorkspace.url());
        throw new Error('authentication required');
      }
      localMode = true;
      cache = await GuestWorkspace.load();
      return null;
    }
    const sessionResponse = await fetch('/api/session', { cache: 'no-store', signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (sessionResponse?.status === 401) {
      location.assign('/login.html?next=' + encodeURIComponent(location.pathname + location.search));
      throw new Error('authentication required');
    }
    const contentType = sessionResponse?.headers.get('content-type') || '';
    if (!sessionResponse?.ok || !contentType.includes('application/json')) {
      const staticHost = location.hostname === 'wordpaper.pages.dev' ||
        (location.hostname === 'shangchaovo.github.io' && location.pathname.startsWith('/wordpaper/'));
      const staticIndex = sessionResponse?.ok && contentType.includes('text/html') &&
        (await sessionResponse.text()).includes('id="preview-canvas"');
      if (location.protocol !== 'file:' && !staticIndex && !(staticHost && sessionResponse?.status === 404)) {
        throw new Error('账号服务暂时不可用，请稍后重试。');
      }
      userPrefix = NS;
      cache = legacyState();
      localMode = true;
      return null;
    }
    const session = await sessionResponse.json();
    if (!Number.isSafeInteger(session?.user?.id) || !session.csrfToken) throw new Error('账号会话暂时无法确认');
    currentUser = session.user;
    speechSettingsAvailable = session.speechSettingsAvailable === true;
    mirrored = Boolean(session.mirrored);
    updateUpstream(session.upstream);
    csrfToken = session.csrfToken;
    if (session.update && session.update.latest) {
      emit('wordpaper:storage-warning', { message: 'WordPaper 有新版本 v' + session.update.latest + ':在「支持与反馈」里点「一键更新」即可,数据不受影响' });
    }
    userPrefix = NS + 'user:' + currentUser.id + ':';

    const stateResponse = await fetch('/api/state', { cache: 'no-store', signal: AbortSignal.timeout(45000) });
    if (!stateResponse.ok) throw new Error('无法读取账号数据');
    const remote = await stateResponse.json();
    if (!validState(remote) || remote.partial) throw new Error('账号数据暂时无法确认');
    updateMirror(remote);
    cache = Object.assign({}, remote.state || {});
    confirmed = structuredClone(cache);
    revisions = Object.assign({}, remote.revisions || {});
    mirrorStamps = { ...remote.updatedAt };
    pending = localGet(userPrefix + 'syncPending', {});
    if (!pending || typeof pending !== 'object' || Array.isArray(pending)) pending = {};

    const localUserState = {};
    STATE_KEYS.forEach(function (key) {
      const value = localGet(userPrefix + key, undefined);
      if (value !== undefined) localUserState[key] = value;
    });
    const unscopedLegacy = !localStorage.getItem(NS + 'legacyMigratedTo') ? legacyState() : {};
    availableLegacy = Object.keys(unscopedLegacy).some(function (key) { return key !== 'uiTheme'; }) ? unscopedLegacy : {};

    Object.keys(pending).forEach(function (key) {
      const entry = pending[key];
      if (!STATE_KEYS.includes(key) || !entry || !Object.prototype.hasOwnProperty.call(entry, 'value')) { delete pending[key]; return; }
      if ((Number(revisions[key]) || 0) > Number(entry.expectedRevision || 0) && sameJSON(cache[key], entry.value)) {
        delete pending[key];
        return;
      }
      cache[key] = entry.value;
    });

    let importingLegacy = false;
    if (!Object.keys(cache).length && !Object.keys(pending).length) {
      if (Object.keys(localUserState).some(key => key !== 'uiTheme')) throw new Error('云端返回空数据，本机保有这个账号的历史记录。请先核对账号或迁移结果。');
      const source = session.allowLegacyImport ? availableLegacy : {};
      importingLegacy = Object.keys(source).length > 0 && source !== localUserState;
      Object.keys(source).forEach(function (key) {
        cache[key] = source[key];
        pending[key] = { value: source[key], expectedRevision: 0 };
      });
    }

    STATE_KEYS.forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(cache, key)) localSet(userPrefix + key, cache[key]);
    });
    persistPending();

    if (Object.keys(pending).length) {
      emit('wordpaper:sync-status', { state: 'saving', message: importingLegacy ? '正在把本机旧数据迁入账号…' : '' });
      const saved = await flush();
      if (saved && importingLegacy) {
        localStorage.setItem(NS + 'legacyMigratedTo', String(currentUser.id));
        STATE_KEYS.forEach(function (key) { if (key !== 'uiTheme') localStorage.removeItem(NS + key); });
        availableLegacy = {};
        emit('wordpaper:sync-status', { state: 'saved', message: '本机旧数据已迁入当前账号' });
      }
    }

    if (!importingLegacy && Object.keys(availableLegacy).length) {
      emit('wordpaper:legacy-available', { keys: Object.keys(availableLegacy) });
    }

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') flush();
    });
    window.addEventListener('pagehide', flush);
    return currentUser;
  }

  async function importLegacy() {
    if (!currentUser || !Object.keys(availableLegacy).length) return false;
    Object.keys(availableLegacy).forEach(function (key) {
      const value = availableLegacy[key];
      cache[key] = value;
      localSet(userPrefix + key, value);
      pending[key] = { value: value, expectedRevision: Number(revisions[key]) || 0 };
    });
    persistPending();
    const saved = await flush();
    if (!saved) return false;
    localStorage.setItem(NS + 'legacyMigratedTo', String(currentUser.id));
    STATE_KEYS.forEach(function (key) { if (key !== 'uiTheme') localStorage.removeItem(NS + key); });
    availableLegacy = {};
    return true;
  }

  function write(key, value) {
    return queueWrite(key, value);
  }

  const Store = {
    init,
    importLegacy,
    flush,
    refreshKey,
    refreshRemote,
    conflictCopies, dismissConflict, dismissAllConflicts,
    hasConflicts() {
      if (mirrorConflictCount) return true;
      if (!currentUser) return false;
      for (let i = 0; i < localStorage.length; i++) if (localStorage.key(i)?.startsWith(userPrefix + 'conflict:')) return true;
      return false;
    },
    hasMirrorPending() { return mirrorPending > 0; },
    serviceAvailable() { return serviceAvailable; },
    currentUser() { return currentUser; },
    upstreamStatus() { return mirrored ? upstreamState : null; },
    canConfigureSpeech() { return Boolean(currentUser) && speechSettingsAvailable; },
    csrfToken() { return csrfToken; },
    async logout() {
      if (guestMode) {
        if (!await flush()) return;
        try { await GuestWorkspace.leave(); }
        catch (error) { emit('wordpaper:storage-warning', { message: error.message }); return; }
        location.assign(/^\/guest\/?$/.test(location.pathname) ? '/login.html' : 'login.html');
        return;
      }
      if (!await flush() && Object.keys(pending).length) {
        emit('wordpaper:storage-warning', { message: '还有待保存的数据，请恢复连接后再退出。' }); return;
      }
      const response = await fetch('/api/session', { method: 'DELETE', headers: { 'X-CSRF-Token': csrfToken } }).catch(() => null);
      if (!response?.ok) { emit('wordpaper:storage-warning', { message: '暂时无法退出，请稍后重试。' }); return; }
      cache = {}; confirmed = {}; revisions = {}; mirrorStamps = {}; pending = {}; currentUser = null; csrfToken = ''; userPrefix = '';
      location.assign('/login.html');
    },
    getSettings() {
      const raw = read('settings', {});
      const s = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      // Merge over defaults so new keys appear on upgrade.
      const merged = Object.assign({}, DEFAULT_SETTINGS, s);
      // Retired mobile presets reopen as a desktop wallpaper; keep other preferences.
      if (/^(phone|pad)-/.test(merged.size)) merged.size = DEFAULT_SETTINGS.size;
      merged.custom = Object.assign({}, DEFAULT_SETTINGS.custom, s.custom || {});
      merged.custom.pos = Object.assign({}, (s.custom && s.custom.pos) || {});
      merged.offWords = Object.assign({}, DEFAULT_SETTINGS.offWords, s.offWords || {});
      merged.offReminders = Object.assign({}, DEFAULT_SETTINGS.offReminders, s.offReminders || {});
      merged.bgImagePos = Object.assign({}, DEFAULT_SETTINGS.bgImagePos, s.bgImagePos || {});
      merged.bgImageZoom = Math.max(1, Number(s.bgImageZoom) || DEFAULT_SETTINGS.bgImageZoom);
      const rawPp = (s.podcastPrefs && typeof s.podcastPrefs === 'object' && !Array.isArray(s.podcastPrefs)) ? s.podcastPrefs : {};
      merged.podcastPrefs = {
        autoSkipAd: rawPp.autoSkipAd !== undefined ? Boolean(rawPp.autoSkipAd) : DEFAULT_SETTINGS.podcastPrefs.autoSkipAd,
        bilingualOrder: rawPp.bilingualOrder === 'target-top' ? 'target-top' : 'original-top',
        showVocabPanel: rawPp.showVocabPanel !== undefined ? Boolean(rawPp.showVocabPanel) : DEFAULT_SETTINGS.podcastPrefs.showVocabPanel,
        vocabPanelPosition: ['right', 'left', 'bottom'].includes(rawPp.vocabPanelPosition)
          ? rawPp.vocabPanelPosition
          : DEFAULT_SETTINGS.podcastPrefs.vocabPanelPosition,
        vocabFilterStates: Array.isArray(rawPp.vocabFilterStates)
          ? rawPp.vocabFilterStates.filter(x => ['unlearned', 'learning', 'mastered'].includes(x))
          : DEFAULT_SETTINGS.podcastPrefs.vocabFilterStates.slice(),
        excludeBasicWords: rawPp.excludeBasicWords !== undefined ? Boolean(rawPp.excludeBasicWords) : DEFAULT_SETTINGS.podcastPrefs.excludeBasicWords,
        ignoredVocabWords: Array.isArray(rawPp.ignoredVocabWords)
          ? Array.from(new Set(rawPp.ignoredVocabWords.map(w => String(w || '').trim().toLowerCase()).filter(Boolean)))
          : [],
        pinnedVocabWords: Array.isArray(rawPp.pinnedVocabWords)
          ? Array.from(new Set(rawPp.pinnedVocabWords.map(w => String(w || '').trim().toLowerCase()).filter(Boolean)))
          : [],
      };
      const mirroredTheme = read('uiTheme', null);
      merged.uiTheme = ['liquid', 'darkliquid'].includes(mirroredTheme)
        ? mirroredTheme
        : (['liquid', 'darkliquid'].includes(merged.uiTheme) ? merged.uiTheme : DEFAULT_SETTINGS.uiTheme);
      if (!['liquid', 'darkliquid'].includes(mirroredTheme)) write('uiTheme', merged.uiTheme);
      return merged;
    },
    saveSettings(settings) {
      write('uiTheme', ['liquid', 'darkliquid'].includes(settings.uiTheme) ? settings.uiTheme : DEFAULT_SETTINGS.uiTheme);
      write('settings', settings);
    },
    setUITheme(theme) {
      const value = ['liquid', 'darkliquid'].includes(theme) ? theme : DEFAULT_SETTINGS.uiTheme;
      write('uiTheme', value);
      return value;
    },

    // Custom / imported words (user's own library). Array of word objects.
    getCustomWords() {
      const w = read('customWords', []);
      return Array.isArray(w) ? w : [];
    },
    saveCustomWords(words) {
      write('customWords', words);
    },

    // First-pass screening: each library owns a set of words the learner says
    // they already know. These words are excluded from future daily groups.
    getKnownWords(library) {
      const all = read('knownWords', {});
      const values = all && Array.isArray(all[library]) ? all[library] : [];
      return new Set(values);
    },
    setKnownWord(library, key, known) {
      const all = read('knownWords', {});
      const set = new Set(Array.isArray(all[library]) ? all[library] : []);
      if (known) set.add(key); else set.delete(key);
      all[library] = Array.from(set);
      write('knownWords', all);
      return set;
    },
    setKnownWords(library, keys, known) {
      const all = read('knownWords', {});
      const set = new Set(Array.isArray(all[library]) ? all[library] : []);
      keys.forEach(function (key) { if (known) set.add(key); else set.delete(key); });
      all[library] = Array.from(set);
      write('knownWords', all);
      return set;
    },
    clearKnownWords(library) {
      const all = read('knownWords', {});
      delete all[library]; write('knownWords', all);
    },

    // Reminders for "today". Array of {id,text,time?,done?,kind}
    getReminders() {
      const r = read('reminders', []);
      return Array.isArray(r) ? r : [];
    },
    saveReminders(list) {
      write('reminders', list);
    },

    // Rotation/refresh engine state (last date served, cursor position, etc.)
    getEngine() {
      return read('engine', {});
    },
    saveEngine(obj) {
      write('engine', obj);
    },

    // SRS (艾宾浩斯) review state, per library:
    // { [libId]: { cursor: n,
    //   groups: { [groupKey]: { words:[], learnedAt, stage, due, learnedCount, learnedLog:[] } } } }
    getReview() {
      const r = read('review', {});
      return (r && typeof r === 'object') ? r : {};
    },
    saveReview(obj) {
      write('review', obj);
    },

    getSeeded() {
      return read('seeded', false);
    },
    setSeeded() {
      write('seeded', true);
    },

    // Generic helpers for one-off keys (e.g. live-mode UI prefs)
    read,
    write,
    NS,
    isGuest() { return guestMode; },
    isLocalMode() { return localMode; },
  };

  window.Store = Store;
})();
