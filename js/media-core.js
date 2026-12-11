/* media-core.js — Shared state, API/CSRF helpers, vocab filtering/modal, lookup card,
 * Apple picker, live desktop SSE & companion bridge for WordPaper media channels. */
(function () {
  'use strict';

  const M = window.__WordPaperMedia = window.__WordPaperMedia || {};
  const S = M.state = {
    appBridge: null,
    activeChannel: 'words',
    novelList: [],
    activeNovel: null,
    activeNovelPage: null,
    activeNovelVocab: null,
    activeNovelNotes: [],
    activeNovelPageNotes: [],
    novelPretranslateRunning: false,
    novelPretranslateStop: false,
    lastNovelVocabFilterSig: '',
    podcastList: [],
    activePodcast: null,
    activePodcastCues: [],
    activePodcastVocab: null,
    activeCueIndex: -1,
    podcastLiveActive: false,
    podcastSyncOffset: 0,
    podcastAdBreak: false,
    podcastAdSkipping: false,
    podcastAdSkipNotice: '',
    podcastPretranslateRunning: false,
    podcastPretranslateStop: false,
    podcastAudioUnlocked: false,
    pickerTtmlWatchTimer: null,
    lastPodcastSyncMeta: null,
    lastPodcastVocabFilterSig: '',
    pendingHandoff: null,
    desktopSse: null,
    desktopSseTimer: 0,
    companionReady: false,
    aiModelCache: { label: '', at: 0 },
    activeTranslateState: { active: false, text: '', kind: '' },
    currentLookupEntry: null,
    currentLookupContext: '',
    currentVocabModalData: null,
  };

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  function getButtonLabel(btn) {
    if (!btn) return '';
    const span = btn.querySelector(':scope > span');
    return span ? span.textContent : btn.textContent;
  }

  function setButtonLabel(btn, text) {
    if (!btn) return;
    const span = btn.querySelector(':scope > span');
    if (span) span.textContent = text;
    else btn.textContent = text;
  }

  function csrfHeaders(json = true) {
    const h = {};
    if (json) h['Content-Type'] = 'application/json';
    try {
      const tok = window.Store && window.Store.csrfToken && window.Store.csrfToken();
      if (tok) h['X-CSRF-Token'] = tok;
    } catch {}
    return h;
  }

  async function apiJson(url, opts = {}) {
    const method = String(opts.method || 'GET').toUpperCase();
    const wantsJson = opts.body !== undefined || method === 'POST' || method === 'PUT' || method === 'PATCH';
    const res = await fetch(url, {
      method,
      headers: Object.assign(csrfHeaders(wantsJson), opts.headers || {}),
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
    return data;
  }

  function toast(msg) {
    if (S.appBridge && S.appBridge.toast) S.appBridge.toast(msg);
  }

  function currentVocabLibrary() {
    return (S.appBridge && S.appBridge.getLibrary && S.appBridge.getLibrary()) || 'ielts';
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function buildHitSet(vocabMatch) {
    const set = Object.create(null);
    const list = (vocabMatch && vocabMatch.matches) || [];
    for (const item of list) {
      if (!item || !item.word) continue;
      set[String(item.word).toLowerCase()] = item;
      (item.forms || []).forEach(f => { if (f) set[String(f).toLowerCase()] = item; });
    }
    return set;
  }


  /* ---------------- Live AI Translation Status & Model Label ---------------- */
  const progressTrackers = new WeakMap();

  function updateCachedAiModelLabel(model) {
    const clean = String(model || '').trim();
    if (!clean) return;
    S.aiModelCache.label = clean;
    S.aiModelCache.at = Date.now();
  }

  async function getActiveAiModelLabel() {
    const now = Date.now();
    if (S.aiModelCache.label && now - S.aiModelCache.at < 60000) return S.aiModelCache.label;
    if (S.aiModelCache.promise) return S.aiModelCache.promise;
    S.aiModelCache.promise = fetch('/api/account/model', { cache: 'no-store' })
      .then(r => (r.ok ? r.json().catch(() => null) : null))
      .then((data) => {
        const name = String((data && (data.model || data.effectiveModel)) || '').trim();
        if (name) {
          S.aiModelCache.label = name;
          S.aiModelCache.at = Date.now();
          return name;
        }
        return S.aiModelCache.label || 'AI 模型';
      })
      .catch(() => S.aiModelCache.label || 'AI 模型')
      .finally(() => { S.aiModelCache.promise = null; });
    return S.aiModelCache.promise;
  }

  function pushTranslateStateToDesktop(active, statusText, kind = '') {
    S.activeTranslateState = {
      active: Boolean(active),
      kind: active ? String(kind || '') : '',
      status: active ? String(statusText || '') : '',
    };
    if (!isCompanionOnline() && !S.podcastLiveActive) return;
    fetch('desktop-live-podcast.php', {
      method: 'POST',
      headers: csrfHeaders(true),
      body: JSON.stringify({
        translating: S.activeTranslateState.active,
        translateStatus: S.activeTranslateState.status,
      }),
    }).then(r => r.text()).catch(() => {});
  }

  function createTranslateTracker(progEl, { kind = '', initialText = '正在调用 AI 翻译…', onRetry = null } = {}) {
    if (progEl) {
      const prev = progressTrackers.get(progEl);
      if (prev && prev.dispose) prev.dispose();
    }
    const startedAt = Date.now();
    let currentText = String(initialText || '正在调用 AI 翻译…');
    let settled = false;
    let tickTimer = null;
    let hideTimer = null;

    const renderLoading = () => {
      if (settled) return;
      const elapsedSec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      const fullText = elapsedSec > 0 ? `${currentText} 已等待 ${elapsedSec}s` : currentText;
      if (progEl) {
        progEl.hidden = false;
        progEl.classList.remove('is-done', 'is-error');
        progEl.classList.add('is-loading');
        progEl.textContent = fullText;
      }
    };

    const stopTimers = () => {
      if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
    };

    renderLoading();
    pushTranslateStateToDesktop(true, currentText, kind);
    tickTimer = setInterval(renderLoading, 1000);

    const api = {
      update(nextText, { syncDesktop = false } = {}) {
        if (settled) return;
        currentText = String(nextText || currentText);
        renderLoading();
        if (syncDesktop) pushTranslateStateToDesktop(true, currentText, kind);
      },
      succeed(doneText, autoHideMs = 3500) {
        if (settled) return;
        settled = true;
        stopTimers();
        pushTranslateStateToDesktop(false, '', kind);
        if (progEl) {
          progEl.hidden = false;
          progEl.classList.remove('is-loading', 'is-error');
          progEl.classList.add('is-done');
          progEl.textContent = String(doneText || '✓ 翻译完成');
          if (autoHideMs > 0) {
            hideTimer = setTimeout(() => {
              hideTimer = null;
              if (progressTrackers.get(progEl) === api) progEl.hidden = true;
            }, autoHideMs);
          }
        }
      },
      fail(errMsg) {
        if (settled) return;
        settled = true;
        stopTimers();
        pushTranslateStateToDesktop(false, '', kind);
        const msg = String(errMsg || 'AI 翻译失败');
        if (progEl) {
          progEl.hidden = false;
          progEl.classList.remove('is-loading', 'is-done');
          progEl.classList.add('is-error');
          progEl.textContent = '';
          const span = document.createElement('span');
          span.className = 'media-progress-msg';
          span.textContent = msg;
          progEl.appendChild(span);
          if (typeof onRetry === 'function') {
            const retryBtn = document.createElement('button');
            retryBtn.type = 'button';
            retryBtn.className = 'media-retry-btn';
            retryBtn.textContent = '重试';
            retryBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              onRetry();
            });
            progEl.appendChild(retryBtn);
          }
        }
      },
      cancel(hide = true) {
        if (settled) return;
        settled = true;
        stopTimers();
        pushTranslateStateToDesktop(false, '', kind);
        if (progEl && hide) {
          progEl.classList.remove('is-loading', 'is-done', 'is-error');
          progEl.hidden = true;
        }
      },
      dispose() {
        settled = true;
        stopTimers();
      },
    };
    if (progEl) progressTrackers.set(progEl, api);
    return api;
  }

  /* ---------------- Podcast Preferences & Real-Time Vocab Filtering ---------------- */
  const DEFAULT_PODCAST_PREFS = {
    autoSkipAd: true,
    showVocabPanel: true,
    vocabPanelPosition: 'right',
    vocabFilterStates: ['unlearned', 'learning'],
    excludeBasicWords: true,
    ignoredVocabWords: [],
    pinnedVocabWords: [],
    bilingualOrder: 'original-top',
  };

  function normalizeBilingualOrder(value) {
    return value === 'target-top' ? 'target-top' : 'original-top';
  }

  function normalizeWordList(arr) {
    if (!Array.isArray(arr)) return [];
    return Array.from(new Set(arr.map(w => String(w || '').trim().toLowerCase()).filter(Boolean)));
  }

  function getPodcastPrefs() {
    let raw = null;
    try {
      raw = (S.appBridge && S.appBridge.getPodcastPrefs && S.appBridge.getPodcastPrefs())
        || (window.Store && window.Store.getSettings && window.Store.getSettings().podcastPrefs)
        || null;
    } catch {}
    const pp = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    return {
      autoSkipAd: pp.autoSkipAd !== undefined ? Boolean(pp.autoSkipAd) : DEFAULT_PODCAST_PREFS.autoSkipAd,
      showVocabPanel: pp.showVocabPanel !== undefined ? Boolean(pp.showVocabPanel) : DEFAULT_PODCAST_PREFS.showVocabPanel,
      vocabPanelPosition: ['right', 'left', 'bottom'].includes(pp.vocabPanelPosition)
        ? pp.vocabPanelPosition
        : DEFAULT_PODCAST_PREFS.vocabPanelPosition,
      vocabFilterStates: Array.isArray(pp.vocabFilterStates)
        ? pp.vocabFilterStates.filter(x => ['unlearned', 'learning', 'mastered'].includes(x))
        : DEFAULT_PODCAST_PREFS.vocabFilterStates.slice(),
      excludeBasicWords: pp.excludeBasicWords !== undefined ? Boolean(pp.excludeBasicWords) : DEFAULT_PODCAST_PREFS.excludeBasicWords,
      ignoredVocabWords: normalizeWordList(pp.ignoredVocabWords),
      pinnedVocabWords: normalizeWordList(pp.pinnedVocabWords),
      bilingualOrder: normalizeBilingualOrder(pp.bilingualOrder),
    };
  }

  function savePodcastPrefs(patch) {
    if (!patch || typeof patch !== 'object') return;
    if (S.appBridge && S.appBridge.savePodcastPrefs) {
      S.appBridge.savePodcastPrefs(patch);
      return;
    }
    try {
      if (window.Store && window.Store.getSettings && window.Store.saveSettings) {
        const s = window.Store.getSettings();
        s.podcastPrefs = Object.assign({}, getPodcastPrefs(), patch);
        window.Store.saveSettings(s);
      }
    } catch {}
  }

  function buildVocabFilterLabel(prefs) {
    const p = prefs || getPodcastPrefs();
    const states = Array.isArray(p.vocabFilterStates) ? p.vocabFilterStates : [];
    const names = [];
    if (states.includes('learning')) names.push('正在记忆');
    if (states.includes('unlearned')) names.push('未背过');
    if (states.includes('mastered')) names.push('已记住');
    if (!names.length) {
      return (p.pinnedVocabWords && p.pinnedVocabWords.length) ? '仅置顶' : '已全过滤';
    }
    if (names.length === 3) {
      return p.excludeBasicWords ? '去基础词' : '';
    }
    return names.join('·');
  }

  function buildLearningStateIndex(libraryId) {
    const lib = libraryId || currentVocabLibrary();
    const knownWords = new Set();
    const learningWords = new Set();
    const masteredWords = new Set();
    try {
      const known = window.Store && window.Store.getKnownWords && window.Store.getKnownWords(lib);
      if (known && typeof known.forEach === 'function') {
        known.forEach((key) => {
          const head = String(key || '').split('\u0000')[0].split('|')[0].trim().toLowerCase();
          if (head) knownWords.add(head);
        });
      }
    } catch {}
    try {
      const rev = window.Review;
      if (rev && typeof rev.getLib === 'function') {
        const maxStage = (Array.isArray(rev.INTERVALS_MIN) && rev.INTERVALS_MIN.length) || 8;
        const L = rev.getLib(lib);
        const wordsMap = (L && L.words && typeof L.words === 'object') ? L.words : {};
        Object.keys(wordsMap).forEach((key) => {
          const rec = wordsMap[key];
          if (!rec) return;
          const w = String((rec.word && rec.word.word) || key.split('|')[0] || '').trim().toLowerCase();
          if (!w) return;
          const stage = Number(rec.stage) || 0;
          if (stage >= maxStage) masteredWords.add(w);
          else learningWords.add(w);
        });
      }
    } catch {}
    return { knownWords, learningWords, masteredWords };
  }

  const VOCAB_STATE_RANK = { learning: 0, unlearned: 1, mastered: 2 };

  function compareVocabEntries(a, b) {
    if (Boolean(a.isPinned) !== Boolean(b.isPinned)) return a.isPinned ? -1 : 1;
    const ra = VOCAB_STATE_RANK[a.learningState] ?? 1;
    const rb = VOCAB_STATE_RANK[b.learningState] ?? 1;
    if (ra !== rb) return ra - rb;
    const dc = (Number(b.count) || 0) - (Number(a.count) || 0);
    if (dc !== 0) return dc;
    return String(a.word || '').localeCompare(String(b.word || ''));
  }

  function filterVocabMatches(vocabMatch, libraryId, prefs) {
    const rawMatches = Array.isArray(vocabMatch && vocabMatch.matches) ? vocabMatch.matches : [];
    const p = prefs || getPodcastPrefs();
    const pinnedSet = new Set(normalizeWordList(p.pinnedVocabWords));
    const ignoredSet = new Set(normalizeWordList(p.ignoredVocabWords));
    const allowedStates = new Set(Array.isArray(p.vocabFilterStates) ? p.vocabFilterStates : DEFAULT_PODCAST_PREFS.vocabFilterStates);
    const excludeBasic = p.excludeBasicWords !== undefined ? Boolean(p.excludeBasicWords) : true;
    const idx = buildLearningStateIndex(libraryId || currentVocabLibrary());

    const annotated = [];
    for (const item of rawMatches) {
      if (!item || !item.word) continue;
      const lower = String(item.word).trim().toLowerCase();
      if (!lower) continue;
      let learningState = 'unlearned';
      if (idx.knownWords.has(lower)) learningState = 'mastered';
      else if (idx.learningWords.has(lower)) learningState = 'learning';
      else if (idx.masteredWords.has(lower)) learningState = 'mastered';

      const isPinned = pinnedSet.has(lower);
      const isIgnored = ignoredSet.has(lower);
      const isBasic = Boolean(item.isBasic);
      let included = true;
      if (!isPinned) {
        if (isIgnored) included = false;
        else if (excludeBasic && isBasic) included = false;
        else if (!allowedStates.has(learningState)) included = false;
      }
      annotated.push(Object.assign({}, item, {
        learningState,
        isBasic,
        isPinned,
        isIgnored,
        included,
      }));
    }

    const filtered = annotated.filter(x => x.included).sort(compareVocabEntries);
    const allSorted = annotated.slice().sort((a, b) => {
      if (a.included !== b.included) return a.included ? -1 : 1;
      return compareVocabEntries(a, b);
    });
    const totalHits = filtered.reduce((sum, x) => sum + (Number(x.count) || 1), 0);
    const rawTotalHits = Number(vocabMatch && vocabMatch.totalHits)
      || annotated.reduce((sum, x) => sum + (Number(x.count) || 1), 0);

    return {
      totalHits,
      uniqueCount: filtered.length,
      rawUniqueCount: annotated.length,
      rawTotalHits,
      matches: filtered,
      allMatches: allSorted,
    };
  }

  function getFilteredPodcastVocab(prefs) {
    return filterVocabMatches(S.activePodcastVocab, currentVocabLibrary(), prefs || getPodcastPrefs());
  }

  function getFilteredNovelVocab(prefs) {
    return filterVocabMatches(S.activeNovelVocab, currentVocabLibrary(), prefs || getPodcastPrefs());
  }

  function computePodcastVocabFilterSig(prefs, filtered) {
    const p = prefs || getPodcastPrefs();
    const f = filtered || getFilteredPodcastVocab(p);
    const lib = currentVocabLibrary();
    const wordsSig = f.matches.map(m => `${m.word}:${m.learningState}:${m.isPinned ? 1 : 0}`).join(',');
    return `${S.activePodcast ? S.activePodcast.id : ''}|${lib}|${p.showVocabPanel ? 1 : 0}|${p.vocabPanelPosition}|${p.vocabFilterStates.join(',')}|${p.excludeBasicWords ? 1 : 0}|${wordsSig}`;
  }

  function computeNovelVocabFilterSig(prefs, filtered) {
    const p = prefs || getPodcastPrefs();
    const f = filtered || getFilteredNovelVocab(p);
    const lib = currentVocabLibrary();
    const wordsSig = f.matches.map(m => `${m.word}:${m.learningState}:${m.isPinned ? 1 : 0}`).join(',');
    return `${S.activeNovel ? S.activeNovel.id : ''}|${lib}|${p.showVocabPanel ? 1 : 0}|${p.vocabPanelPosition}|${p.vocabFilterStates.join(',')}|${p.excludeBasicWords ? 1 : 0}|${wordsSig}`;
  }

  function needsBasicWordAnnotation(vocabMatch) {
    const list = (vocabMatch && Array.isArray(vocabMatch.matches)) ? vocabMatch.matches : [];
    return list.length > 0 && list.some(m => m && typeof m.isBasic !== 'boolean');
  }

  function syncPodcastPrefsUI() {
    const prefs = getPodcastPrefs();
    const autoSkipEl = $('#chk-podcast-auto-skip-ad');
    if (autoSkipEl) autoSkipEl.checked = Boolean(prefs.autoSkipAd);
    const showVocabEl = $('#chk-podcast-show-vocab');
    if (showVocabEl) showVocabEl.checked = Boolean(prefs.showVocabPanel);
    const posEl = $('#sel-podcast-vocab-pos');
    if (posEl) {
      posEl.value = prefs.vocabPanelPosition;
      posEl.disabled = !prefs.showVocabPanel;
    }
    const filterBody = $('#podcast-vocab-filter-body');
    if (filterBody) {
      filterBody.hidden = !prefs.showVocabPanel;
      filterBody.style.display = prefs.showVocabPanel ? '' : 'none';
    }
    $$('#podcast-vocab-config input[data-vocab-state]').forEach((chk) => {
      const st = chk.dataset.vocabState;
      chk.checked = prefs.vocabFilterStates.includes(st);
    });
    const basicEl = $('#chk-podcast-exclude-basic');
    if (basicEl) basicEl.checked = Boolean(prefs.excludeBasicWords);
    const novelShowVocabEl = $('#chk-novel-show-vocab');
    if (novelShowVocabEl) novelShowVocabEl.checked = Boolean(prefs.showVocabPanel);
    const novelPosEl = $('#sel-novel-vocab-pos');
    if (novelPosEl) {
      novelPosEl.value = prefs.vocabPanelPosition;
      novelPosEl.disabled = !prefs.showVocabPanel;
    }
    const novelFilterBody = $('#novel-vocab-filter-body');
    if (novelFilterBody) {
      novelFilterBody.hidden = !prefs.showVocabPanel;
      novelFilterBody.style.display = prefs.showVocabPanel ? '' : 'none';
    }
    $$('#novel-vocab-config input[data-novel-vocab-state]').forEach((chk) => {
      const st = chk.dataset.novelVocabState;
      chk.checked = prefs.vocabFilterStates.includes(st);
    });
    const novelBasicEl = $('#chk-novel-exclude-basic');
    if (novelBasicEl) novelBasicEl.checked = Boolean(prefs.excludeBasicWords);
    const podOrderEl = $('#sel-podcast-bilingual-order');
    if (podOrderEl) podOrderEl.value = prefs.bilingualOrder;
    const novelOrderEl = $('#sel-novel-bilingual-order');
    if (novelOrderEl) novelOrderEl.value = prefs.bilingualOrder;
    const podOrderRow = $('#podcast-bilingual-order-row');
    if (podOrderRow) {
      const podMode = (S.activePodcast && S.activePodcast.displayMode) || $('#sel-podcast-mode')?.value || 'bilingual';
      podOrderRow.hidden = podMode !== 'bilingual';
    }
    const novelOrderRow = $('#novel-bilingual-order-row');
    if (novelOrderRow) {
      const novelMode = (S.activeNovel && S.activeNovel.displayMode) || $('#sel-novel-mode')?.value || 'original';
      novelOrderRow.hidden = novelMode !== 'bilingual';
    }
  }

  function applyBilingualOrderChange(nextOrder) {
    const order = normalizeBilingualOrder(nextOrder);
    savePodcastPrefs({ bilingualOrder: order });
    syncPodcastPrefsUI();
    if (S.activePodcast) M.renderPodcastDeck();
    if (S.activeNovel && S.activeNovelPage) M.renderNovelDeck();
    if (S.activeChannel === 'podcast' || S.activeChannel === 'novel') {
      notifyWallpaperUpdate(true, true);
    }
    if (S.activePodcast) {
      M.syncCurrentCueToPatrick(true);
    }
    if (S.activeChannel === 'novel' && S.activeNovel && S.activeNovelPage) {
      M.pushNovelToPatrick(false);
    }
  }

  function updatePodcastVocabHitsButton(filtered) {
    const hitBtn = $('#btn-podcast-vocab-hits');
    if (!hitBtn) return;
    const f = filtered || getFilteredPodcastVocab();
    const rawCount = f.rawUniqueCount || 0;
    const activeCount = f.uniqueCount || 0;
    if (rawCount > 0 && activeCount !== rawCount) {
      hitBtn.textContent = `词书命中 ${activeCount}/${rawCount}`;
      hitBtn.title = `原命中 ${rawCount} 词，按当前筛选实时捕捉 ${activeCount} 词（点击管理逐词置顶或屏蔽）`;
    } else {
      hitBtn.textContent = `词书命中 ${activeCount}`;
      hitBtn.title = `当前实时捕捉 ${activeCount} 个词书词汇（点击管理逐词置顶或屏蔽）`;
    }
  }

  function updateNovelVocabHitsButton(filtered) {
    const hitBtn = $('#btn-novel-vocab-hits');
    if (!hitBtn) return;
    const f = filtered || getFilteredNovelVocab();
    const rawCount = f.rawUniqueCount || 0;
    const activeCount = f.uniqueCount || 0;
    if (rawCount > 0 && activeCount !== rawCount) {
      hitBtn.textContent = `词书命中 ${activeCount}/${rawCount}`;
      hitBtn.title = `原命中 ${rawCount} 词，按当前筛选实时捕捉 ${activeCount} 词（点击管理逐词置顶、屏蔽或查页）`;
    } else {
      hitBtn.textContent = `词书命中 ${activeCount}`;
      hitBtn.title = `当前实时捕捉 ${activeCount} 个词书词汇（点击管理逐词置顶、屏蔽或查页）`;
    }
  }

  function applyPodcastVocabPrefsChange({ refreshModal = false } = {}) {
    syncPodcastPrefsUI();
    const prefs = getPodcastPrefs();
    const filtered = getFilteredPodcastVocab(prefs);
    S.lastPodcastVocabFilterSig = computePodcastVocabFilterSig(prefs, filtered);
    if (S.activePodcast) {
      M.renderPodcastDeck();
      if (S.activeChannel === 'podcast') notifyWallpaperUpdate(false, true);
      if (S.podcastLiveActive) M.syncPodcastLiveDesktop({ forceFull: true });
    }
    if (S.activeNovel && S.activeNovelPage) {
      const nFiltered = getFilteredNovelVocab(prefs);
      S.lastNovelVocabFilterSig = computeNovelVocabFilterSig(prefs, nFiltered);
      M.renderNovelDeck();
      if (S.activeChannel === 'novel') notifyWallpaperUpdate(true, true);
    }
    const modal = $('#media-vocab-modal');
    if (refreshModal && modal && !modal.hidden && S.currentVocabModalData) {
      renderVocabModalBody();
    }
  }


  async function onLibraryChanged(lib) {
    const nextLib = lib || currentVocabLibrary();
    const tasks = [];
    if (S.activePodcast && S.activePodcastCues.length) {
      tasks.push(M.rematchActivePodcastVocab(nextLib, { silent: true }));
    }
    if (S.activeNovel) {
      tasks.push(M.rematchActiveNovelVocab(nextLib));
    }
    if (tasks.length) await Promise.all(tasks);
  }

  function onLearningStateChanged() {
    const modal = $('#media-vocab-modal');
    const modalOpen = Boolean(modal && !modal.hidden && S.currentVocabModalData);
    if (!S.activePodcast && !S.activeNovel && !modalOpen) return;
    const prefs = getPodcastPrefs();
    if (S.activePodcast) {
      const filtered = getFilteredPodcastVocab(prefs);
      const sig = computePodcastVocabFilterSig(prefs, filtered);
      if (sig !== S.lastPodcastVocabFilterSig) {
        S.lastPodcastVocabFilterSig = sig;
        M.renderPodcastDeck();
        if (S.activeChannel === 'podcast') notifyWallpaperUpdate(false, true);
        if (S.podcastLiveActive) M.syncPodcastLiveDesktop({ forceFull: true });
      }
    }
    if (S.activeNovel && S.activeNovelPage) {
      const nFiltered = getFilteredNovelVocab(prefs);
      const nSig = computeNovelVocabFilterSig(prefs, nFiltered);
      if (nSig !== S.lastNovelVocabFilterSig) {
        S.lastNovelVocabFilterSig = nSig;
        M.renderNovelDeck();
        if (S.activeChannel === 'novel') notifyWallpaperUpdate(false, true);
      }
    }
    if (modalOpen) {
      renderVocabModalBody();
    }
  }

  /* Render interactive clickable text with target vocabulary and page notes highlighted. */
  function renderInteractiveParagraph(text, hitSet, contextText, noteMap, opts) {
    const wrap = document.createElement('div');
    const delegated = Boolean(opts && opts.delegated);
    const tokens = String(text || '').match(/[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]*|[^A-Za-zÀ-ÿ]+/g) || [String(text || '')];
    for (const tok of tokens) {
      if (/^[A-Za-zÀ-ÿ]/.test(tok)) {
        const span = document.createElement('span');
        const lower = tok.toLowerCase();
        const hit = hitSet[lower];
        const noted = noteMap ? (noteMap[lower] || (hit && noteMap[String(hit.word || '').toLowerCase()])) : null;
        span.className = 'media-word' + (hit ? ' hit' : '') + (noted ? ' noted' : '');
        span.textContent = tok;
        if (noted) {
          span.dataset.noteColor = noted.color || 'amber';
        }
        const tipParts = [];
        if (noted && noted.note) tipParts.push(`${noted.note}`);
        else if (noted) tipParts.push('已标注');
        if (hit && hit.meaning) tipParts.push(`${hit.word} ${hit.phonetic || ''} · ${hit.meaning}`);
        if (tipParts.length) span.title = tipParts.join(' ｜ ');
        if (delegated) {
          span.dataset.lookupWord = hit ? hit.word : tok;
        } else {
          span.addEventListener('click', (e) => {
            e.stopPropagation();
            lookupWord(hit ? hit.word : tok, contextText || text);
          });
        }
        wrap.appendChild(span);
      } else {
        wrap.appendChild(document.createTextNode(tok));
      }
    }
    return wrap;
  }


  function resolveCueDisplay(cue, pod, bilingualOrder) {
    if (!cue) return { primary: '', secondary: '', origSlot: 'none' };
    const mode = (pod && pod.displayMode) || 'bilingual';
    const lang = (pod && pod.targetLang) || 'zh';
    const tr = (cue.translations && cue.translations[lang]) || '';
    if (mode === 'original') return { primary: cue.text, secondary: '', origSlot: 'primary' };
    if (mode === 'target') return { primary: tr || cue.text, secondary: '', origSlot: tr ? 'none' : 'primary' };
    const order = normalizeBilingualOrder(bilingualOrder || getPodcastPrefs().bilingualOrder);
    if (order === 'target-top' && tr) return { primary: tr, secondary: cue.text, origSlot: 'secondary' };
    return { primary: cue.text, secondary: tr, origSlot: 'primary' };
  }

  function notifyWallpaperUpdate(pushDesktop = false, immediate = false) {
    if (S.appBridge && S.appBridge.repaintMedia) S.appBridge.repaintMedia(pushDesktop, immediate);
  }

  /* ---------------- Shared Vocab Hit Alert Modal ---------------- */
  function toggleVocabWordIgnore(word) {
    const w = String(word || '').trim().toLowerCase();
    if (!w) return;
    const prefs = getPodcastPrefs();
    const isIgnored = prefs.ignoredVocabWords.includes(w);
    if (isIgnored) {
      const nextIgnored = prefs.ignoredVocabWords.filter(x => x !== w);
      savePodcastPrefs({ ignoredVocabWords: nextIgnored });
      toast(`已恢复捕捉「${word}」`);
    } else {
      const nextIgnored = normalizeWordList(prefs.ignoredVocabWords.concat([w]));
      const nextPinned = prefs.pinnedVocabWords.filter(x => x !== w);
      savePodcastPrefs({ ignoredVocabWords: nextIgnored, pinnedVocabWords: nextPinned });
      toast(`已隐藏「${word}」，不再出现在实时捕捉中`);
    }
    applyPodcastVocabPrefsChange({ refreshModal: true });
  }

  function toggleVocabWordPin(word) {
    const w = String(word || '').trim().toLowerCase();
    if (!w) return;
    const prefs = getPodcastPrefs();
    const isPinned = prefs.pinnedVocabWords.includes(w);
    if (isPinned) {
      const nextPinned = prefs.pinnedVocabWords.filter(x => x !== w);
      savePodcastPrefs({ pinnedVocabWords: nextPinned });
      toast(`已取消置顶「${word}」`);
    } else {
      const nextPinned = normalizeWordList([w].concat(prefs.pinnedVocabWords));
      const nextIgnored = prefs.ignoredVocabWords.filter(x => x !== w);
      savePodcastPrefs({ pinnedVocabWords: nextPinned, ignoredVocabWords: nextIgnored });
      toast(`已置顶「${word}」，将优先显示在实时捕捉中`);
    }
    applyPodcastVocabPrefsChange({ refreshModal: true });
  }

  function renderVocabModalBody() {
    if (!S.currentVocabModalData) return;
    const { sourceTitle, vocabMatch } = S.currentVocabModalData;
    const prefs = getPodcastPrefs();
    const filtered = filterVocabMatches(vocabMatch, currentVocabLibrary(), prefs);
    const activeMatches = filtered.matches || [];
    const allMatches = filtered.allMatches || [];

    const titleEl = $('#media-vocab-title');
    if (titleEl) titleEl.textContent = `《${sourceTitle}》词书命中提醒`;
    const sumEl = $('#media-vocab-summary');
    if (sumEl) {
      if (!filtered.rawUniqueCount) {
        sumEl.textContent = '暂未在当前目标词书中匹配到词汇（可先翻译成目标学习语言或切换目标词书后再匹配）。';
      } else if (filtered.uniqueCount === filtered.rawUniqueCount) {
        sumEl.textContent = `在当前目标词书中发现 ${filtered.uniqueCount} 个重点单词（共出现 ${filtered.totalHits} 次），已自动在壁纸与派大星字幕中特别高亮标注。`;
      } else {
        const hiddenCount = Math.max(0, filtered.rawUniqueCount - filtered.uniqueCount);
        sumEl.textContent = `共命中 ${filtered.rawUniqueCount} 个词书单词，当前实时捕捉 ${filtered.uniqueCount} 个（已按筛选过滤 ${hiddenCount} 个；可在下方逐词置顶或隐藏）。`;
      }
    }

    const list = $('#media-vocab-list');
    if (!list) return;
    const prevScroll = list.scrollTop;
    list.innerHTML = '';
    const addAllBtn = $('#btn-media-vocab-add-all');
    if (addAllBtn) addAllBtn.disabled = !activeMatches.length;

    const STATE_BADGE = {
      learning: { cls: 'st-learning', text: '正在记忆' },
      unlearned: { cls: 'st-unlearned', text: '未背过' },
      mastered: { cls: 'st-mastered', text: '已记住' },
    };

    allMatches.slice(0, 120).forEach(item => {
      const row = document.createElement('div');
      row.className = 'media-vocab-row' + (item.included ? '' : ' is-filtered-out');
      const st = STATE_BADGE[item.learningState] || STATE_BADGE.unlearned;
      const tags = [`<span class="media-vocab-tag ${st.cls}">${st.text}</span>`];
      if (item.isBasic) tags.push('<span class="media-vocab-tag">基础词</span>');
      if (item.isPinned) tags.push('<span class="media-vocab-tag st-pinned">已置顶</span>');
      if (item.isIgnored) tags.push('<span class="media-vocab-tag st-ignored">已屏蔽</span>');

      const left = document.createElement('div');
      left.style.flex = '1';
      left.style.minWidth = '0';
      left.innerHTML = `
        <div>
          <span class="media-vocab-word">${escapeHtml(item.word)}</span>
          ${item.phonetic ? `<span class="media-vocab-phon">${escapeHtml(item.phonetic)}</span>` : ''}
          <span class="media-vocab-count">出现 ${item.count} 次</span>
          <span class="media-vocab-tags">${tags.join('')}</span>
        </div>
        <div class="media-vocab-mean">${escapeHtml((item.pos ? item.pos + ' ' : '') + (item.meaning || ''))}</div>
        ${item.snippet ? `<div class="media-vocab-snip">${escapeHtml(item.snippet)}</div>` : ''}
      `;

      const actions = document.createElement('div');
      actions.className = 'media-vocab-actions';

      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'btn small ' + (item.isPinned ? 'soft' : 'ghost');
      pinBtn.textContent = item.isPinned ? '取消置顶' : '优先显示';
      pinBtn.title = item.isPinned ? '取消优先显示' : '置顶此词并强制显示在实时捕捉中';
      pinBtn.addEventListener('click', () => toggleVocabWordPin(item.word));

      const hideBtn = document.createElement('button');
      hideBtn.type = 'button';
      hideBtn.className = 'btn small ghost';
      hideBtn.textContent = item.isIgnored ? '恢复捕捉' : '隐藏此词';
      hideBtn.title = item.isIgnored ? '取消屏蔽，恢复实时捕捉' : '屏蔽此词，不再显示在实时捕捉中';
      hideBtn.addEventListener('click', () => toggleVocabWordIgnore(item.word));

      const srsBtn = document.createElement('button');
      srsBtn.type = 'button';
      srsBtn.className = 'btn small soft';
      const already = S.appBridge && S.appBridge.isWordInSrs && S.appBridge.isWordInSrs(item);
      srsBtn.textContent = already ? '已在记忆本' : '+ 加入记忆本';
      srsBtn.disabled = Boolean(already);
      srsBtn.addEventListener('click', () => {
        if (S.appBridge && S.appBridge.addWordToSrs) {
          S.appBridge.addWordToSrs(item);
          toast(`已将「${item.word}」加入艾宾浩斯记忆本`);
          onLearningStateChanged();
        }
      });

      if (S.activeChannel === 'novel' && S.activeNovel) {
        const locateBtn = document.createElement('button');
        locateBtn.type = 'button';
        locateBtn.className = 'btn small ghost';
        locateBtn.innerHTML = '<img class="wp-ic" src="assets/icons/feat-locate-page.png" alt="" aria-hidden="true"><span>查页/笔记</span>';
        locateBtn.title = '在全书中查找此词出现页面并标注笔记';
        locateBtn.addEventListener('click', () => {
          const vm = $('#media-vocab-modal');
          if (vm) vm.hidden = true;
          M.openNovelNotesModal({ tab: 'find', query: item.word });
        });
        actions.append(pinBtn, hideBtn, locateBtn, srsBtn);
      } else {
        actions.append(pinBtn, hideBtn, srsBtn);
      }
      row.append(left, actions);
      list.appendChild(row);
    });
    if (prevScroll > 0) list.scrollTop = prevScroll;
  }

  function openVocabModal(sourceTitle, vocabMatch) {
    const modal = $('#media-vocab-modal');
    if (!modal) return;
    S.currentVocabModalData = { sourceTitle, vocabMatch };
    renderVocabModalBody();
    modal.hidden = false;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* ---------------- Real-Time Word Lookup ---------------- */
  async function lookupWord(word, context) {
    const card = $('#media-lookup-card');
    if (!card) return;
    card.hidden = false;
    S.currentLookupContext = String(context || '').trim();
    const isNovel = S.activeChannel === 'novel' && Boolean(S.activeNovel);
    const findBtn = $('#btn-lookup-find-pages');
    if (findBtn) findBtn.hidden = !isNovel;
    const noteBtn = $('#btn-lookup-add-note');
    if (noteBtn) noteBtn.hidden = !isNovel;
    $('#lookup-word').textContent = word;
    $('#lookup-phonetic').textContent = '查询中…';
    $('#lookup-meaning').textContent = '';
    S.currentLookupEntry = { word, phonetic: '', pos: '', meaning: '' };
    try {
      const data = await apiJson('/api/media/lookup', {
        method: 'POST',
        body: { word, context, library: currentVocabLibrary() },
      });
      const entry = data.entry || { word, meaning: '未查到释义' };
      S.currentLookupEntry = entry;
      $('#lookup-word').textContent = entry.word || word;
      $('#lookup-phonetic').textContent = entry.phonetic || '';
      $('#lookup-meaning').textContent = (entry.pos ? entry.pos + ' ' : '') + (entry.meaning || '');
      const addBtn = $('#btn-lookup-add-srs');
      const already = S.appBridge && S.appBridge.isWordInSrs && S.appBridge.isWordInSrs(entry);
      if (addBtn) {
        addBtn.textContent = already ? '已在记忆本' : '+ 加入记忆本';
        addBtn.disabled = Boolean(already);
      }
      // Also surface lookup in Patrick bubble quietly!
      pushPatrickSubtitle({
        mode: 'novel',
        header: '派大星查词',
        primary: `${entry.word || word} ${entry.phonetic || ''}`.trim(),
        secondary: (entry.pos ? entry.pos + ' ' : '') + (entry.meaning || ''),
        ms: 8000,
      });
    } catch (err) {
      $('#lookup-phonetic').textContent = '';
      $('#lookup-meaning').textContent = err.message || '查词失败';
    }
  }

  async function pushPatrickSubtitle(payload) {
    try {
      await fetch('pet-subtitle.php', {
        method: 'POST',
        headers: csrfHeaders(true),
        body: JSON.stringify(payload),
      });
    } catch {}
  }


  function renderPermissionGuide(kind, listEl, modalEl, forceShowAnim = false) {
    const isBooks = kind === 'books';
    const localBtnLabel = isBooks ? '拖入或选择 TXT / EPUB' : '拖入或选择本地音频 / 字幕';
    const appIconSrc = 'assets/favicon-128.png?v=20261022';
    const animKey = 'wp_perm_anim_seen_v1';
    let showAnim = Boolean(forceShowAnim);
    try {
      if (!showAnim && !window.localStorage.getItem(animKey)) {
        showAnim = true;
        window.localStorage.setItem(animKey, '1');
      }
    } catch {}

    const animBlock = showAnim ? `
        <div class="perm-stage" aria-hidden="true">
          <div class="perm-dual">
            <div class="perm-win perm-win-finder">
              <div class="perm-win-bar">
                <span class="perm-dot r"></span><span class="perm-dot y"></span><span class="perm-dot g"></span>
                <span class="perm-win-title">访达 · 应用程序</span>
              </div>
              <div class="perm-finder-body">
                <div class="perm-finder-item">
                  <img class="perm-app-icon" src="${appIconSrc}" alt="WordPaper" width="36" height="36">
                  <span>WordPaper.app</span>
                </div>
              </div>
            </div>
            <div class="perm-drag-bridge">
              <span class="perm-drag-line"></span>
              <span class="perm-drag-chevron">›</span>
            </div>
            <div class="perm-win perm-win-settings">
              <div class="perm-win-bar">
                <span class="perm-dot r"></span><span class="perm-dot y"></span><span class="perm-dot g"></span>
                <span class="perm-win-title">完全磁盘访问权限</span>
              </div>
              <div class="perm-win-row perm-drop-slot">
                <img class="perm-app-icon small" src="${appIconSrc}" alt="WordPaper" width="28" height="28">
                <div class="perm-app-copy">
                  <b>WordPaper</b>
                  <span>拖入此处即授权</span>
                </div>
                <div class="perm-toggle-wrap">
                  <span class="perm-toggle-track"><span class="perm-toggle-knob"></span></span>
                  <span class="perm-pointer-ring"></span>
                </div>
              </div>
            </div>
            <div class="perm-drag-ghost">
              <img class="perm-app-icon" src="${appIconSrc}" alt="" width="34" height="34">
              <span class="perm-ghost-cursor">↖</span>
            </div>
          </div>
        </div>` : '';

    listEl.innerHTML = `
      <div class="perm-guide">
        ${animBlock}
        ${isBooks ? '' : `
          <div class="media-url-grab">
            <input id="inp-podcast-url" type="url" placeholder="粘贴 Apple 播客单集链接或 RSS 地址（https://...）">
            <button id="btn-podcast-fetch-url" class="btn small primary" type="button">抓取单集与字幕</button>
          </div>
        `}
        <div class="muted" style="font-size:12.5px;line-height:1.65;padding:10px 12px;border-radius:12px;background:rgba(128,128,128,0.08)">
          ${isBooks
            ? `需要授权「完全磁盘访问权限」才能自动扫描 Apple 图书。若系统设置中开关已打开仍提示无权限，请将 WordPaper 开关关闭后重新打开一次（或先选中点左下角 <b>−</b> 移除，再点 <b>+</b> 重新添加 <code>/Applications/WordPaper.app</code>），再按 <b>⌘Q</b> 重启 WordPaper。`
            : `直读本机 <b>Apple 播客官方 TTML 字幕</b>需授予「完全磁盘访问权限」：若系统设置中开关已打开仍提示无权限，请将 WordPaper 开关关闭后重新打开一次（或先选中点左下角 <b>−</b> 移除，再点 <b>+</b> 重新添加 <code>/Applications/WordPaper.app</code>），再按 <b>⌘Q</b> 重启 WordPaper。`}
          ${showAnim ? '' : `<button id="btn-perm-show-demo" type="button" style="border:none;background:none;color:var(--accent);font-size:12px;cursor:pointer;margin-left:6px;text-decoration:underline">查看授权图解</button>`}
        </div>
        <div class="perm-actions">
          <button id="btn-open-mac-privacy" class="btn primary perm-cta" type="button">打开「完全磁盘访问权限」与访达 →</button>
          <div class="perm-sub-actions">
            <button id="btn-perm-rescan" class="btn small soft" type="button">↻ 重新扫描</button>
            ${isBooks ? '' : `<button id="btn-open-podcast-cache" class="btn small ghost" type="button">打开播客缓存目录</button>`}
            <button id="btn-perm-local" class="btn small ghost" type="button">${localBtnLabel}</button>
          </div>
        </div>
      </div>
    `;
    $('#btn-perm-show-demo', listEl)?.addEventListener('click', () => {
      renderPermissionGuide(kind, listEl, modalEl, true);
    });
    const fetchUrlBtn = $('#btn-podcast-fetch-url', listEl);
    if (fetchUrlBtn) {
      fetchUrlBtn.addEventListener('click', async () => {
        const inp = $('#inp-podcast-url', listEl);
        const url = (inp && inp.value || '').trim();
        if (!url) return toast('请先粘贴 Apple 播客链接或 RSS 地址');
        fetchUrlBtn.disabled = true; fetchUrlBtn.textContent = '抓取中…';
        try {
          const res = await apiJson('/api/media/podcasts/fetch-url', {
            method: 'POST',
            body: { url, vocabLibrary: currentVocabLibrary(), targetLang: $('#sel-podcast-lang')?.value || 'zh' },
          });
          modalEl.hidden = true;
          M.setChannel('podcast');
          await M.loadPodcasts();
          await M.selectPodcast(res.podcast.id);
          if (res.vocabMatch && res.vocabMatch.uniqueCount > 0) openVocabModal(res.podcast.title, res.vocabMatch);
          else if (res.transcriptFetched) toast(`已抓取《${res.podcast.title}》与 ${res.cues.length} 句官方字幕 ✓`);
          else toast(`已导入《${res.podcast.title}》，点「抓 Apple 字幕」即可同步官方字幕`);
        } catch (err) {
          toast(err.message || '抓取失败');
        } finally {
          fetchUrlBtn.disabled = false; fetchUrlBtn.textContent = '抓取单集与字幕';
        }
      });
    }
    const podCacheBtn = $('#btn-open-podcast-cache', listEl);
    if (podCacheBtn) {
      podCacheBtn.addEventListener('click', async () => {
        try {
          await apiJson('/api/media/open-podcast-cache', { method: 'POST', body: {} });
          toast('已在访达打开 Apple 播客缓存目录，直接把 .ttml 或 .mp3 拖进 WordPaper 窗口即可');
        } catch (err) {
          toast(err.message || '打开目录失败');
        }
      });
    }
    const openBtn = $('#btn-open-mac-privacy', listEl);
    if (openBtn) {
      openBtn.addEventListener('click', async () => {
        openBtn.disabled = true;
        openBtn.textContent = '正在打开系统设置与访达…';
        try {
          await apiJson('/api/media/open-privacy', { method: 'POST', body: {} });
          openBtn.textContent = '✓ 已打开 · 移除旧项再重新添加 WordPaper 后点重新扫描';
          toast('已打开「完全磁盘访问权限」：若有旧 WordPaper 请先点 − 移除再点 + 重新添加');
        } catch (err) {
          toast(err.message || '打开系统设置失败');
          openBtn.textContent = '打开「完全磁盘访问权限」与访达 →';
        } finally {
          setTimeout(() => { openBtn.disabled = false; }, 1200);
        }
      });
    }
    const rescanBtn = $('#btn-perm-rescan', listEl);
    if (rescanBtn) {
      rescanBtn.addEventListener('click', () => {
        if (isBooks) M.openAppleBooksPicker();
        else openApplePodcastsPicker();
      });
    }
    const localBtn = $('#btn-perm-local', listEl);
    if (localBtn) {
      localBtn.addEventListener('click', () => {
        modalEl.hidden = true;
        const input = isBooks ? $('#file-novel-import') : $('#file-podcast-import');
        if (input) input.click();
      });
    }
  }


  function buildLiveVocabPayload(vocabMatch) {
    const dict = Object.create(null);
    const order = [];
    const list = (vocabMatch && vocabMatch.matches) || [];
    for (const item of list) {
      if (!item || !item.word) continue;
      const entry = {
        word: item.word,
        phonetic: item.phonetic || '',
        meaning: (item.pos ? item.pos + ' ' : '') + (item.meaning || ''),
        learningState: item.learningState || 'unlearned',
        isPinned: Boolean(item.isPinned),
      };
      order.push(entry);
      dict[String(item.word).toLowerCase()] = entry;
      (item.forms || []).forEach(f => { if (f) dict[String(f).toLowerCase()] = entry; });
    }
    return { vocabDict: dict, vocabOrder: order.slice(0, 30) };
  }


  function isCompanionOnline() {
    return S.companionReady && !(window.Store && window.Store.isGuest && window.Store.isGuest());
  }


  function connectDesktopLiveEvents() {
    if (S.desktopSse || !isCompanionOnline()) return;
    if (S.activeChannel !== 'novel' && S.activeChannel !== 'podcast' && !S.podcastLiveActive) return;
    try {
      S.desktopSse = new EventSource('desktop-live-events');
      S.desktopSse.onerror = () => {
        if (S.desktopSse && S.desktopSse.readyState === 2) {
          try { S.desktopSse.close(); } catch {}
          S.desktopSse = null;
          clearTimeout(S.desktopSseTimer);
          if (isCompanionOnline()) S.desktopSseTimer = setTimeout(connectDesktopLiveEvents, 1500);
        }
      };
      S.desktopSse.addEventListener('novel-page', (ev) => {
        if (S.activeChannel !== 'novel' || !S.activeNovel) return;
        try {
          const d = JSON.parse(ev.data || '{}');
          const seq = Number(d && d.seq) || 0;
          if (seq > lastRemoteNovelSeq) {
            lastRemoteNovelSeq = seq;
            M.handleRemoteNovelEvent(d);
          }
        } catch {}
      });
      S.desktopSse.addEventListener('podcast-action', (ev) => {
        try {
          const d = JSON.parse(ev.data || '{}');
          d._fromSse = true;
          M.handlePodcastActionEvent(d);
        } catch {}
      });
    } catch {}
  }


  async function openApplePodcastsPicker() {
    const modal = $('#media-picker-modal');
    $('#media-picker-title').textContent = '从 macOS Apple 播客导入';
    $('#media-picker-hint').textContent = '已自动扫描本机 Apple Podcasts 已缓存单集、内置 TTML 官方字幕及最近订阅。';
    const list = $('#media-picker-list');
    list.innerHTML = '<div class="muted">正在扫描本机 Apple 播客缓存与内置字幕…</div>';
    modal.hidden = false;
    try {
      const data = await apiJson('/api/media/podcasts/apple-podcasts');
      const episodes = data.episodes || [];
      list.innerHTML = '';
      if (!episodes.length) {
        if (data.permissionRequired) {
          renderPermissionGuide('podcasts', list, modal);
        } else {
          list.innerHTML = '<div class="muted">未发现 Apple Podcasts 已缓存单集，请先在 Apple 播客里下载/播放一集，或点「本地音频/字幕」导入。</div>';
        }
        return;
      }
      const urlBar = document.createElement('div');
      urlBar.className = 'media-url-grab';
      urlBar.style.marginBottom = '10px';
      urlBar.innerHTML = `
        <input id="inp-podcast-url-direct" type="url" placeholder="也可粘贴 Apple 播客单集链接 / 小宇宙 / RSS 地址（https://...）">
        <button id="btn-podcast-fetch-url-direct" class="btn small primary" type="button">抓取链接</button>
      `;
      list.appendChild(urlBar);
      $('#btn-podcast-fetch-url-direct', urlBar)?.addEventListener('click', async () => {
        const inp = $('#inp-podcast-url-direct', urlBar);
        const btn = $('#btn-podcast-fetch-url-direct', urlBar);
        const url = (inp && inp.value || '').trim();
        if (!url) return toast('请先粘贴播客单集链接或 RSS 地址');
        btn.disabled = true; btn.textContent = '抓取中…';
        try {
          const res = await apiJson('/api/media/podcasts/fetch-url', {
            method: 'POST',
            body: { url, vocabLibrary: currentVocabLibrary(), targetLang: $('#sel-podcast-lang')?.value || 'zh' },
          });
          modal.hidden = true;
          M.setChannel('podcast');
          await M.loadPodcasts();
          await M.selectPodcast(res.podcast.id);
          if (res.vocabMatch && res.vocabMatch.uniqueCount > 0) openVocabModal(res.podcast.title, res.vocabMatch);
          else if (res.transcriptFetched) toast(`已抓取《${res.podcast.title}》与 ${res.cues.length} 句官方字幕 ✓`);
          else toast(`已导入《${res.podcast.title}》，点「抓 Apple 字幕」即可同步官方字幕`);
        } catch (err) {
          toast(err.message || '抓取失败');
        } finally {
          btn.disabled = false; btn.textContent = '抓取链接';
        }
      });

      const toolbar = document.createElement('div');
      toolbar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;font-size:12px;color:var(--ink-soft)';
      const cachedCount = episodes.filter(e => e.hasTranscript).length;
      toolbar.innerHTML = `<span>已发现 ${cachedCount} 集现成 Apple 官方字幕（共 ${episodes.length} 集）</span>`;
      const refreshBtn = document.createElement('button');
      refreshBtn.type = 'button'; refreshBtn.className = 'btn small soft'; refreshBtn.textContent = '刷新扫描';
      refreshBtn.addEventListener('click', () => openApplePodcastsPicker());
      toolbar.appendChild(refreshBtn);
      list.appendChild(toolbar);

      episodes.forEach(ep => {
        const row = document.createElement('div');
        row.className = 'media-picker-row';
        const subBadge = ep.hasTranscript
          ? ' · 已缓存 Apple 官方字幕'
          : (ep.hasAppleTranscript ? ' · Apple 官方有字幕（点开字幕即自动同步）' : ' · 无官方字幕（可配 RSS/字幕文件）');
        const sizePart = ep.sizeMB ? ` · ${ep.sizeMB} MB` : '';
        row.innerHTML = `
          <div class="media-picker-info">
            <strong>${escapeHtml(ep.title)}</strong>
            <span>${escapeHtml(ep.showTitle)}${sizePart}${ep.durationSec ? ' · ' + fmtTime(ep.durationSec) : ''}${subBadge}</span>
          </div>
        `;
        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:6px;flex-shrink:0;align-items:center';
        if (!ep.hasTranscript && ep.hasAppleTranscript && ep.appleEpisodeUrl) {
          const openEpBtn = document.createElement('button');
          openEpBtn.type = 'button'; openEpBtn.className = 'btn small soft'; openEpBtn.textContent = '去播客点字幕';
          openEpBtn.title = '在 Apple 播客打开这一集，点一下「字幕」图标，本列表会自动检测到缓存的 TTML 官方字幕';
          openEpBtn.addEventListener('click', async () => {
            M.primePodcastAudioUnlock();
            try {
              await apiJson('/api/media/open-apple-podcast', { method: 'POST', body: { url: ep.appleEpisodeUrl } });
              M.startHandoff(ep.trackId);
              toast('已在 Apple 播客打开该单集：点开字幕或播放后，WordPaper 会自动关闭原播客并无缝接管 ✓');
              clearInterval(S.pickerTtmlWatchTimer);
              let tries = 0;
              S.pickerTtmlWatchTimer = setInterval(async () => {
                tries += 1;
                if (tries > 25 || modal.hidden) { clearInterval(S.pickerTtmlWatchTimer); S.pickerTtmlWatchTimer = null; return; }
                try {
                  const fresh = await apiJson('/api/media/podcasts/apple-podcasts');
                  const matched = (fresh.episodes || []).find(x => (ep.trackId && x.trackId === ep.trackId) || x.title === ep.title);
                  if (matched && matched.hasTranscript) {
                    clearInterval(S.pickerTtmlWatchTimer); S.pickerTtmlWatchTimer = null;
                    if (!S.pendingHandoff) {
                      openApplePodcastsPicker();
                      toast(`已检测到《${ep.title}》的 Apple 官方字幕，可直接带字幕导入 ✓`);
                    }
                  }
                } catch {}
              }, 1800);
            } catch (err) { toast(err.message || '打开 Apple 播客失败'); }
          });
          actions.appendChild(openEpBtn);
        }
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'btn small primary'; btn.textContent = ep.hasTranscript ? '带字幕导入' : '导入';
        btn.addEventListener('click', async () => {
          btn.disabled = true; btn.textContent = '导入中…';
          try {
            const res = await apiJson('/api/media/podcasts/import', {
              method: 'POST',
              body: {
                source: 'apple-podcasts',
                title: ep.title,
                showTitle: ep.showTitle,
                trackId: ep.trackId || '',
                audioPath: ep.audioPath,
                audioUrl: ep.audioUrl,
                feedUrl: ep.feedUrl,
                appleEpisodeUrl: ep.appleEpisodeUrl || '',
                ttmlPath: ep.ttmlPath,
                durationSec: ep.durationSec,
                vocabLibrary: currentVocabLibrary(),
                targetLang: $('#sel-podcast-lang')?.value || 'zh',
              },
            });
            modal.hidden = true;
            await M.loadPodcasts();
            await M.selectPodcast(res.podcast.id);
            if (res.vocabMatch && res.vocabMatch.uniqueCount > 0) {
              openVocabModal(res.podcast.title, res.vocabMatch);
            } else if (res.cues && res.cues.length) {
              toast(`已自动抓取《${res.podcast.title}》的 ${res.cues.length} 句官方字幕 ✓`);
            } else {
              toast(`已导入《${res.podcast.title}》，点「抓 Apple 字幕」或去播客点一下字幕即可同步`);
            }
          } catch (err) {
            toast(err.message || '导入播客失败');
            btn.disabled = false; btn.textContent = ep.hasTranscript ? '带字幕导入' : '导入';
          }
        });
        actions.appendChild(btn);
        row.appendChild(actions);
        list.appendChild(row);
      });
    } catch (err) {
      list.innerHTML = `<div class="muted">${escapeHtml(err.message || '扫描失败')}</div>`;
    }
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const s = String(reader.result || '');
        const comma = s.indexOf(',');
        resolve(comma >= 0 ? s.slice(comma + 1) : s);
      };
      reader.onerror = () => reject(new Error('文件读取失败'));
      reader.readAsDataURL(file);
    });
  }


  function notifyCompanionState(up) {
    const next = Boolean(up) && !(window.Store && window.Store.isGuest && window.Store.isGuest());
    if (next === S.companionReady && (next ? Boolean(S.desktopSse || S.desktopSseTimer) : !S.desktopSse)) return;
    S.companionReady = next;
    clearTimeout(S.desktopSseTimer);
    S.desktopSseTimer = 0;
    if (!S.companionReady) {
      if (S.desktopSse) {
        try { S.desktopSse.close(); } catch {}
        S.desktopSse = null;
      }
      return;
    }
    if (S.activeChannel === 'novel' || S.activeChannel === 'podcast' || S.podcastLiveActive) {
      M.seedPodcastActionSeq();
      connectDesktopLiveEvents();
    }
  }


  function bindCoreEvents() {
    // Modals close
    $('#btn-close-media-picker')?.addEventListener('click', () => { $('#media-picker-modal').hidden = true; });
    $('#media-picker-modal')?.addEventListener('click', e => { if (e.target.id === 'media-picker-modal') e.target.hidden = true; });
    $('#btn-close-media-vocab')?.addEventListener('click', () => { $('#media-vocab-modal').hidden = true; });
    $('#media-vocab-modal')?.addEventListener('click', e => { if (e.target.id === 'media-vocab-modal') e.target.hidden = true; });
    $('#btn-media-vocab-add-all')?.addEventListener('click', () => {
      const vm = S.currentVocabModalData && S.currentVocabModalData.vocabMatch;
      const filtered = filterVocabMatches(vm, currentVocabLibrary(), getPodcastPrefs());
      const matches = (filtered && filtered.matches) || [];
      let added = 0;
      matches.slice(0, 60).forEach(item => {
        if (S.appBridge && S.appBridge.addWordToSrs && !S.appBridge.isWordInSrs(item)) {
          S.appBridge.addWordToSrs(item);
          added += 1;
        }
      });
      if (added) onLearningStateChanged();
      toast(added ? `已将 ${added} 个目标词书词汇加入艾宾浩斯记忆本 ✓` : '这些词都已经在你的记忆本里了');
      $('#media-vocab-modal').hidden = true;
    });

    // Lookup card actions
    $('#btn-lookup-close')?.addEventListener('click', () => { $('#media-lookup-card').hidden = true; });
    $('#btn-lookup-speak')?.addEventListener('click', () => {
      if (!S.currentLookupEntry) return;
      pushPatrickSubtitle({
        mode: 'novel',
        header: '派大星查词',
        primary: S.currentLookupEntry.word,
        secondary: S.currentLookupEntry.meaning || '',
        speak: true,
        speakText: S.currentLookupEntry.word,
        ms: 7000,
      });
    });
    $('#btn-lookup-add-srs')?.addEventListener('click', () => {
      if (!S.currentLookupEntry || !S.appBridge || !S.appBridge.addWordToSrs) return;
      S.appBridge.addWordToSrs(S.currentLookupEntry);
      $('#btn-lookup-add-srs').textContent = '已在记忆本';
      $('#btn-lookup-add-srs').disabled = true;
      toast(`已将「${S.currentLookupEntry.word}」加入记忆本`);
    });
    $('#btn-lookup-find-pages')?.addEventListener('click', () => {
      if (!S.currentLookupEntry || !S.activeNovel) return;
      M.openNovelNotesModal({ tab: 'find', query: S.currentLookupEntry.word });
    });
    $('#btn-lookup-add-note')?.addEventListener('click', () => {
      if (!S.currentLookupEntry || !S.activeNovel) return;
      const defaultMeaning = S.currentLookupEntry.meaning
        ? ((S.currentLookupEntry.pos ? S.currentLookupEntry.pos + ' ' : '') + S.currentLookupEntry.meaning)
        : '';
      M.openNovelNotesModal({
        tab: 'notes',
        compose: {
          pageIndex: S.activeNovel.pageIndex || 0,
          word: S.currentLookupEntry.word || '',
          quote: S.currentLookupContext.slice(0, 180),
          note: defaultMeaning,
          color: 'amber',
        },
      });
    });
  }

  Object.assign(M, {
    $, $$, getButtonLabel, setButtonLabel, csrfHeaders, apiJson, toast, currentVocabLibrary, fmtTime, buildHitSet, escapeHtml, readFileAsBase64, updateCachedAiModelLabel, getActiveAiModelLabel, pushTranslateStateToDesktop, createTranslateTracker, normalizeBilingualOrder, normalizeWordList, getPodcastPrefs, savePodcastPrefs, buildVocabFilterLabel, buildLearningStateIndex, compareVocabEntries, filterVocabMatches, getFilteredPodcastVocab, getFilteredNovelVocab, computePodcastVocabFilterSig, computeNovelVocabFilterSig, needsBasicWordAnnotation, syncPodcastPrefsUI, applyBilingualOrderChange, updatePodcastVocabHitsButton, updateNovelVocabHitsButton, applyPodcastVocabPrefsChange, onLibraryChanged, onLearningStateChanged, renderInteractiveParagraph, resolveCueDisplay, notifyWallpaperUpdate, buildLiveVocabPayload, isCompanionOnline, pushPatrickSubtitle, connectDesktopLiveEvents, notifyCompanionState, toggleVocabWordIgnore, toggleVocabWordPin, renderVocabModalBody, openVocabModal, lookupWord, renderPermissionGuide, openApplePodcastsPicker, bindCoreEvents,
  });
})();
