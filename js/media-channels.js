/* media-channels.js — Phase 2: Novel & Podcast wallpaper + Patrick subtitle & lookup channels.
 * Kept modular outside app.js; communicates with App through window.MediaChannels. */
(function () {
  'use strict';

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

  let appBridge = null;
  let activeChannel = 'words'; // 'words' | 'novel' | 'podcast'

  // Novel state
  let novelList = [];
  let activeNovel = null;       // summary
  let activeNovelPage = null;   // { index, chapterTitle, paragraphs, translations }
  let activeNovelVocab = null;  // { totalHits, uniqueCount, matches }
  let activeNovelNotes = [];    // all notes for activeNovel
  let activeNovelPageNotes = []; // notes on activeNovel.pageIndex
  let novelVocabRematchBusy = false;
  let lastNovelVocabFilterSig = '';
  let currentLookupContext = '';
  let novelNotesActiveTab = 'find';
  let lastNovelWordSearchQuery = '';
  let lastNovelWordSearchResult = null;
  let noteComposerState = { editingId: null, pageIndex: 0, quote: '', color: 'amber' };
  let novelAutoTimer = null;
  let lastRemoteNovelSeq = -1;
  let novelPageReqSeq = 0;
  let novelPendingTargetIdx = null;
  let novelPretranslateRunning = false;
  let novelPretranslateStop = false;
  let podcastPretranslateRunning = false;
  let podcastPretranslateStop = false;
  let podcastAutoTransBackoffUntil = 0;

  // Podcast state
  let podcastList = [];
  let activePodcast = null;     // summary
  let activePodcastCues = [];   // [{ id, startSec, endSec, text, translations }]
  let activePodcastVocab = null;
  let activeCueIndex = -1;
  let lastPatrickCueKey = '';
  let podcastLiveActive = false;
  let podcastAutoTransBusy = false;
  let appleTtmlWatchTimer = null;
  let pickerTtmlWatchTimer = null;
  let lastPodcastSyncMeta = null;
  let podcastSyncOffset = 0;     // ttmlTime = audio.currentTime + podcastSyncOffset (auto-computed via Apple ShazamKit!)
  let podcastAlignedOnce = false;
  let podcastAdBreak = false;
  let podcastAdSkipping = false;
  let podcastAdSkipNotice = '';
  let podcastAdSkipNoticeTimer = null;
  let upcomingAdBreak = null;    // { podcastId, adStart, adEnd, adDuration, offsetBefore, offsetAfter, resumeTtml }
  let upcomingAdSkipTimer = null;
  let podcastAdScanBusy = false;
  let podcastLastAdScanAt = 0;
  let podcastLastAdScanPos = -1;
  let podcastLastAutoSkipFailAt = 0;
  let podcastLastAutoSkipFailPos = -1;
  let recentSkippedAdWindows = []; // [{ adStart, adEnd, skippedAt }]
  let suppressedAdWindows = [];    // [{ adStart, adEnd }] when user manually seeks back into a skipped ad
  let programmaticSeekUntil = 0;
  let podcastAlignBusy = false;
  let podcastAlignQueued = false;
  let podcastLastAlignAt = 0;
  let lastPodcastVocabFilterSig = '';
  let podcastVocabRematchBusy = false;
  let desktopSse = null;
  let desktopSseTimer = 0;
  let companionReady = false;
  let appleNowTimer = null;
  let appleNowState = null;
  let appleTakeoverBusy = false;
  let lastLiveHeartbeatAt = 0;
  let lastLiveThemeSig = '';
  let lastPodcastActionSeq = 0;
  let podcastActionPollTimer = null;

  // Lookup / Vocab modal state
  let currentLookupEntry = null;
  let currentVocabModalData = null;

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
    if (appBridge && appBridge.toast) appBridge.toast(msg);
  }

  function currentVocabLibrary() {
    return (appBridge && appBridge.getLibrary && appBridge.getLibrary()) || 'ielts';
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
  const aiModelCache = { label: '', at: 0, promise: null };
  const progressTrackers = new WeakMap();
  let activeTranslateState = { active: false, kind: '', status: '' };

  function updateCachedAiModelLabel(model) {
    const clean = String(model || '').trim();
    if (!clean) return;
    aiModelCache.label = clean;
    aiModelCache.at = Date.now();
  }

  async function getActiveAiModelLabel() {
    const now = Date.now();
    if (aiModelCache.label && now - aiModelCache.at < 60000) return aiModelCache.label;
    if (aiModelCache.promise) return aiModelCache.promise;
    aiModelCache.promise = fetch('/api/account/model', { cache: 'no-store' })
      .then(r => (r.ok ? r.json().catch(() => null) : null))
      .then((data) => {
        const name = String((data && (data.model || data.effectiveModel)) || '').trim();
        if (name) {
          aiModelCache.label = name;
          aiModelCache.at = Date.now();
          return name;
        }
        return aiModelCache.label || 'AI 模型';
      })
      .catch(() => aiModelCache.label || 'AI 模型')
      .finally(() => { aiModelCache.promise = null; });
    return aiModelCache.promise;
  }

  function pushTranslateStateToDesktop(active, statusText, kind = '') {
    activeTranslateState = {
      active: Boolean(active),
      kind: active ? String(kind || '') : '',
      status: active ? String(statusText || '') : '',
    };
    if (!isCompanionOnline() && !podcastLiveActive) return;
    fetch('desktop-live-podcast.php', {
      method: 'POST',
      headers: csrfHeaders(true),
      body: JSON.stringify({
        translating: activeTranslateState.active,
        translateStatus: activeTranslateState.status,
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
      raw = (appBridge && appBridge.getPodcastPrefs && appBridge.getPodcastPrefs())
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
    if (appBridge && appBridge.savePodcastPrefs) {
      appBridge.savePodcastPrefs(patch);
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
    return filterVocabMatches(activePodcastVocab, currentVocabLibrary(), prefs || getPodcastPrefs());
  }

  function getFilteredNovelVocab(prefs) {
    return filterVocabMatches(activeNovelVocab, currentVocabLibrary(), prefs || getPodcastPrefs());
  }

  function computePodcastVocabFilterSig(prefs, filtered) {
    const p = prefs || getPodcastPrefs();
    const f = filtered || getFilteredPodcastVocab(p);
    const lib = currentVocabLibrary();
    const wordsSig = f.matches.map(m => `${m.word}:${m.learningState}:${m.isPinned ? 1 : 0}`).join(',');
    return `${activePodcast ? activePodcast.id : ''}|${lib}|${p.showVocabPanel ? 1 : 0}|${p.vocabPanelPosition}|${p.vocabFilterStates.join(',')}|${p.excludeBasicWords ? 1 : 0}|${wordsSig}`;
  }

  function computeNovelVocabFilterSig(prefs, filtered) {
    const p = prefs || getPodcastPrefs();
    const f = filtered || getFilteredNovelVocab(p);
    const lib = currentVocabLibrary();
    const wordsSig = f.matches.map(m => `${m.word}:${m.learningState}:${m.isPinned ? 1 : 0}`).join(',');
    return `${activeNovel ? activeNovel.id : ''}|${lib}|${p.showVocabPanel ? 1 : 0}|${p.vocabPanelPosition}|${p.vocabFilterStates.join(',')}|${p.excludeBasicWords ? 1 : 0}|${wordsSig}`;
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
      const podMode = (activePodcast && activePodcast.displayMode) || $('#sel-podcast-mode')?.value || 'bilingual';
      podOrderRow.hidden = podMode !== 'bilingual';
    }
    const novelOrderRow = $('#novel-bilingual-order-row');
    if (novelOrderRow) {
      const novelMode = (activeNovel && activeNovel.displayMode) || $('#sel-novel-mode')?.value || 'original';
      novelOrderRow.hidden = novelMode !== 'bilingual';
    }
  }

  function applyBilingualOrderChange(nextOrder) {
    const order = normalizeBilingualOrder(nextOrder);
    savePodcastPrefs({ bilingualOrder: order });
    syncPodcastPrefsUI();
    if (activePodcast) renderPodcastDeck();
    if (activeNovel && activeNovelPage) renderNovelDeck();
    if (activeChannel === 'podcast' || activeChannel === 'novel') {
      notifyWallpaperUpdate(true, true);
    }
    if (activePodcast) {
      syncCurrentCueToPatrick(true);
    }
    if (activeChannel === 'novel' && activeNovel && activeNovelPage) {
      pushNovelToPatrick(false);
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
    lastPodcastVocabFilterSig = computePodcastVocabFilterSig(prefs, filtered);
    if (activePodcast) {
      renderPodcastDeck();
      if (activeChannel === 'podcast') notifyWallpaperUpdate(false, true);
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
    }
    if (activeNovel && activeNovelPage) {
      const nFiltered = getFilteredNovelVocab(prefs);
      lastNovelVocabFilterSig = computeNovelVocabFilterSig(prefs, nFiltered);
      renderNovelDeck();
      if (activeChannel === 'novel') notifyWallpaperUpdate(true, true);
    }
    const modal = $('#media-vocab-modal');
    if (refreshModal && modal && !modal.hidden && currentVocabModalData) {
      renderVocabModalBody();
    }
  }

  async function rematchActivePodcastVocab(lib, { silent = true } = {}) {
    if (!activePodcast || !activePodcastCues.length || podcastVocabRematchBusy) return false;
    const podId = activePodcast.id;
    const targetLib = lib || currentVocabLibrary();
    podcastVocabRematchBusy = true;
    try {
      const res = await apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/match-vocab`, {
        method: 'POST',
        body: { vocabLibrary: targetLib },
      });
      if (!activePodcast || activePodcast.id !== podId) return false;
      if (res && res.podcast) activePodcast = res.podcast;
      if (res && res.vocabMatch) activePodcastVocab = res.vocabMatch;
      const listIdx = podcastList.findIndex(x => x && x.id === podId);
      if (listIdx >= 0 && res && res.podcast) podcastList[listIdx] = res.podcast;
      if (currentVocabModalData && currentVocabModalData.sourceTitle === activePodcast.title) {
        currentVocabModalData.vocabMatch = activePodcastVocab;
      }
      renderPodcastList();
      applyPodcastVocabPrefsChange({ refreshModal: true });
      return true;
    } catch (err) {
      if (!silent) toast(err.message || '重新匹配词书失败');
      return false;
    } finally {
      podcastVocabRematchBusy = false;
    }
  }

  async function rematchActiveNovelVocab(lib) {
    if (!activeNovel || novelVocabRematchBusy) return false;
    const novelId = activeNovel.id;
    const targetLib = lib || currentVocabLibrary();
    novelVocabRematchBusy = true;
    try {
      const res = await apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/match-vocab`, {
        method: 'POST',
        body: { vocabLibrary: targetLib },
      });
      if (!activeNovel || activeNovel.id !== novelId) return false;
      if (res && res.novel) activeNovel = res.novel;
      if (res && res.vocabMatch) activeNovelVocab = res.vocabMatch;
      if (currentVocabModalData && currentVocabModalData.sourceTitle === activeNovel.title) {
        currentVocabModalData.vocabMatch = activeNovelVocab;
      }
      renderNovelShelf();
      renderNovelDeck();
      if (activeChannel === 'novel') notifyWallpaperUpdate(true, true);
      const modal = $('#media-vocab-modal');
      if (modal && !modal.hidden && currentVocabModalData) renderVocabModalBody();
      return true;
    } catch {
      return false;
    } finally {
      novelVocabRematchBusy = false;
    }
  }

  async function onLibraryChanged(lib) {
    const nextLib = lib || currentVocabLibrary();
    const tasks = [];
    if (activePodcast && activePodcastCues.length) {
      tasks.push(rematchActivePodcastVocab(nextLib, { silent: true }));
    }
    if (activeNovel) {
      tasks.push(rematchActiveNovelVocab(nextLib));
    }
    if (tasks.length) await Promise.all(tasks);
  }

  function onLearningStateChanged() {
    const modal = $('#media-vocab-modal');
    const modalOpen = Boolean(modal && !modal.hidden && currentVocabModalData);
    if (!activePodcast && !activeNovel && !modalOpen) return;
    const prefs = getPodcastPrefs();
    if (activePodcast) {
      const filtered = getFilteredPodcastVocab(prefs);
      const sig = computePodcastVocabFilterSig(prefs, filtered);
      if (sig !== lastPodcastVocabFilterSig) {
        lastPodcastVocabFilterSig = sig;
        renderPodcastDeck();
        if (activeChannel === 'podcast') notifyWallpaperUpdate(false, true);
        if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
      }
    }
    if (activeNovel && activeNovelPage) {
      const nFiltered = getFilteredNovelVocab(prefs);
      const nSig = computeNovelVocabFilterSig(prefs, nFiltered);
      if (nSig !== lastNovelVocabFilterSig) {
        lastNovelVocabFilterSig = nSig;
        renderNovelDeck();
        if (activeChannel === 'novel') notifyWallpaperUpdate(false, true);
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

  /* ---------------- Channel Tabs ---------------- */
  function setChannel(ch) {
    if (!['words', 'novel', 'podcast'].includes(ch)) ch = 'words';
    activeChannel = ch;
    $$('#content-channel-tabs .channel-tab').forEach(btn => {
      const on = btn.dataset.channel === ch;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', String(on));
    });
    const wp = $('#channel-words-panel');
    const np = $('#channel-novel-panel');
    const pp = $('#channel-podcast-panel');
    if (wp) wp.hidden = ch !== 'words';
    if (np) np.hidden = ch !== 'novel';
    if (pp) pp.hidden = ch !== 'podcast';
    const importBtn = $('#btn-open-import');
    if (importBtn) importBtn.hidden = ch !== 'words';

    if (ch === 'novel') { connectDesktopLiveEvents(); loadNovels(); }
    if (ch === 'podcast') { connectDesktopLiveEvents(); loadPodcasts(); pollAppleNow(); }
    if (ch === 'words' && !podcastLiveActive && desktopSse) {
      try { desktopSse.close(); } catch {}
      desktopSse = null;
    }
    if (ch !== 'podcast' && podcastLiveActive) {
      const audio = $('#podcast-audio');
      if (audio && !audio.paused) audio.pause();
      // Keep live desktop wallpaper smoothly crossfading into Words/Novel instead of closing it; Patrick auto-exits headphones!
      podcastLiveActive = false;
      updateLiveDesktopButtonUI();
    }
    syncNovelFloatBar();
    if (appBridge && appBridge.onChannelChange) appBridge.onChannelChange(ch);
  }

  function syncNovelFloatBar() {
    const bar = $('#novel-float-bar');
    if (!bar) return;
    const show = activeChannel === 'novel' && Boolean(activeNovel && activeNovelPage);
    bar.hidden = !show;
    if (!show) return;
    const cur = (activeNovel.pageIndex || 0) + 1;
    const total = Math.max(1, activeNovel.totalPages || 1);
    const inp = $('#inp-nbar-page');
    if (inp && document.activeElement !== inp) {
      inp.max = String(total);
      inp.value = String(cur);
    }
    const tot = $('#nbar-total');
    if (tot) tot.textContent = `/ ${total} 页`;
    const prev = $('#btn-nbar-prev'); if (prev) prev.disabled = cur <= 1;
    const next = $('#btn-nbar-next'); if (next) next.disabled = cur >= total;
  }

  async function jumpNovelPage(oneBasedPage) {
    if (!activeNovel) return;
    const novelId = activeNovel.id;
    const total = Math.max(1, activeNovel.totalPages || 1);
    const targetIdx = Math.max(0, Math.min(total - 1, Math.round(Number(oneBasedPage) || 1) - 1));
    const currentIdx = novelPendingTargetIdx != null ? novelPendingTargetIdx : (activeNovel.pageIndex || 0);
    if (targetIdx === currentIdx) { syncNovelFloatBar(); return; }
    novelPendingTargetIdx = targetIdx;
    const reqToken = ++novelPageReqSeq;
    try {
      const data = await apiJson(`/api/media/novels/${encodeURIComponent(novelId)}`, {
        method: 'PATCH',
        body: { pageIndex: targetIdx },
      });
      if (reqToken !== novelPageReqSeq || !activeNovel || activeNovel.id !== novelId) return;
      novelPendingTargetIdx = null;
      activeNovel = data.novel;
      activeNovelPage = data.page;
      syncActiveNovelNotesFromResponse(data);
      renderNovelShelf();
      renderNovelDeck();
      notifyWallpaperUpdate(false, true);
      pushNovelToPatrick(false);
      toast(`已跳到第 ${targetIdx + 1} / ${total} 页`);
    } catch (err) {
      if (reqToken === novelPageReqSeq) novelPendingTargetIdx = null;
      toast((err && err.message) || '跳转页码失败，请重试');
    }
  }

  function resetNovelAutoTimer() {
    clearInterval(novelAutoTimer);
    novelAutoTimer = null;
    const chk = $('#chk-nbar-auto');
    if (!chk || !chk.checked) return;
    const mins = Math.max(1, Number($('#sel-nbar-min')?.value) || 3);
    novelAutoTimer = setInterval(() => {
      if (activeChannel === 'novel' && activeNovel) turnNovelPage(1);
    }, mins * 60000);
  }

  /* ---------------- Wallpaper Render Descriptors ---------------- */
  function getWallpaperState() {
    if (activeChannel === 'novel' && activeNovel && activeNovelPage) {
      const prefs = getPodcastPrefs();
      const filtered = getFilteredNovelVocab(prefs);
      const style = (appBridge && appBridge.getWallpaperStyle && appBridge.getWallpaperStyle()) || {};
      const targetLang = activeNovel.targetLang || 'en';
      const translatedParagraphs = (activeNovelPage.translations && activeNovelPage.translations[targetLang]) || [];
      return {
        page: 'novel',
        novel: {
          id: activeNovel.id,
          title: activeNovel.title,
          chapterTitle: activeNovelPage.chapterTitle || '',
          pageIndex: activeNovel.pageIndex || 0,
          totalPages: activeNovel.totalPages || 1,
          displayMode: activeNovel.displayMode || 'original',
          bilingualOrder: prefs.bilingualOrder,
          targetLang,
          paragraphs: activeNovelPage.paragraphs || [],
          translatedParagraphs,
          vocabMatches: filtered.matches,
          vocabLibraryLabel: style.vocabLibraryLabel || '词书',
          showVocabPanel: Boolean(prefs.showVocabPanel),
          vocabPanelPosition: prefs.vocabPanelPosition,
          vocabFilterLabel: buildVocabFilterLabel(prefs),
          pageNotes: activeNovelPageNotes.slice(),
        },
        metaLabel: `小说 · ${activeNovel.title} · 第 ${(activeNovel.pageIndex || 0) + 1}/${activeNovel.totalPages || 1} 页`,
      };
    }
    if (activeChannel === 'podcast' && activePodcast) {
      const cue = activePodcastCues[Math.max(0, activeCueIndex)] || activePodcastCues[0] || null;
      const prefs = getPodcastPrefs();
      const lines = resolveCueDisplay(cue, activePodcast, prefs.bilingualOrder);
      const filtered = getFilteredPodcastVocab(prefs);
      const style = (appBridge && appBridge.getWallpaperStyle && appBridge.getWallpaperStyle()) || {};
      const nearbyTexts = [];
      if (activePodcastCues.length) {
        const baseIdx = Math.max(0, activeCueIndex);
        for (let d = -2; d <= 4; d++) {
          const c = activePodcastCues[baseIdx + d];
          if (c && c.text) nearbyTexts.push(c.text);
        }
      }
      return {
        page: 'podcast',
        podcast: {
          showTitle: activePodcast.showTitle,
          title: activePodcast.title,
          timeLabel: cue ? fmtTime(cue.startSec) : '',
          primary: lines.primary || activePodcast.title,
          secondary: lines.secondary || (activePodcastCues.length ? '' : '点击左侧「抓 Apple 字幕」或「导入字幕」开启同步字幕'),
          bilingualOrder: prefs.bilingualOrder,
          currentText: cue ? (cue.text || '') : '',
          nearbyTexts,
          vocabMatches: filtered.matches,
          vocabLibraryLabel: style.vocabLibraryLabel || '词书',
          showVocabPanel: Boolean(prefs.showVocabPanel),
          vocabPanelPosition: prefs.vocabPanelPosition,
          vocabFilterLabel: buildVocabFilterLabel(prefs),
          adBreak: Boolean(podcastAdBreak),
          adSkipping: Boolean(podcastAdSkipping),
          adSkipNotice: String(podcastAdSkipNotice || ''),
        },
        metaLabel: `播客 · ${activePodcast.title}`,
      };
    }
    return null;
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
    if (appBridge && appBridge.repaintMedia) appBridge.repaintMedia(pushDesktop, immediate);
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
    if (!currentVocabModalData) return;
    const { sourceTitle, vocabMatch } = currentVocabModalData;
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
      const already = appBridge && appBridge.isWordInSrs && appBridge.isWordInSrs(item);
      srsBtn.textContent = already ? '已在记忆本' : '+ 加入记忆本';
      srsBtn.disabled = Boolean(already);
      srsBtn.addEventListener('click', () => {
        if (appBridge && appBridge.addWordToSrs) {
          appBridge.addWordToSrs(item);
          toast(`已将「${item.word}」加入艾宾浩斯记忆本`);
          onLearningStateChanged();
        }
      });

      if (activeChannel === 'novel' && activeNovel) {
        const locateBtn = document.createElement('button');
        locateBtn.type = 'button';
        locateBtn.className = 'btn small ghost';
        locateBtn.innerHTML = '<img class="wp-ic" src="assets/icons/feat-locate-page.png" alt="" aria-hidden="true"><span>查页/笔记</span>';
        locateBtn.title = '在全书中查找此词出现页面并标注笔记';
        locateBtn.addEventListener('click', () => {
          const vm = $('#media-vocab-modal');
          if (vm) vm.hidden = true;
          openNovelNotesModal({ tab: 'find', query: item.word });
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
    currentVocabModalData = { sourceTitle, vocabMatch };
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
    currentLookupContext = String(context || '').trim();
    const isNovel = activeChannel === 'novel' && Boolean(activeNovel);
    const findBtn = $('#btn-lookup-find-pages');
    if (findBtn) findBtn.hidden = !isNovel;
    const noteBtn = $('#btn-lookup-add-note');
    if (noteBtn) noteBtn.hidden = !isNovel;
    $('#lookup-word').textContent = word;
    $('#lookup-phonetic').textContent = '查询中…';
    $('#lookup-meaning').textContent = '';
    currentLookupEntry = { word, phonetic: '', pos: '', meaning: '' };
    try {
      const data = await apiJson('/api/media/lookup', {
        method: 'POST',
        body: { word, context, library: currentVocabLibrary() },
      });
      const entry = data.entry || { word, meaning: '未查到释义' };
      currentLookupEntry = entry;
      $('#lookup-word').textContent = entry.word || word;
      $('#lookup-phonetic').textContent = entry.phonetic || '';
      $('#lookup-meaning').textContent = (entry.pos ? entry.pos + ' ' : '') + (entry.meaning || '');
      const addBtn = $('#btn-lookup-add-srs');
      const already = appBridge && appBridge.isWordInSrs && appBridge.isWordInSrs(entry);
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

  /* ---------------- NOVELS ---------------- */
  async function seedRemoteNovelSeq() {
    if (lastRemoteNovelSeq >= 0) return;
    try {
      const r = await fetch('pet-novel-page.json', { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json().catch(() => null);
        const seq = Number(d && d.seq) || 0;
        if (lastRemoteNovelSeq < 0) lastRemoteNovelSeq = seq;
      } else if (lastRemoteNovelSeq < 0) {
        lastRemoteNovelSeq = 0;
      }
    } catch {
      if (lastRemoteNovelSeq < 0) lastRemoteNovelSeq = 0;
    }
  }

  async function handleRemoteNovelEvent(d) {
    if (!d || typeof d !== 'object') return;
    if (d.action === 'translate') {
      if (activeNovel) translateNovelPages(1);
      return;
    }
    const hasAuthoritativePage = d.pageIndex !== undefined && d.pageIndex !== null && d.pageIndex !== '' && Number.isInteger(Number(d.pageIndex));
    if (hasAuthoritativePage) {
      const targetPage = Number(d.pageIndex);
      if (!activeNovel) return;
      if (d.novelId && d.novelId !== activeNovel.id) return;
      const loadedPageIdx = activeNovelPage
        ? (activeNovelPage.index !== undefined ? Number(activeNovelPage.index) : Number(activeNovelPage.pageIndex))
        : NaN;
      if (activeNovel.pageIndex === targetPage && loadedPageIdx === targetPage) {
        return;
      }
      const novelId = activeNovel.id;
      novelPendingTargetIdx = null;
      const reqToken = ++novelPageReqSeq;
      try {
        const data = await apiJson(`/api/media/novels/${encodeURIComponent(novelId)}`);
        if (reqToken !== novelPageReqSeq || !activeNovel || activeNovel.id !== novelId) return;
        activeNovel = data.novel;
        activeNovelPage = data.page;
        if (data.vocabMatch) activeNovelVocab = data.vocabMatch;
        syncActiveNovelNotesFromResponse(data);
        renderNovelShelf();
        renderNovelDeck();
        notifyWallpaperUpdate(false, true);
        if (activeNovel && activeNovel.displayMode !== 'original' && !novelPretranslateRunning) {
          prefetchNextNovelPages(activeNovel.id, activeNovel.pageIndex + 1, activeNovel.targetLang || 'en');
        }
      } catch (err) {
        toast((err && err.message) || '同步小说页码失败');
      }
      return;
    }
    if (d.dir) {
      turnNovelPage(Number(d.dir) < 0 ? -1 : 1);
    }
  }

  async function loadNovels() {
    seedRemoteNovelSeq();
    try {
      const data = await apiJson('/api/media/novels');
      novelList = data.novels || [];
      renderNovelShelf();
      if (!activeNovel && novelList.length) {
        await selectNovel(novelList[0].id, false);
      } else if (activeNovel) {
        notifyWallpaperUpdate(false);
      }
    } catch (err) {
      toast(err.message || '无法加载小说书架');
    }
  }

  function renderNovelShelf() {
    const box = $('#novel-shelf');
    if (!box) return;
    box.innerHTML = '';
    if (!novelList.length) {
      box.innerHTML = '<div class="muted">还没有小说，点击上方「Apple 图书」或「TXT / EPUB」导入～</div>';
      const deck = $('#novel-reader-controls');
      if (deck) deck.hidden = true;
      return;
    }
    novelList.forEach(item => {
      const row = document.createElement('div');
      row.className = 'media-item' + (activeNovel && activeNovel.id === item.id ? ' on' : '');
      const body = document.createElement('div');
      body.className = 'media-item-body';
      body.innerHTML = `
        <span class="media-item-title">${escapeHtml(item.title)}</span>
        <span class="media-item-meta">${item.progressPct}% · 第 ${item.pageIndex + 1}/${item.totalPages} 页 · 命中 ${item.vocabSummary?.uniqueCount || 0} 词</span>
      `;
      row.addEventListener('click', () => selectNovel(item.id, true));
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'rem-del'; del.textContent = '×'; del.title = '移除';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        await apiJson(`/api/media/novels/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        if (activeNovel && activeNovel.id === item.id) { activeNovel = null; activeNovelPage = null; activeNovelVocab = null; activeNovelNotes = []; activeNovelPageNotes = []; }
        await loadNovels();
        toast(`已移除《${item.title}》`);
      });
      row.append(body, del);
      box.appendChild(row);
    });
  }

  function syncActiveNovelNotesFromResponse(data) {
    if (!data || typeof data !== 'object') return;
    if (Array.isArray(data.notes)) {
      activeNovelNotes = data.notes.slice();
    }
    if (Array.isArray(data.pageNotes)) {
      activeNovelPageNotes = data.pageNotes.slice();
    } else if (activeNovel) {
      const curPage = Number(activeNovel.pageIndex) || 0;
      activeNovelPageNotes = activeNovelNotes.filter(n => n && Number(n.pageIndex) === curPage);
    }
  }

  function buildPageNoteWordMap(pageNotes) {
    const map = Object.create(null);
    const list = Array.isArray(pageNotes) ? pageNotes : [];
    const vocabMatches = (activeNovelVocab && Array.isArray(activeNovelVocab.matches)) ? activeNovelVocab.matches : [];
    for (const n of list) {
      if (!n) continue;
      const key = String(n.wordKey || n.word || '').trim().toLowerCase();
      if (!key) continue;
      if (!map[key]) map[key] = n;
      // Also highlight inflected forms if the noted word appears in vocabMatch
      const matched = vocabMatches.find(m => m && (String(m.word || '').toLowerCase() === key || (Array.isArray(m.forms) && m.forms.some(f => String(f || '').toLowerCase() === key))));
      if (matched) {
        const base = String(matched.word || '').toLowerCase();
        if (base && !map[base]) map[base] = n;
        for (const f of (matched.forms || [])) {
          const fl = String(f || '').toLowerCase();
          if (fl && !map[fl]) map[fl] = n;
        }
      }
    }
    return map;
  }

  function renderNovelPageNotes() {
    const strip = $('#novel-page-notes');
    const notesBtn = $('#btn-novel-notes');
    const totalCount = activeNovelNotes.length || (activeNovel && Number(activeNovel.notesCount)) || 0;
    if (notesBtn) {
      notesBtn.innerHTML = `<img class="wp-ic" src="assets/icons/feat-notes.png" alt="" aria-hidden="true"><span>查词笔记 ${totalCount}</span>`;
      notesBtn.title = `按词查找全书页码，或管理 ${totalCount} 条阅读标注（快捷键 N）`;
    }
    if (!strip) return;
    if (!activeNovel || !activeNovelPageNotes.length) {
      strip.hidden = true;
      strip.innerHTML = '';
      return;
    }
    strip.hidden = false;
    strip.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'npn-head';
    head.innerHTML = `<span class="memory-sec-h"><img class="wp-ic" src="assets/icons/feat-notes.png" alt="" aria-hidden="true">本页标注（${activeNovelPageNotes.length}）</span>`;
    const addMore = document.createElement('button');
    addMore.type = 'button';
    addMore.className = 'npn-mini-btn';
    addMore.textContent = '+ 标注本页';
    addMore.addEventListener('click', () => {
      openNovelNotesModal({
        tab: 'notes',
        compose: { pageIndex: activeNovel.pageIndex || 0, word: '', quote: ((activeNovelPage && activeNovelPage.paragraphs && activeNovelPage.paragraphs[0]) || '').slice(0, 180), note: '', color: 'amber' },
      });
    });
    head.appendChild(addMore);
    strip.appendChild(head);

    activeNovelPageNotes.forEach((n) => {
      const item = document.createElement('div');
      item.className = 'npn-item';
      const dot = document.createElement('span');
      dot.className = 'nnc-dot c-' + (['amber', 'blue', 'green', 'pink'].includes(n.color) ? n.color : 'amber');
      dot.style.marginTop = '5px';
      const main = document.createElement('div');
      main.className = 'npn-item-main';
      if (n.word) {
        const pill = document.createElement('span');
        pill.className = 'npn-word-pill';
        pill.textContent = n.word;
        main.appendChild(pill);
      }
      main.appendChild(document.createTextNode(n.note || '（已标注）'));
      const acts = document.createElement('div');
      acts.className = 'npn-item-actions';
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'npn-mini-btn';
      editBtn.textContent = '编辑';
      editBtn.addEventListener('click', () => {
        openNovelNotesModal({
          tab: 'notes',
          compose: { editingId: n.id, pageIndex: n.pageIndex, word: n.word || '', quote: n.quote || '', note: n.note || '', color: n.color || 'amber' },
        });
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'npn-mini-btn';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', () => deleteNovelNoteById(n.id));
      acts.append(editBtn, delBtn);
      item.append(dot, main, acts);
      strip.appendChild(item);
    });
  }

  async function selectNovel(id, pushDesktop) {
    try {
      const data = await apiJson(`/api/media/novels/${encodeURIComponent(id)}`);
      activeNovel = data.novel;
      activeNovelPage = data.page;
      activeNovelVocab = data.vocabMatch;
      activeNovelNotes = Array.isArray(data.notes) ? data.notes.slice() : [];
      activeNovelPageNotes = Array.isArray(data.pageNotes)
        ? data.pageNotes.slice()
        : activeNovelNotes.filter(n => n && Number(n.pageIndex) === (activeNovel.pageIndex || 0));
      renderNovelShelf();
      renderNovelDeck();
      notifyWallpaperUpdate(Boolean(pushDesktop));
      if (needsBasicWordAnnotation(activeNovelVocab)) {
        rematchActiveNovelVocab(currentVocabLibrary());
      }
    } catch (err) {
      toast(err.message || '打开小说失败');
    }
  }

  function renderNovelDeck() {
    const deck = $('#novel-reader-controls');
    if (!deck) return;
    if (!activeNovel || !activeNovelPage) { deck.hidden = true; syncNovelFloatBar(); return; }
    deck.hidden = false;
    syncNovelFloatBar();
    $('#novel-active-title').textContent = activeNovel.title;
    $('#novel-page-label').textContent = `${(activeNovel.pageIndex || 0) + 1} / ${activeNovel.totalPages || 1}`;
    const prefs = getPodcastPrefs();
    const filteredVocab = getFilteredNovelVocab(prefs);
    lastNovelVocabFilterSig = computeNovelVocabFilterSig(prefs, filteredVocab);
    updateNovelVocabHitsButton(filteredVocab);
    renderNovelPageNotes();
    $('#sel-novel-mode').value = activeNovel.displayMode || 'original';
    $('#sel-novel-lang').value = activeNovel.targetLang || 'en';
    syncPodcastPrefsUI();
    $('#btn-novel-prev').disabled = (activeNovel.pageIndex || 0) <= 0;
    $('#btn-novel-next').disabled = (activeNovel.pageIndex || 0) >= (activeNovel.totalPages || 1) - 1;

    const textBox = $('#novel-live-text');
    textBox.innerHTML = '';
    const hitSet = buildHitSet(filteredVocab);
    const noteMap = buildPageNoteWordMap(activeNovelPageNotes);
    const mode = activeNovel.displayMode || 'original';
    const order = prefs.bilingualOrder;
    const trans = (activeNovelPage.translations && activeNovelPage.translations[activeNovel.targetLang || 'en']) || [];
    (activeNovelPage.paragraphs || []).forEach((para, idx) => {
      const tPara = trans[idx] || '';
      let primary = para;
      let secondary = '';
      if (mode === 'target') {
        primary = tPara || para;
      } else if (mode === 'bilingual' && tPara) {
        if (order === 'target-top') { primary = tPara; secondary = para; }
        else { primary = para; secondary = tPara; }
      }
      const block = document.createElement('div');
      block.appendChild(renderInteractiveParagraph(primary, hitSet, primary, noteMap));
      if (secondary) {
        const sub = renderInteractiveParagraph(secondary, hitSet, secondary, noteMap);
        sub.className = 'media-para-sub';
        block.appendChild(sub);
      }
      textBox.appendChild(block);
    });
  }

  /* ---------------- Novel Word-to-Page Search & Notes Modal (v2.7.9) ---------------- */
  const NOTE_COLOR_LABELS = { amber: '重点', blue: '词汇', green: '句型', pink: '易错' };

  function escapeRegExp(s) {
    return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function highlightSnippetHtml(snippet, matchedText, fallbackQuery) {
    const raw = String(snippet || '');
    const target = String(matchedText || fallbackQuery || '').trim();
    if (!raw || !target) return escapeHtml(raw);
    const rx = new RegExp(escapeRegExp(target), 'ig');
    let out = '';
    let last = 0;
    let m;
    while ((m = rx.exec(raw)) !== null) {
      if (m.index > last) out += escapeHtml(raw.slice(last, m.index));
      out += `<mark>${escapeHtml(m[0])}</mark>`;
      last = m.index + m[0].length;
      if (!m[0].length) rx.lastIndex++;
    }
    if (last < raw.length) out += escapeHtml(raw.slice(last));
    return out;
  }

  function updateNovelNotesModalHeader() {
    const sub = $('#novel-notes-subtitle');
    if (sub && activeNovel) {
      sub.textContent = `《${activeNovel.title}》· 共 ${activeNovel.totalPages || 1} 页 · 已有 ${activeNovelNotes.length} 条标注`;
    }
  }

  function switchNovelNotesTab(tab) {
    novelNotesActiveTab = tab === 'notes' ? 'notes' : 'find';
    const findTab = $('#tab-novel-find-word');
    const allTab = $('#tab-novel-all-notes');
    const findPanel = $('#panel-novel-find-word');
    const allPanel = $('#panel-novel-all-notes');
    if (findTab) {
      findTab.classList.toggle('on', novelNotesActiveTab === 'find');
      findTab.setAttribute('aria-selected', String(novelNotesActiveTab === 'find'));
    }
    if (allTab) {
      allTab.classList.toggle('on', novelNotesActiveTab === 'notes');
      allTab.setAttribute('aria-selected', String(novelNotesActiveTab === 'notes'));
    }
    if (findPanel) findPanel.hidden = novelNotesActiveTab !== 'find';
    if (allPanel) allPanel.hidden = novelNotesActiveTab !== 'notes';
    if (novelNotesActiveTab === 'notes') renderNovelNotesList();
  }

  function renderNovelQuickWords() {
    const box = $('#novel-quick-words');
    if (!box) return;
    box.innerHTML = '';
    if (!activeNovel) return;
    const filtered = getFilteredNovelVocab(getPodcastPrefs());
    const matches = filtered.matches || [];
    if (!matches.length) return;
    const pageText = [
      ...((activeNovelPage && activeNovelPage.paragraphs) || []),
      ...((activeNovelPage && activeNovelPage.translations && activeNovelPage.translations[activeNovel.targetLang || 'en']) || []),
    ].join(' ').toLowerCase();
    const onPage = [];
    const others = [];
    for (const m of matches) {
      if (!m || !m.word) continue;
      const terms = [m.word, ...(m.forms || [])].filter(Boolean).map(s => String(s).toLowerCase());
      const hitPage = pageText && terms.some(t => pageText.includes(t));
      if (hitPage) onPage.push(m);
      else others.push(m);
    }
    const picked = [...onPage.slice(0, 8), ...others.slice(0, Math.max(0, 14 - Math.min(8, onPage.length)))];
    picked.forEach((m, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'novel-quick-chip' + (i < Math.min(8, onPage.length) ? ' on-page' : '');
      btn.textContent = m.word;
      btn.title = `点击查找「${m.word}」在全书出现的页面`;
      btn.addEventListener('click', () => {
        const inp = $('#inp-novel-word-search');
        if (inp) inp.value = m.word;
        searchNovelWordPages(m.word);
      });
      box.appendChild(btn);
    });
  }

  function setNoteComposerColor(color) {
    const c = ['amber', 'blue', 'green', 'pink'].includes(color) ? color : 'amber';
    noteComposerState.color = c;
    $$('#novel-note-composer .nnc-color-btn').forEach((btn) => {
      btn.classList.toggle('on', btn.dataset.noteColor === c);
    });
  }

  function openNoteComposer({ editingId = null, pageIndex = null, word = '', quote = '', note = '', color = 'amber' } = {}) {
    const box = $('#novel-note-composer');
    if (!box || !activeNovel) return;
    const targetPage = Number.isInteger(Number(pageIndex)) ? Number(pageIndex) : (activeNovel.pageIndex || 0);
    noteComposerState = {
      editingId: editingId || null,
      pageIndex: targetPage,
      quote: String(quote || '').trim(),
      color: ['amber', 'blue', 'green', 'pink'].includes(color) ? color : 'amber',
    };
    const titleEl = $('#novel-note-composer-title');
    if (titleEl) titleEl.textContent = `${noteComposerState.editingId ? '编辑标注' : '新建标注'} · 第 ${targetPage + 1} 页`;
    const wordInp = $('#inp-note-word');
    if (wordInp) wordInp.value = String(word || '');
    const bodyInp = $('#inp-note-body');
    if (bodyInp) bodyInp.value = String(note || '');
    const quoteEl = $('#novel-note-quote');
    if (quoteEl) {
      if (noteComposerState.quote) {
        quoteEl.textContent = `“${noteComposerState.quote}”`;
        quoteEl.hidden = false;
      } else {
        quoteEl.textContent = '';
        quoteEl.hidden = true;
      }
    }
    setNoteComposerColor(noteComposerState.color);
    box.hidden = false;
    setTimeout(() => { (bodyInp || wordInp)?.focus(); }, 20);
  }

  function closeNoteComposer() {
    const box = $('#novel-note-composer');
    if (box) box.hidden = true;
    noteComposerState.editingId = null;
  }

  async function saveNovelNoteFromComposer() {
    if (!activeNovel) return;
    const word = String($('#inp-note-word')?.value || '').trim();
    const note = String($('#inp-note-body')?.value || '').trim();
    if (!word && !note) {
      toast('请至少填写关联词汇或标注内容');
      return;
    }
    const saveBtn = $('#btn-novel-note-save');
    if (saveBtn) saveBtn.disabled = true;
    const novelId = activeNovel.id;
    try {
      let res;
      if (noteComposerState.editingId) {
        res = await apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/notes/${encodeURIComponent(noteComposerState.editingId)}`, {
          method: 'PATCH',
          body: { word, note, quote: noteComposerState.quote, color: noteComposerState.color },
        });
      } else {
        res = await apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/notes`, {
          method: 'POST',
          body: { word, pageIndex: noteComposerState.pageIndex, note, quote: noteComposerState.quote, color: noteComposerState.color },
        });
      }
      if (!activeNovel || activeNovel.id !== novelId) return;
      if (res && res.novel) activeNovel = res.novel;
      syncActiveNovelNotesFromResponse(res);
      closeNoteComposer();
      updateNovelNotesModalHeader();
      renderNovelDeck();
      renderNovelNotesList();
      if (lastNovelWordSearchQuery && novelNotesActiveTab === 'find') {
        searchNovelWordPages(lastNovelWordSearchQuery, { silentEmpty: true });
      }
      notifyWallpaperUpdate(true, true);
      toast('✓ 标注已保存');
    } catch (err) {
      toast((err && err.message) || '保存标注失败');
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  async function deleteNovelNoteById(noteId) {
    if (!activeNovel || !noteId) return;
    const novelId = activeNovel.id;
    try {
      const res = await apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/notes/${encodeURIComponent(noteId)}`, {
        method: 'DELETE',
      });
      if (!activeNovel || activeNovel.id !== novelId) return;
      if (res && res.novel) activeNovel = res.novel;
      syncActiveNovelNotesFromResponse(res);
      updateNovelNotesModalHeader();
      renderNovelDeck();
      renderNovelNotesList();
      if (lastNovelWordSearchQuery && !$('#novel-notes-modal')?.hidden && novelNotesActiveTab === 'find') {
        searchNovelWordPages(lastNovelWordSearchQuery, { silentEmpty: true });
      }
      notifyWallpaperUpdate(true, true);
      toast('已删除标注');
    } catch (err) {
      toast((err && err.message) || '删除标注失败');
    }
  }

  function renderNovelWordMatches(res, query) {
    const metaEl = $('#novel-word-search-meta');
    const listEl = $('#novel-word-matches');
    if (!listEl) return;
    listEl.innerHTML = '';
    const matches = (res && Array.isArray(res.matches)) ? res.matches : [];
    const totalPages = Number(res && res.totalPagesMatched) || 0;
    const totalOcc = Number(res && res.totalOccurrences) || 0;
    if (metaEl) {
      if (!totalPages) {
        metaEl.textContent = `未在《${activeNovel ? activeNovel.title : ''}》中找到「${query}」`;
      } else {
        const extra = matches.length < totalPages ? `（展示前 ${matches.length} 页）` : '';
        metaEl.textContent = `全书共 ${totalPages} 页命中「${query}」，累计 ${totalOcc} 处${extra}`;
      }
    }
    if (!matches.length) {
      listEl.innerHTML = '<div class="muted" style="padding:12px 4px">试试英文原形、中文释义关键词，或点击上方词书快捷词。</div>';
      return;
    }
    matches.forEach((m) => {
      const card = document.createElement('div');
      card.className = 'novel-match-card';
      const head = document.createElement('div');
      head.className = 'nmc-head';
      const meta = document.createElement('div');
      meta.className = 'nmc-meta';
      const noteCnt = Number(m.wordNoteCount || m.noteCount || m.pageNoteCount) || 0;
      meta.innerHTML = `<span class="nmc-page">第 ${Number(m.pageIndex) + 1} 页</span>`
        + (m.chapterTitle ? `<span>${escapeHtml(m.chapterTitle)}</span>` : '')
        + (m.source === 'translation' ? '<span class="nmc-badge">译文</span>' : '')
        + `<span>${Number(m.occurrencesOnPage) || 1} 处</span>`
        + (noteCnt > 0 ? `<span class="nmc-badge"><img class="wp-ic" src="assets/icons/feat-notes.png" alt="" aria-hidden="true">${noteCnt} 条标注</span>` : '');

      const acts = document.createElement('div');
      acts.className = 'nmc-actions';
      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'btn small primary';
      jumpBtn.textContent = '直达该页 ↗';
      jumpBtn.addEventListener('click', async () => {
        closeNovelNotesModal();
        await jumpNovelPage(Number(m.pageIndex) + 1);
      });
      const noteBtn = document.createElement('button');
      noteBtn.type = 'button';
      noteBtn.className = 'btn small soft';
      noteBtn.innerHTML = '<img class="wp-ic" src="assets/icons/feat-notes.png" alt="" aria-hidden="true"><span>标注笔记</span>';
      noteBtn.addEventListener('click', () => {
        openNoteComposer({
          pageIndex: Number(m.pageIndex),
          word: query,
          quote: m.snippet || '',
          note: '',
          color: 'amber',
        });
      });
      acts.append(noteBtn, jumpBtn);
      head.append(meta, acts);

      const snip = document.createElement('div');
      snip.className = 'nmc-snippet';
      snip.innerHTML = highlightSnippetHtml(m.snippet || '', m.matchedText || '', query);

      card.append(head, snip);
      listEl.appendChild(card);
    });
  }

  async function searchNovelWordPages(rawQuery, { silentEmpty = false } = {}) {
    if (!activeNovel) return;
    const query = String(rawQuery || '').trim();
    const metaEl = $('#novel-word-search-meta');
    const listEl = $('#novel-word-matches');
    if (!query) {
      if (!silentEmpty && metaEl) metaEl.textContent = '请输入要查找的英文或中文词汇';
      if (listEl) listEl.innerHTML = '';
      return;
    }
    lastNovelWordSearchQuery = query;
    const novelId = activeNovel.id;
    if (metaEl) metaEl.textContent = `正在全书检索「${query}」…`;
    try {
      const res = await apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/find-word?q=${encodeURIComponent(query)}&limit=80`);
      if (!activeNovel || activeNovel.id !== novelId || lastNovelWordSearchQuery !== query) return;
      lastNovelWordSearchResult = res;
      renderNovelWordMatches(res, query);
    } catch (err) {
      if (metaEl) metaEl.textContent = `检索失败：${(err && err.message) || '请稍后重试'}`;
    }
  }

  function renderNovelNotesList() {
    const listEl = $('#novel-notes-list');
    if (!listEl) return;
    listEl.innerHTML = '';
    const filterQ = String($('#inp-notes-filter')?.value || '').trim().toLowerCase();
    const notes = activeNovelNotes.filter((n) => {
      if (!n) return false;
      if (!filterQ) return true;
      return [n.word, n.note, n.quote, n.chapterTitle]
        .filter(Boolean).join(' ').toLowerCase().includes(filterQ);
    });
    if (!notes.length) {
      listEl.innerHTML = `<div class="muted" style="padding:14px 4px">${activeNovelNotes.length ? '没有匹配筛选条件的笔记。' : '还没有阅读标注。点击「+ 标注本页」或在正文点词查词后即可添加！'}</div>`;
      return;
    }
    notes.forEach((n) => {
      const card = document.createElement('div');
      const color = ['amber', 'blue', 'green', 'pink'].includes(n.color) ? n.color : 'amber';
      card.className = 'novel-note-card';
      card.dataset.noteColor = color;
      const head = document.createElement('div');
      head.className = 'nmc-head';
      const meta = document.createElement('div');
      meta.className = 'nmc-meta';
      const dot = document.createElement('span');
      dot.className = 'nnc-dot c-' + color;
      meta.appendChild(dot);
      if (n.word) {
        const pill = document.createElement('span');
        pill.className = 'npn-word-pill';
        pill.textContent = n.word;
        meta.appendChild(pill);
      }
      const tag = document.createElement('span');
      tag.textContent = NOTE_COLOR_LABELS[color] || '重点';
      meta.appendChild(tag);
      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'npn-mini-btn';
      jumpBtn.textContent = `第 ${Number(n.pageIndex) + 1} 页 ↗`;
      jumpBtn.addEventListener('click', async () => {
        closeNovelNotesModal();
        await jumpNovelPage(Number(n.pageIndex) + 1);
      });
      meta.appendChild(jumpBtn);

      const acts = document.createElement('div');
      acts.className = 'nmc-actions';
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn small ghost';
      editBtn.textContent = '编辑';
      editBtn.addEventListener('click', () => {
        openNoteComposer({
          editingId: n.id,
          pageIndex: n.pageIndex,
          word: n.word || '',
          quote: n.quote || '',
          note: n.note || '',
          color,
        });
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn small ghost';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', () => deleteNovelNoteById(n.id));
      acts.append(editBtn, delBtn);
      head.append(meta, acts);
      card.appendChild(head);

      if (n.quote) {
        const quoteEl = document.createElement('div');
        quoteEl.className = 'nnc-quote';
        quoteEl.textContent = `“${n.quote}”`;
        card.appendChild(quoteEl);
      }
      if (n.note) {
        const bodyEl = document.createElement('div');
        bodyEl.className = 'nnc-note-body';
        bodyEl.textContent = n.note;
        card.appendChild(bodyEl);
      }
      listEl.appendChild(card);
    });
  }

  function exportNovelNotesMarkdown() {
    if (!activeNovel) return;
    if (!activeNovelNotes.length) {
      toast('当前小说还没有可导出的笔记');
      return;
    }
    const lines = [`# 《${activeNovel.title}》阅读标注与查词笔记`, ''];
    for (const n of activeNovelNotes) {
      const colorName = NOTE_COLOR_LABELS[n.color] || '重点';
      const header = `## 第 ${Number(n.pageIndex) + 1} 页${n.chapterTitle ? ` · ${n.chapterTitle}` : ''}${n.word ? ` · ${n.word}` : ''} [${colorName}]`;
      lines.push(header);
      if (n.quote) lines.push(`> ${String(n.quote).replace(/\n+/g, ' ')}`);
      if (n.note) lines.push('', n.note);
      lines.push('');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeTitle = String(activeNovel.title || 'novel').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 48);
    a.download = `wordpaper-${safeTitle}-notes.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast(`已导出 ${activeNovelNotes.length} 条 Markdown 笔记 ✓`);
  }

  function closeNovelNotesModal() {
    const modal = $('#novel-notes-modal');
    if (modal) modal.hidden = true;
    closeNoteComposer();
  }

  async function openNovelNotesModal({ tab = 'find', query = '', compose = null } = {}) {
    if (!activeNovel) {
      toast('请先选择一本小说');
      return;
    }
    const modal = $('#novel-notes-modal');
    if (!modal) return;
    const novelId = activeNovel.id;
    updateNovelNotesModalHeader();
    renderNovelQuickWords();
    switchNovelNotesTab(tab);
    if (compose) {
      openNoteComposer(compose);
    } else {
      closeNoteComposer();
    }
    modal.hidden = false;
    // Refresh latest notes from server in background
    apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/notes`).then((res) => {
      if (!activeNovel || activeNovel.id !== novelId || !res || !Array.isArray(res.notes)) return;
      syncActiveNovelNotesFromResponse(res);
      updateNovelNotesModalHeader();
      renderNovelPageNotes();
      if (novelNotesActiveTab === 'notes') renderNovelNotesList();
    }).catch(() => {});

    const searchInp = $('#inp-novel-word-search');
    if (query) {
      if (searchInp) searchInp.value = String(query);
      searchNovelWordPages(query);
    } else if (!compose && novelNotesActiveTab === 'find') {
      if (searchInp) setTimeout(() => searchInp.focus(), 20);
      if (lastNovelWordSearchQuery && lastNovelWordSearchResult) {
        renderNovelWordMatches(lastNovelWordSearchResult, lastNovelWordSearchQuery);
      }
    }
  }

  async function turnNovelPage(delta) {
    if (!activeNovel) return;
    const novelId = activeNovel.id;
    const baseIdx = novelPendingTargetIdx != null ? novelPendingTargetIdx : (activeNovel.pageIndex || 0);
    const nextIdx = Math.max(0, Math.min((activeNovel.totalPages || 1) - 1, baseIdx + delta));
    if (nextIdx === baseIdx) return;
    novelPendingTargetIdx = nextIdx;
    const reqToken = ++novelPageReqSeq;
    try {
      const data = await apiJson(`/api/media/novels/${encodeURIComponent(novelId)}`, {
        method: 'PATCH',
        body: { pageIndex: nextIdx },
      });
      if (reqToken !== novelPageReqSeq || !activeNovel || activeNovel.id !== novelId) return;
      novelPendingTargetIdx = null;
      activeNovel = data.novel;
      activeNovelPage = data.page;
      syncActiveNovelNotesFromResponse(data);
      renderNovelShelf();
      renderNovelDeck();
      notifyWallpaperUpdate(false, true);
      pushNovelToPatrick(false);
      // 智能后台预翻：双语或目标语阅读时，自动提前翻译接下来的 2 页，翻页零等待
      if (activeNovel && activeNovel.displayMode !== 'original' && !novelPretranslateRunning) {
        prefetchNextNovelPages(activeNovel.id, activeNovel.pageIndex + 1, activeNovel.targetLang || 'en');
      }
    } catch (err) {
      if (reqToken === novelPageReqSeq) novelPendingTargetIdx = null;
      toast((err && err.message) || '翻页失败，请重试');
    }
  }

  async function prefetchNextNovelPages(novelId, startPage, targetLang) {
    try {
      await apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/translate`, {
        method: 'POST',
        body: { targetLang, pageIndex: startPage, count: 2 },
      });
    } catch {}
  }

  async function runOneClickNovelPretranslate() {
    if (!activeNovel) return;
    const btn = $('#btn-novel-translate-batch');
    const prog = $('#novel-translate-progress');
    if (novelPretranslateRunning) {
      novelPretranslateStop = true;
      setButtonLabel(btn, '正在暂停…');
      return;
    }
    novelPretranslateRunning = true;
    novelPretranslateStop = false;
    const novelId = activeNovel.id;
    const targetLang = $('#sel-novel-lang').value || 'en';
    const total = Math.max(1, activeNovel.totalPages || 1);
    const startFrom = activeNovel.pageIndex || 0;
    const maxPagesToPre = Math.min(total - startFrom, 30);
    setButtonLabel(btn, '暂停预翻译');
    let modelLabel = aiModelCache.label || 'AI 模型';
    let done = 0;
    let curBatchLabel = `第 ${startFrom + 1}–${Math.min(startFrom + 3, startFrom + maxPagesToPre)} 页`;
    const tracker = createTranslateTracker(prog, {
      kind: 'novel-batch',
      initialText: `正在调用 AI（${modelLabel}）预翻译 ${curBatchLabel}（0/${maxPagesToPre}）…`,
      onRetry: () => runOneClickNovelPretranslate(),
    });
    getActiveAiModelLabel().then((lbl) => {
      if (lbl && lbl !== modelLabel) {
        modelLabel = lbl;
        tracker.update(`正在调用 AI（${modelLabel}）预翻译 ${curBatchLabel}（${done}/${maxPagesToPre}）…`, { syncDesktop: true });
      }
    });

    try {
      for (let offset = 0; offset < maxPagesToPre; offset += 3) {
        if (novelPretranslateStop || !activeNovel || activeNovel.id !== novelId) break;
        const batch = Math.min(3, maxPagesToPre - offset);
        const batchStart = startFrom + offset + 1;
        const batchEnd = batchStart + batch - 1;
        curBatchLabel = batch > 1 ? `第 ${batchStart}–${batchEnd} 页` : `第 ${batchStart} 页`;
        tracker.update(`正在调用 AI（${modelLabel}）预翻译 ${curBatchLabel}（${done}/${maxPagesToPre}）…`, { syncDesktop: true });
        const data = await apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/translate`, {
          method: 'POST',
          body: { targetLang, pageIndex: startFrom + offset, count: batch },
        });
        if (data && data.model) {
          updateCachedAiModelLabel(data.model);
          modelLabel = data.model;
        }
        done += batch;
        activeNovel = data.novel;
        activeNovelPage = data.page;
        activeNovelVocab = data.vocabMatch;
        syncActiveNovelNotesFromResponse(data);
        if (offset === 0 && activeNovel.displayMode === 'original') {
          const patched = await apiJson(`/api/media/novels/${encodeURIComponent(novelId)}`, {
            method: 'PATCH',
            body: { displayMode: 'bilingual', targetLang },
          });
          activeNovel = patched.novel;
          activeNovelPage = patched.page;
        }
        tracker.update(`AI（${modelLabel}）预翻译进度：${done}/${maxPagesToPre} 页（已缓存）…`);
        renderNovelShelf();
        renderNovelDeck();
        if (offset === 0) notifyWallpaperUpdate(true, true);
      }
      const doneMsg = novelPretranslateStop
        ? `已暂停预翻译（已缓存 ${done} 页）`
        : `✓ 已由 ${modelLabel} 完成 ${done} 页 AI 预翻译并缓存`;
      tracker.succeed(doneMsg, 3500);
      toast(doneMsg);
    } catch (err) {
      const msg = (err && err.message) || '预翻译中断';
      tracker.fail(`预翻译失败（已完成 ${done}/${maxPagesToPre} 页）：${msg}`);
      toast(msg);
    } finally {
      novelPretranslateRunning = false;
      novelPretranslateStop = false;
      setButtonLabel(btn, '一键 AI 预翻译');
    }
  }

  function pushNovelToPatrick(speak) {
    if (!activeNovel || !activeNovelPage) return;
    const lang = activeNovel.targetLang || 'en';
    const trans = (activeNovelPage.translations && activeNovelPage.translations[lang]) || [];
    const order = getPodcastPrefs().bilingualOrder;
    const para0 = activeNovelPage.paragraphs[0] || '';
    const tr0 = trans[0] || '';
    let primary = para0;
    let secondary = '';
    if (activeNovel.displayMode === 'target') {
      primary = tr0 || para0;
    } else if (activeNovel.displayMode === 'bilingual') {
      if (order === 'target-top' && tr0) { primary = tr0; secondary = para0; }
      else { primary = para0; secondary = tr0; }
    }
    const hitSet = buildHitSet(activeNovelVocab);
    const hits = [];
    const tokens = (primary + ' ' + secondary).match(/[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]*/g) || [];
    for (const tok of tokens) {
      const h = hitSet[tok.toLowerCase()];
      if (h && !hits.includes(h.word)) hits.push(h.word);
      if (hits.length >= 4) break;
    }
    pushPatrickSubtitle({
      mode: 'novel',
      header: `${activeNovel.title} · P.${(activeNovel.pageIndex || 0) + 1}`,
      primary,
      secondary,
      highlights: hits,
      speak: Boolean(speak),
      ms: 11000,
    });
  }

  async function translateNovelPages(count) {
    if (!activeNovel) return;
    const novelId = activeNovel.id;
    const pageIdx = activeNovel.pageIndex || 0;
    const pageNum = pageIdx + 1;
    const targetLang = $('#sel-novel-lang')?.value || activeNovel.targetLang || 'en';
    const btn = count > 1 ? $('#btn-novel-translate-batch') : $('#btn-novel-translate');
    const oldTxt = getButtonLabel(btn);
    if (btn) { btn.disabled = true; setButtonLabel(btn, '翻译中…'); }
    let modelLabel = aiModelCache.label || 'AI 模型';
    const tracker = createTranslateTracker($('#novel-translate-progress'), {
      kind: 'novel',
      initialText: `正在调用 AI（${modelLabel}）翻译第 ${pageNum} 页…`,
      onRetry: () => translateNovelPages(count),
    });
    getActiveAiModelLabel().then((lbl) => {
      if (lbl && lbl !== modelLabel) {
        modelLabel = lbl;
        tracker.update(`正在调用 AI（${modelLabel}）翻译第 ${pageNum} 页…`, { syncDesktop: true });
      }
    });
    try {
      const data = await apiJson(`/api/media/novels/${encodeURIComponent(novelId)}/translate`, {
        method: 'POST',
        body: { targetLang, pageIndex: pageIdx, count },
      });
      if (data && data.model) {
        updateCachedAiModelLabel(data.model);
        modelLabel = data.model;
      }
      if (!activeNovel || activeNovel.id !== novelId) {
        tracker.cancel(true);
        return;
      }
      activeNovel = data.novel;
      activeNovelPage = data.page;
      activeNovelVocab = data.vocabMatch;
      syncActiveNovelNotesFromResponse(data);
      if (activeNovel.displayMode === 'original') {
        const patched = await apiJson(`/api/media/novels/${encodeURIComponent(novelId)}`, {
          method: 'PATCH',
          body: { displayMode: 'bilingual', targetLang },
        });
        activeNovel = patched.novel;
        activeNovelPage = patched.page;
      }
      renderNovelShelf();
      renderNovelDeck();
      tracker.succeed(`✓ 已由 ${modelLabel} 完成第 ${pageNum} 页翻译`, 3500);
      notifyWallpaperUpdate(true, true);
      pushNovelToPatrick(false);
      toast(`✓ 已由 ${modelLabel} 完成第 ${pageNum} 页翻译`);
    } catch (err) {
      const msg = (err && err.message) || '翻译失败';
      tracker.fail(`第 ${pageNum} 页翻译失败：${msg}`);
      toast(msg);
    } finally {
      if (btn) { btn.disabled = false; setButtonLabel(btn, oldTxt); }
    }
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
          setChannel('podcast');
          await loadPodcasts();
          await selectPodcast(res.podcast.id);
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
        if (isBooks) openAppleBooksPicker();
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

  async function openAppleBooksPicker() {
    const modal = $('#media-picker-modal');
    $('#media-picker-title').textContent = '从 macOS Apple 图书导入';
    $('#media-picker-hint').textContent = '已自动扫描本机 Apple Books 书库中的 EPUB / TXT 电子书（PDF 暂略）。';
    const list = $('#media-picker-list');
    list.innerHTML = '<div class="muted">正在扫描本机 Apple 图书…</div>';
    modal.hidden = false;
    try {
      const data = await apiJson('/api/media/novels/apple-books');
      const books = data.books || [];
      list.innerHTML = '';
      if (!books.length) {
        if (data.permissionRequired) {
          renderPermissionGuide('books', list, modal);
        } else {
          list.innerHTML = '<div class="muted">未在 Apple Books 中找到 EPUB / TXT 图书，你也可以直接点「TXT / EPUB」导入本地文件。</div>';
        }
        return;
      }
      books.forEach(b => {
        const row = document.createElement('div');
        row.className = 'media-picker-row';
        row.innerHTML = `
          <div class="media-picker-info">
            <strong>${escapeHtml(b.title)}</strong>
            <span>${escapeHtml(b.author || '未知作者')} · ${b.format.toUpperCase()}</span>
          </div>
        `;
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'btn small primary'; btn.textContent = '导入';
        btn.addEventListener('click', async () => {
          btn.disabled = true; btn.textContent = '导入中…';
          try {
            const res = await apiJson('/api/media/novels/import', {
              method: 'POST',
              body: {
                source: 'apple-books',
                filePath: b.path,
                vocabLibrary: currentVocabLibrary(),
                targetLang: $('#sel-novel-lang')?.value || 'en',
              },
            });
            modal.hidden = true;
            await loadNovels();
            await selectNovel(res.novel.id, true);
            openVocabModal(res.novel.title, res.vocabMatch);
          } catch (err) {
            toast(err.message || '导入失败');
            btn.disabled = false; btn.textContent = '导入';
          }
        });
        row.appendChild(btn);
        list.appendChild(row);
      });
    } catch (err) {
      list.innerHTML = `<div class="muted">${escapeHtml(err.message || '扫描失败')}</div>`;
    }
  }

  /* ---------------- PODCASTS ---------------- */
  async function loadPodcasts() {
    try {
      const data = await apiJson('/api/media/podcasts');
      podcastList = data.podcasts || [];
      renderPodcastList();
      if (!activePodcast && podcastList.length) {
        await selectPodcast(podcastList[0].id);
      }
    } catch (err) {
      toast(err.message || '无法加载播客列表');
    }
  }

  function renderPodcastList() {
    const box = $('#podcast-list');
    if (!box) return;
    box.innerHTML = '';
    if (!podcastList.length) {
      box.innerHTML = '<div class="muted">还没有播客，点击上方「Apple 播客」扫描本机缓存或导入本地音频/字幕～</div>';
      const deck = $('#podcast-player-deck');
      if (deck) deck.hidden = true;
      return;
    }
    podcastList.forEach(item => {
      const row = document.createElement('div');
      row.className = 'media-item' + (activePodcast && activePodcast.id === item.id ? ' on' : '');
      const body = document.createElement('div');
      body.className = 'media-item-body';
      body.innerHTML = `
        <span class="media-item-title">${escapeHtml(item.title)}</span>
        <span class="media-item-meta">${escapeHtml(item.showTitle)} · ${item.cueCount} 句字幕 · 命中 ${item.vocabSummary?.uniqueCount || 0} 词</span>
      `;
      row.addEventListener('click', () => selectPodcast(item.id));
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'rem-del'; del.textContent = '×'; del.title = '移除';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        await apiJson(`/api/media/podcasts/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        if (activePodcast && activePodcast.id === item.id) {
          activePodcast = null; activePodcastCues = []; activePodcastVocab = null;
          resetPodcastPlaybackState();
          updatePodcastSyncBadge();
          const audio = $('#podcast-audio'); if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load(); }
          if (podcastLiveActive) stopPodcastLiveDesktop();
        }
        await loadPodcasts();
        toast(`已移除《${item.title}》`);
      });
      row.append(body, del);
      box.appendChild(row);
    });
  }

  async function selectPodcast(id) {
    try {
      const data = await apiJson(`/api/media/podcasts/${encodeURIComponent(id)}`);
      activePodcast = data.podcast;
      activePodcastCues = data.cues || [];
      activePodcastVocab = data.vocabMatch;
      activeCueIndex = activePodcastCues.length ? 0 : -1;
      lastPatrickCueKey = '';
      resetPodcastPlaybackState();
      syncPodcastPrefsUI();
      updatePodcastSyncBadge();
      renderPodcastList();
      renderPodcastDeck();
      const audio = $('#podcast-audio');
      if (audio) {
        if (activePodcast.hasAudio) {
          const nextSrc = `/api/media/podcasts/${encodeURIComponent(activePodcast.id)}/audio`;
          if (audio.getAttribute('src') !== nextSrc) {
            audio.setAttribute('src', nextSrc);
            audio.load();
          }
          audio.hidden = false;
        } else {
          audio.pause();
          audio.removeAttribute('src');
          audio.hidden = true;
        }
      }
      notifyWallpaperUpdate(false);
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
      stopAppleTtmlWatcher();
      lastPodcastSyncMeta = null;
      // Upgrade cached pre-v2.7.5 vocabMatch missing isBasic or stale library silently
      if (activePodcastCues.length && (activePodcast.vocabLibrary !== currentVocabLibrary() || needsBasicWordAnnotation(activePodcastVocab))) {
        rematchActivePodcastVocab(currentVocabLibrary(), { silent: true });
      }
      // No subtitles yet: read Apple Podcasts' own transcript automatically, and keep watching
      // for it (it appears as soon as the episode is opened in Apple Podcasts).
      if (activePodcastCues.length) maybeAutoPretranslate();
      if (!activePodcastCues.length) {
        syncActivePodcastAppleTtml({ silent: true }).then((ok) => {
          if (ok || !activePodcast || activePodcast.id !== id) return;
          renderPodcastDeck();
          const meta = lastPodcastSyncMeta;
          if (meta && meta.id === id && !meta.permissionRequired && meta.appleEpisodeUrl) startAppleTtmlWatcher(id);
        });
      }
    } catch (err) {
      toast(err.message || '打开播客失败');
    }
  }

  function renderPodcastDeck() {
    const deck = $('#podcast-player-deck');
    if (!deck) return;
    if (!activePodcast) { deck.hidden = true; updatePodcastAdBar(); return; }
    deck.hidden = false;
    syncPodcastPrefsUI();
    updatePodcastAdBar();
    $('#podcast-active-title').textContent = activePodcast.title;
    const prefs = getPodcastPrefs();
    const filteredVocab = getFilteredPodcastVocab(prefs);
    lastPodcastVocabFilterSig = computePodcastVocabFilterSig(prefs, filteredVocab);
    updatePodcastVocabHitsButton(filteredVocab);
    $('#sel-podcast-mode').value = activePodcast.displayMode || 'bilingual';
    $('#sel-podcast-lang').value = activePodcast.targetLang || 'zh';

    const list = $('#podcast-cue-list');
    bindPodcastCueListDelegation(list);
    const prevPodId = list.dataset.renderedPodId || '';
    const prevScrollTop = prevPodId === activePodcast.id ? list.scrollTop : 0;
    list.dataset.renderedPodId = activePodcast.id;
    activeCueEl = null;
    podcastCueEls = [];
    list.innerHTML = '';
    if (!activePodcastCues.length) {
      const meta = (lastPodcastSyncMeta && lastPodcastSyncMeta.id === activePodcast.id) ? lastPodcastSyncMeta : null;
      const appleUrl = (meta && meta.appleEpisodeUrl) || activePodcast.appleEpisodeUrl || '';
      const permReq = Boolean(meta && meta.permissionRequired);
      const canWhisperFallback = Boolean(meta && meta.whisperAvailable && !permReq && !appleUrl);
      // One short line + at most one button. Fetching and syncing happen automatically.
      const msg = permReq
        ? '需要「完全磁盘访问权限」才能读取 Apple 播客字幕。'
        : (appleUrl ? '在 Apple 播客里打开这一集，字幕会自动同步过来。' : '这一集没有官方字幕，可以用「导入字幕」添加。');
      const permTipHtml = permReq
        ? '<span style="font-size:12px;line-height:1.55;opacity:0.88">若系统设置中开关已打开仍提示无权限，请将 WordPaper 开关关闭后重新打开一次，再按 ⌘Q 重启 WordPaper。</span>'
        : '';
      const btnHtml = permReq
        ? '<button id="btn-podcast-fix-perm" class="btn small primary" type="button">打开系统设置</button>'
        : (appleUrl ? '<button id="btn-podcast-open-apple-sub" class="btn small primary" type="button">在 Apple 播客中打开</button>' : '');
      list.innerHTML = `<div class="muted" style="display:flex;flex-direction:column;gap:8px;align-items:flex-start">
        <span>${msg}</span>
        ${permTipHtml}
        ${btnHtml}
        ${canWhisperFallback ? `<button id="btn-podcast-whisper-fallback" type="button" style="border:none;background:none;color:var(--ink-soft);font-size:11.5px;cursor:pointer;padding:0;text-decoration:underline">用本机 Whisper 识别前 3 分钟</button>` : ''}
      </div>`;
      $('#btn-podcast-open-apple-sub', list)?.addEventListener('click', async () => {
        primePodcastAudioUnlock();
        try {
          await apiJson('/api/media/open-apple-podcast', { method: 'POST', body: { url: appleUrl } });
          startAppleTtmlWatcher(activePodcast.id);
          startHandoff(activePodcast.trackId);
          toast('已在 Apple 播客打开：字幕就绪后会自动关闭原播客并在 WordPaper 接管续播 ✓');
        } catch (err) { toast(err.message || '打开 Apple 播客失败'); }
      });
      $('#btn-podcast-fix-perm', list)?.addEventListener('click', async () => {
        try {
          await apiJson('/api/media/podcasts/open-fda-settings', { method: 'POST', body: {} });
          toast('已打开「完全磁盘访问权限」：若开关已开仍无权限，请关开一次开关后按 ⌘Q 重启 WordPaper');
        } catch {
          try {
            await apiJson('/api/media/open-privacy', { method: 'POST', body: {} });
            toast('已打开「完全磁盘访问权限」：若开关已开仍无权限，请关开一次开关后按 ⌘Q 重启 WordPaper');
          } catch (err) { toast(err.message || '打开设置失败'); }
        }
      });
      $('#btn-podcast-whisper-fallback', list)?.addEventListener('click', () => runOptionalWhisperFallback());
      return;
    }
    const hitSet = buildHitSet(filteredVocab);
    const frag = document.createDocumentFragment();
    const delegatedOpts = { delegated: true };
    activePodcastCues.forEach((cue, idx) => {
      const el = document.createElement('div');
      el.className = 'podcast-cue' + (idx === activeCueIndex ? ' active' : '');
      el.dataset.cueIndex = String(idx);
      el.style.contentVisibility = 'auto';
      el.style.containIntrinsicSize = '0 56px';
      const ts = document.createElement('div');
      ts.className = 'podcast-cue-ts';
      ts.textContent = fmtTime(cue.startSec);
      const lines = resolveCueDisplay(cue, activePodcast, prefs.bilingualOrder);
      const hasKara = Boolean(cue.words && cue.words.length);
      const main = (lines.origSlot === 'primary' && hasKara)
        ? renderKaraokeParagraph(cue.words, hitSet, cue.text)
        : renderInteractiveParagraph(lines.primary, hitSet, lines.origSlot === 'primary' ? cue.text : lines.primary, null, delegatedOpts);
      el.append(ts, main);
      if (lines.secondary) {
        let sub;
        if (lines.origSlot === 'secondary' && hasKara) {
          sub = renderKaraokeParagraph(cue.words, hitSet, cue.text);
          sub.classList.add('podcast-cue-sub');
        } else {
          sub = renderInteractiveParagraph(lines.secondary, hitSet, lines.origSlot === 'secondary' ? cue.text : lines.secondary, null, delegatedOpts);
          sub.className = 'podcast-cue-sub';
        }
        el.appendChild(sub);
      }
      if (idx === activeCueIndex) activeCueEl = el;
      podcastCueEls.push(el);
      frag.appendChild(el);
    });
    list.appendChild(frag);
    if (prevScrollTop > 0) list.scrollTop = prevScrollTop;
    karaLastKey = '';
    applyKaraoke();
  }

  /* ---------- Karaoke: highlight the word being spoken, using Apple's per-word timings ---------- */
  let karaTimer = null;
  let karaLastKey = '';
  let activeCueEl = null;
  let podcastCueEls = [];

  function bindPodcastCueListDelegation(list) {
    if (!list || list.dataset.delegatedBound === '1') return;
    list.dataset.delegatedBound = '1';
    list.addEventListener('click', (e) => {
      const target = e.target;
      const wordEl = target && target.closest ? target.closest('.media-word[data-lookup-word]') : null;
      if (wordEl && list.contains(wordEl)) {
        e.stopPropagation();
        const cueEl = wordEl.closest('.podcast-cue[data-cue-index]');
        const cueIdx = cueEl ? Number(cueEl.dataset.cueIndex) : -1;
        const cue = cueIdx >= 0 ? activePodcastCues[cueIdx] : null;
        const ctx = (wordEl.parentElement && wordEl.parentElement.textContent) || (cue && cue.text) || '';
        lookupWord(wordEl.dataset.lookupWord, ctx);
        return;
      }
      const cueEl = target && target.closest ? target.closest('.podcast-cue[data-cue-index]') : null;
      if (!cueEl || !list.contains(cueEl)) return;
      const idx = Number(cueEl.dataset.cueIndex);
      const cue = activePodcastCues[idx];
      if (!cue) return;
      activeCueIndex = idx;
      highlightActiveCue(true);
      const audio = $('#podcast-audio');
      if (audio && activePodcast && activePodcast.hasAudio) {
        audio.currentTime = Math.max(0, cue.startSec - podcastSyncOffset);
        audio.play().catch(() => {});
      }
      syncCurrentCueToPatrick(true);
    });
  }

  function renderKaraokeParagraph(words, hitSet) {
    const wrap = document.createElement('div');
    wrap.className = 'kara-line';
    words.forEach((w, i) => {
      const tok = String(w[2] || '');
      const clean = tok.replace(/^[^A-Za-zÀ-ÿ']+|[^A-Za-zÀ-ÿ']+$/g, '');
      const hit = clean ? hitSet[clean.toLowerCase()] : null;
      const span = document.createElement('span');
      span.className = 'media-word' + (hit ? ' hit' : '');
      span.dataset.wi = String(i);
      span.textContent = tok;
      if (hit && hit.meaning) span.title = `${hit.word} ${hit.phonetic || ''} · ${hit.meaning}`;
      if (clean) span.dataset.lookupWord = hit ? hit.word : clean;
      if (i) wrap.appendChild(document.createTextNode(' '));
      wrap.appendChild(span);
    });
    return wrap;
  }

  function findWordIndex(words, t) {
    if (!words.length || t < words[0][0] - 0.05) return -1;
    let lo = 0, hi = words.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (words[mid][0] <= t + 0.03) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  // Event-driven: wakes exactly at the next word boundary instead of polling every frame.
  function applyKaraoke() {
    clearTimeout(karaTimer);
    karaTimer = null;
    const audio = $('#podcast-audio');
    const list = $('#podcast-cue-list');
    if (!audio || !activePodcast || !list) return;
    const cue = activePodcastCues[activeCueIndex];
    const cueEl = (podcastCueEls[activeCueIndex] && podcastCueEls[activeCueIndex].isConnected)
      ? podcastCueEls[activeCueIndex]
      : list.querySelector(`.podcast-cue[data-cue-index="${activeCueIndex}"]`);
    const line = cueEl ? cueEl.querySelector('.kara-line') : null;
    if (!cue || !cue.words || !line) return;
    const t = (Number(audio.currentTime) || 0) + (Number(podcastSyncOffset) || 0);
    const wi = podcastAdBreak ? -1 : findWordIndex(cue.words, t);
    const key = `${activeCueIndex}:${wi}`;
    if (key !== karaLastKey) {
      karaLastKey = key;
      line.querySelectorAll('[data-wi]').forEach((s) => {
        const i = Number(s.dataset.wi);
        s.classList.toggle('kara-done', i < wi);
        s.classList.toggle('kara-now', i === wi);
      });
    }
    if (audio.paused || audio.ended) return;
    const next = cue.words[wi + 1];
    const rate = Number(audio.playbackRate) || 1;
    const delay = next ? ((next[0] - t) / rate) * 1000 : 250;
    karaTimer = setTimeout(applyKaraoke, Math.max(16, Math.min(400, delay)));
  }

  function highlightActiveCue(scrollIntoView) {
    const list = $('#podcast-cue-list');
    if (!list) return;
    if (activeCueEl && activeCueEl.isConnected) {
      activeCueEl.classList.remove('active');
    } else {
      const prev = list.querySelector('.podcast-cue.active');
      if (prev) prev.classList.remove('active');
    }
    const cur = (podcastCueEls[activeCueIndex] && podcastCueEls[activeCueIndex].isConnected)
      ? podcastCueEls[activeCueIndex]
      : list.querySelector(`.podcast-cue[data-cue-index="${activeCueIndex}"]`);
    activeCueEl = cur || null;
    if (cur) {
      cur.classList.add('active');
      if (scrollIntoView) cur.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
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

  function updateLiveDesktopButtonUI() {
    const btn = $('#btn-podcast-wallpaper');
    if (!btn) return;
    if (podcastLiveActive) {
      setButtonLabel(btn, '退出实时桌面态');
      btn.classList.remove('primary');
      btn.classList.add('soft');
    } else {
      setButtonLabel(btn, '开启实时桌面壁纸');
      btn.classList.remove('soft');
      btn.classList.add('primary');
    }
  }

  function isCompanionOnline() {
    return companionReady && !(window.Store && window.Store.isGuest && window.Store.isGuest());
  }

  async function seedPodcastActionSeq() {
    if (!isCompanionOnline()) return;
    try {
      const r = await fetch('desktop-live-podcast-action.json', { cache: 'no-store' });
      if (!r.ok) return;
      const d = await r.json();
      const seq = Number(d && d.seq) || 0;
      if (seq > 0 && lastPodcastActionSeq === 0) lastPodcastActionSeq = seq;
    } catch {}
  }

  function handlePodcastActionEvent(d) {
    const seq = Number(d && d.seq) || 0;
    if (!seq) return;
    if (d._fromSse ? seq === lastPodcastActionSeq : seq <= lastPodcastActionSeq) return;
    if (lastPodcastActionSeq === 0 && !d._fromSse && !d.action) {
      lastPodcastActionSeq = seq;
      return;
    }
    lastPodcastActionSeq = seq;
    const audio = $('#podcast-audio');
    if (d.action === 'toggle-play' && audio) {
      if (typeof d.playing === 'boolean') {
        if (d.playing) { if (audio.paused) audio.play().catch(() => {}); }
        else { if (!audio.paused) audio.pause(); }
      } else {
        if (audio.paused) audio.play().catch(() => {});
        else audio.pause();
      }
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
    } else if (d.action === 'skip-ad') {
      skipCurrentAdBreak({ auto: false });
    } else if (d.action === 'exit') {
      podcastLiveActive = false;
      updateLiveDesktopButtonUI();
      if (audio && !audio.paused) audio.pause();
    }
  }

  function startPodcastActionPoller() {
    if (podcastActionPollTimer) return;
    podcastActionPollTimer = setInterval(async () => {
      if (!podcastLiveActive) return;
      try {
        const r = await fetch('desktop-live-podcast-action.json', { cache: 'no-store' });
        if (!r.ok) return;
        handlePodcastActionEvent(await r.json());
      } catch {}
    }, 750);
  }

  function connectDesktopLiveEvents() {
    if (desktopSse || !isCompanionOnline()) return;
    if (activeChannel !== 'novel' && activeChannel !== 'podcast' && !podcastLiveActive) return;
    try {
      desktopSse = new EventSource('desktop-live-events');
      desktopSse.onerror = () => {
        if (desktopSse && desktopSse.readyState === 2) {
          try { desktopSse.close(); } catch {}
          desktopSse = null;
          clearTimeout(desktopSseTimer);
          if (isCompanionOnline()) desktopSseTimer = setTimeout(connectDesktopLiveEvents, 1500);
        }
      };
      desktopSse.addEventListener('novel-page', (ev) => {
        if (activeChannel !== 'novel' || !activeNovel) return;
        try {
          const d = JSON.parse(ev.data || '{}');
          const seq = Number(d && d.seq) || 0;
          if (seq > lastRemoteNovelSeq) {
            lastRemoteNovelSeq = seq;
            handleRemoteNovelEvent(d);
          }
        } catch {}
      });
      desktopSse.addEventListener('podcast-action', (ev) => {
        try {
          const d = JSON.parse(ev.data || '{}');
          d._fromSse = true;
          handlePodcastActionEvent(d);
        } catch {}
      });
    } catch {}
  }

  async function syncPodcastLiveDesktop(opts = {}) {
    if (!activePodcast) return;
    const desktopWallpaper = $('#chk-podcast-live-wallpaper') ? $('#chk-podcast-live-wallpaper').checked : true;
    const patrickMode = $('#chk-podcast-patrick') ? $('#chk-podcast-patrick').checked : true;
    const wantActive = opts.activeOverride !== undefined ? Boolean(opts.activeOverride) : podcastLiveActive;
    if (!wantActive || (!desktopWallpaper && !patrickMode)) {
      await stopPodcastLiveDesktop();
      return;
    }
    podcastLiveActive = true;
    connectDesktopLiveEvents();
    updateLiveDesktopButtonUI();
    startPodcastActionPoller();
    const audio = $('#podcast-audio');
    const style = (appBridge && appBridge.getWallpaperStyle && appBridge.getWallpaperStyle()) || {};
    const prefs = getPodcastPrefs();
    const filteredVocab = getFilteredPodcastVocab(prefs);
    const vocabFilterLabel = buildVocabFilterLabel(prefs);
    const body = {
      active: true,
      channel: 'podcast',
      desktopWallpaper,
      patrickMode,
      podcastId: activePodcast.id,
      title: activePodcast.title,
      showTitle: activePodcast.showTitle,
      playing: Boolean(audio && !audio.paused && !audio.ended),
      currentTime: audio ? (Number(audio.currentTime) || 0) : 0,
      timeOffset: Number(podcastSyncOffset) || 0,
      adBreak: Boolean(podcastAdBreak),
      adSkipping: Boolean(podcastAdSkipping),
      adSkipNotice: String(podcastAdSkipNotice || ''),
      translating: Boolean(activeTranslateState.active),
      translateStatus: activeTranslateState.active ? activeTranslateState.status : '',
      showVocabPanel: Boolean(prefs.showVocabPanel),
      vocabPanelPosition: prefs.vocabPanelPosition,
      vocabFilterLabel,
      durationSec: Math.max(Number(audio && audio.duration) || 0, Number(activePodcast.durationSec) || 0),
      playbackRate: audio ? (Number(audio.playbackRate) || 1) : 1,
      displayMode: activePodcast.displayMode || 'bilingual',
      bilingualOrder: prefs.bilingualOrder,
      targetLang: activePodcast.targetLang || 'zh',
      vocabLibraryLabel: style.vocabLibraryLabel || '词书',
      theme: style.theme || null,
      bgPattern: style.bgPattern || 'soft',
      bgImage: style.bgImage || '',
      fontScale: Number(style.fontScale) || 1,
      layoutOffsetX: Number(style.layoutOffsetX) || 0,
      layoutOffsetY: Number(style.layoutOffsetY) || 0,
      ackActionSeq: lastPodcastActionSeq,
    };
    if (opts.forceFull) {
      const { vocabDict, vocabOrder } = (prefs.showVocabPanel && filteredVocab.matches.length)
        ? buildLiveVocabPayload(filteredVocab)
        : { vocabDict: {}, vocabOrder: [] };
      body.cues = activePodcastCues;
      body.vocabDict = vocabDict;
      body.vocabOrder = vocabOrder;
    }
    lastLiveHeartbeatAt = Date.now();
    lastLiveThemeSig = JSON.stringify([body.theme && body.theme.name, body.bgPattern, (body.bgImage || '').length, body.fontScale, body.layoutOffsetX, body.layoutOffsetY]);
    try {
      const r = await fetch('desktop-live-podcast.php', {
        method: 'POST',
        headers: csrfHeaders(true),
        body: JSON.stringify(body),
      });
      if (r.ok) {
        const rj = await r.json().catch(() => null);
        if (rj && rj.pendingAction) handlePodcastActionEvent(rj.pendingAction);
      }
    } catch {}
  }

  async function stopPodcastLiveDesktop() {
    podcastLiveActive = false;
    updateLiveDesktopButtonUI();
    try {
      const r = await fetch('desktop-live-podcast.php', {
        method: 'POST',
        headers: csrfHeaders(true),
        body: JSON.stringify({ active: false }),
      });
      await r.text();
    } catch {}
  }

  /* Rolling just-in-time auto-translation: while playing or seeking anywhere in the episode,
   * silently translate the upcoming 25 cues ahead so desktop wallpaper & Patrick NEVER run dry! */
  async function ensureUpcomingPodcastTranslations({ forceRetry = false } = {}) {
    if (!activePodcast || !activePodcastCues.length) return;
    if (podcastPretranslateRunning || podcastAutoTransBusy) return;
    if (!forceRetry && Date.now() < podcastAutoTransBackoffUntil) return;
    const mode = activePodcast.displayMode || 'bilingual';
    if (mode === 'original') return;
    const targetLang = activePodcast.targetLang || $('#sel-podcast-lang')?.value || 'zh';
    const cur = Math.max(0, activeCueIndex);
    const lookEnd = Math.min(activePodcastCues.length, cur + 32);
    let firstMissing = -1;
    for (let i = cur; i < lookEnd; i++) {
      const c = activePodcastCues[i];
      if (!c.translations || !c.translations[targetLang]) { firstMissing = i; break; }
    }
    if (firstMissing < 0) return;
    podcastAutoTransBusy = true;
    const podId = activePodcast.id;
    const prog = $('#podcast-translate-progress');
    let modelLabel = aiModelCache.label || 'AI 模型';
    const tracker = (!podcastPretranslateRunning)
      ? createTranslateTracker(prog, {
          kind: 'podcast',
          initialText: `正在调用 AI（${modelLabel}）翻译第 ${firstMissing + 1} 句附近字幕…`,
          onRetry: () => {
            podcastAutoTransBackoffUntil = 0;
            ensureUpcomingPodcastTranslations({ forceRetry: true });
          },
        })
      : null;
    if (tracker) {
      getActiveAiModelLabel().then((lbl) => {
        if (lbl && lbl !== modelLabel) {
          modelLabel = lbl;
          tracker.update(`正在调用 AI（${modelLabel}）翻译第 ${firstMissing + 1} 句附近字幕…`, { syncDesktop: true });
        }
      });
    }
    try {
      const res = await apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/translate`, {
        method: 'POST',
        body: { targetLang, startIndex: firstMissing, batchSize: 25 },
      });
      if (res && res.model) {
        updateCachedAiModelLabel(res.model);
        modelLabel = res.model;
      }
      if (!activePodcast || activePodcast.id !== podId) {
        if (tracker) tracker.cancel(true);
        return;
      }
      podcastAutoTransBackoffUntil = 0;
      activePodcast = res.podcast;
      activePodcastCues = res.cues || [];
      activePodcastVocab = res.vocabMatch;
      renderPodcastList();
      renderPodcastDeck();
      const doneCount = activePodcastCues.length - (Number(res.remaining) || 0);
      if (tracker && !podcastPretranslateRunning) {
        tracker.succeed(`✓ 已由 ${modelLabel} 自动翻译至第 ${Math.min(activePodcastCues.length, firstMissing + 25)} 句（共 ${doneCount} / ${activePodcastCues.length} 句）`, 3200);
      }
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
    } catch (err) {
      podcastAutoTransBackoffUntil = Date.now() + 15000;
      const msg = (err && err.message) || '网络或模型响应异常';
      if (tracker && !podcastPretranslateRunning) {
        tracker.fail(`字幕翻译失败：${msg}`);
      }
    } finally {
      podcastAutoTransBusy = false;
    }
  }

  function syncLiveTheme() {
    if (!podcastLiveActive || !activePodcast) return;
    const style = (appBridge && appBridge.getWallpaperStyle && appBridge.getWallpaperStyle()) || {};
    const sig = JSON.stringify([style.theme && style.theme.name, style.bgPattern, (style.bgImage || '').length, style.fontScale, style.layoutOffsetX, style.layoutOffsetY]);
    if (sig === lastLiveThemeSig) return;
    syncPodcastLiveDesktop({ forceFull: false });
  }

  function stopAppleTtmlWatcher() {
    if (appleTtmlWatchTimer) {
      clearInterval(appleTtmlWatchTimer);
      appleTtmlWatchTimer = null;
    }
  }

  function startAppleTtmlWatcher(podId) {
    stopAppleTtmlWatcher();
    if (!podId) return;
    let ticks = 0;
    appleTtmlWatchTimer = setInterval(async () => {
      ticks += 1;
      if (ticks > 150 || !activePodcast || activePodcast.id !== podId || activePodcastCues.length > 0) {
        stopAppleTtmlWatcher();
        return;
      }
      const ok = await syncActivePodcastAppleTtml({ silent: true });
      if (ok) stopAppleTtmlWatcher();
    }, 1800);
  }

  async function syncActivePodcastAppleTtml({ silent = false } = {}) {
    if (!activePodcast) return false;
    const podId = activePodcast.id;
    const btn = $('#btn-podcast-sync-apple');
    const oldTxt = btn ? btn.textContent : '';
    if (!silent && btn) { btn.disabled = true; btn.textContent = '同步中…'; }
    try {
      const res = await apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/sync-apple-ttml`, { method: 'POST', body: {} });
      if (!activePodcast || activePodcast.id !== podId) return false;
      if (res.ok && Array.isArray(res.cues) && res.cues.length) {
        stopAppleTtmlWatcher();
        lastPodcastSyncMeta = null;
        activePodcast = res.podcast;
        activePodcastCues = res.cues;
        activePodcastVocab = res.vocabMatch;
        activeCueIndex = 0;
        podcastAlignedOnce = false;
        podcastAdBreak = false;
        upcomingAdBreak = null;
        clearUpcomingAdTrigger();
        podcastLastAdScanAt = 0;
        podcastLastAdScanPos = -1;
        renderPodcastList();
        renderPodcastDeck();
        onPodcastTimeUpdate();
        if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
        alignActivePodcast({ force: true, silent: true });
        ensureUpcomingPodcastTranslations();
        maybeAutoPretranslate();
        const srcLabel = res.source === 'rss-transcript' ? 'RSS 官方字幕' : 'Apple 播客官方字幕';
        toast(`已抓到 ${srcLabel}（${res.cues.length} 句）并开始自动对齐与翻译 ✓`);
        return true;
      }
      lastPodcastSyncMeta = {
        id: podId,
        permissionRequired: Boolean(res.permissionRequired),
        appleEpisodeUrl: res.appleEpisodeUrl || '',
        hasAppleTranscript: Boolean(res.hasAppleTranscript),
        whisperAvailable: Boolean(res.whisperAvailable),
      };
      if (!silent) {
        renderPodcastDeck();
        toast(res.error || '暂未在本机 Apple 播客缓存中找到该集官方字幕');
      }
      return false;
    } catch (err) {
      if (!silent) toast(err.message || '同步官方字幕失败');
      return false;
    } finally {
      if (!silent && btn) { btn.disabled = false; btn.textContent = oldTxt || '抓 Apple 字幕'; }
    }
  }

  async function runOptionalWhisperFallback() {
    if (!activePodcast) return;
    const podId = activePodcast.id;
    const prog = $('#podcast-translate-progress');
    if (prog) { prog.hidden = false; prog.textContent = '正在用本机 Whisper 兜底识别前 3 分钟字幕…'; }
    try {
      const audio = $('#podcast-audio');
      const res = await apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/whisper-fallback`, {
        method: 'POST',
        body: { startSec: audio ? Math.floor(audio.currentTime || 0) : 0 },
      });
      if (!activePodcast || activePodcast.id !== podId) return;
      activePodcast = res.podcast;
      activePodcastCues = res.cues || [];
      activePodcastVocab = res.vocabMatch;
      activeCueIndex = activePodcastCues.length ? 0 : -1;
      renderPodcastList();
      renderPodcastDeck();
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
      ensureUpcomingPodcastTranslations();
      toast(`已完成本机 Whisper 兜底识别（${activePodcastCues.length} 句）`);
    } catch (err) {
      toast(err.message || '兜底识别失败');
    } finally {
      if (prog && !podcastPretranslateRunning) setTimeout(() => { prog.hidden = true; }, 2500);
    }
  }

  function clearUpcomingAdTrigger() {
    if (upcomingAdSkipTimer) {
      clearTimeout(upcomingAdSkipTimer);
      upcomingAdSkipTimer = null;
    }
  }

  function resetPodcastPlaybackState() {
    clearUpcomingAdTrigger();
    if (podcastAdSkipNoticeTimer) {
      clearTimeout(podcastAdSkipNoticeTimer);
      podcastAdSkipNoticeTimer = null;
    }
    podcastSyncOffset = 0;
    podcastAlignedOnce = false;
    podcastAdBreak = false;
    podcastAdSkipping = false;
    podcastAdSkipNotice = '';
    upcomingAdBreak = null;
    podcastAdScanBusy = false;
    podcastLastAdScanAt = 0;
    podcastLastAdScanPos = -1;
    podcastLastAlignAt = 0;
    podcastLastAutoSkipFailAt = 0;
    podcastLastAutoSkipFailPos = -1;
    recentSkippedAdWindows = [];
    suppressedAdWindows = [];
    programmaticSeekUntil = 0;
    lastPodcastVocabFilterSig = '';
  }

  function isTimeSuppressedForAutoSkip(t) {
    const sec = Number(t);
    if (!Number.isFinite(sec)) return false;
    return suppressedAdWindows.some(w => sec >= w.adStart - 1.5 && sec < w.adEnd - 0.8);
  }

  function isWindowSuppressedForAutoSkip(adStart, adEnd) {
    const s = Number(adStart);
    const e = Number(adEnd);
    if (!Number.isFinite(s) || !Number.isFinite(e)) return false;
    return suppressedAdWindows.some(w =>
      Math.abs(w.adStart - s) < 6 || (s < w.adEnd - 1.0 && e > w.adStart + 1.0)
    );
  }

  function recordSkippedAdWindow(adStart, adEnd) {
    const s = Number(adStart);
    const e = Number(adEnd);
    if (!Number.isFinite(s) || !Number.isFinite(e) || (e - s) < 2) return;
    const idx = recentSkippedAdWindows.findIndex(w => Math.abs(w.adStart - s) < 5 || Math.abs(w.adEnd - e) < 5);
    const entry = { adStart: s, adEnd: e, skippedAt: Date.now() };
    if (idx >= 0) recentSkippedAdWindows[idx] = entry;
    else recentSkippedAdWindows.push(entry);
  }

  function handleManualPodcastSeek() {
    const audio = $('#podcast-audio');
    if (!audio) return;
    const t = Math.max(0, Number(audio.currentTime) || 0);
    // If the user manually sought back inside a previously skipped ad window, suppress auto-skip for it
    for (const win of recentSkippedAdWindows) {
      if (t >= win.adStart - 1.5 && t < win.adEnd - 1.0) {
        if (!isWindowSuppressedForAutoSkip(win.adStart, win.adEnd)) {
          suppressedAdWindows.push({ adStart: win.adStart, adEnd: win.adEnd });
        }
      }
    }
    if (upcomingAdBreak && (t < upcomingAdBreak.adStart - 90 || t >= upcomingAdBreak.adEnd - 1.0)) {
      upcomingAdBreak = null;
      clearUpcomingAdTrigger();
    }
    podcastLastAdScanAt = 0;
    podcastLastAdScanPos = -1;
    podcastLastAutoSkipFailAt = 0;
    podcastLastAutoSkipFailPos = -1;
    updatePodcastAdBar();
  }

  function showAdSkipNotice(msg) {
    if (podcastAdSkipNoticeTimer) {
      clearTimeout(podcastAdSkipNoticeTimer);
      podcastAdSkipNoticeTimer = null;
    }
    podcastAdSkipNotice = String(msg || '');
    updatePodcastAdBar();
    if (podcastAdSkipNotice) {
      podcastAdSkipNoticeTimer = setTimeout(() => {
        podcastAdSkipNoticeTimer = null;
        podcastAdSkipNotice = '';
        updatePodcastAdBar();
        if (activeChannel === 'podcast') notifyWallpaperUpdate(false);
        if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
      }, 4500);
    }
  }

  function updatePodcastAdBar() {
    const bar = $('#podcast-ad-bar');
    const lbl = $('#podcast-ad-label');
    const btn = $('#btn-podcast-skip-ad');
    if (!bar) return;
    if (!activePodcast) {
      bar.hidden = true;
      return;
    }
    if (podcastAdSkipping) {
      bar.hidden = false;
      if (lbl) lbl.innerHTML = '<img class="wp-ic" src="assets/icons/feat-ad-skip.png" alt="" aria-hidden="true"><span>正在精准定位广告终点并无缝衔接…</span>';
      if (btn) { btn.hidden = false; btn.disabled = true; setButtonLabel(btn, '跳过中…'); }
      return;
    }
    if (podcastAdBreak) {
      const audio = $('#podcast-audio');
      const suppressed = audio && isTimeSuppressedForAutoSkip(audio.currentTime);
      bar.hidden = false;
      if (lbl) {
        lbl.textContent = suppressed
          ? '动态插播广告中 · 已暂停本段自动跳过，可手动跳回正片'
          : '动态插播广告中 · 可一键跳回正片';
      }
      if (btn) { btn.hidden = false; btn.disabled = false; setButtonLabel(btn, '跳过广告'); }
      return;
    }
    if (podcastAdSkipNotice) {
      bar.hidden = false;
      if (lbl) lbl.textContent = podcastAdSkipNotice;
      if (btn) { btn.hidden = true; btn.disabled = false; }
      return;
    }
    bar.hidden = true;
  }

  function updatePodcastSyncBadge(labelOverride = '') {
    const el = $('#podcast-sync-status');
    if (el) {
      if (labelOverride) {
        el.textContent = labelOverride;
      } else if (podcastAdSkipping) {
        el.textContent = '跳过广告中…';
      } else if (podcastAdBreak) {
        el.textContent = '动态广告中';
      } else {
        const off = Number(podcastSyncOffset) || 0;
        el.textContent = (off >= 0 ? '+' : '') + off.toFixed(1) + 's';
      }
    }
    updatePodcastAdBar();
  }

  function rampAudioVolume(audio, fromVol, toVol, durationMs) {
    return new Promise((resolve) => {
      if (!audio || durationMs <= 0) {
        try { if (audio) audio.volume = Math.max(0, Math.min(1, toVol)); } catch {}
        resolve();
        return;
      }
      const start = Math.max(0, Math.min(1, Number(fromVol)));
      const end = Math.max(0, Math.min(1, Number(toVol)));
      const steps = Math.max(2, Math.min(8, Math.round(durationMs / 15)));
      const stepMs = durationMs / steps;
      let i = 0;
      const tick = () => {
        i += 1;
        const frac = Math.min(1, i / steps);
        const v = start + (end - start) * frac;
        try { audio.volume = Math.max(0, Math.min(1, v)); } catch {}
        if (i >= steps) resolve();
        else setTimeout(tick, stepMs);
      };
      setTimeout(tick, stepMs);
    });
  }

  async function executeSeamlessAdSkip({ adStart, adEnd, offsetAfter, skippedSec, auto = true, preRoll = false }) {
    const audio = $('#podcast-audio');
    if (!audio || !activePodcast) return false;
    const podId = activePodcast.id;
    const curTime = Math.max(0, Number(audio.currentTime) || 0);
    const dur = Math.max(Number(audio.duration) || 0, Number(activePodcast.durationSec) || 0);
    const targetEnd = Math.max(0, Number(adEnd) || 0);
    const clampedEnd = dur > 1 ? Math.min(dur - 0.5, targetEnd) : targetEnd;
    if (clampedEnd <= curTime + 0.5) return false;

    const origVol = Number.isFinite(audio.volume) ? Math.max(0, Math.min(1, audio.volume)) : 1;
    const wasPlaying = !audio.paused && !audio.ended;
    const recStart = Number.isFinite(Number(adStart)) ? Number(adStart) : curTime;
    const actualSkipped = (Number.isFinite(Number(skippedSec)) && Number(skippedSec) > 0)
      ? Number(skippedSec)
      : Math.max(0, clampedEnd - Math.min(curTime, recStart));

    clearUpcomingAdTrigger();
    upcomingAdBreak = null;
    podcastAdSkipping = true;
    updatePodcastSyncBadge();
    notifyWallpaperUpdate(false);
    if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });

    try {
      if (wasPlaying && origVol > 0.02) {
        await rampAudioVolume(audio, origVol, 0.02, 60);
      }
      if (!activePodcast || activePodcast.id !== podId) return false;

      programmaticSeekUntil = Date.now() + 1000;
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        const timer = setTimeout(finish, 180);
        const onSeeked = () => { clearTimeout(timer); finish(); };
        if (typeof audio.addEventListener === 'function') {
          audio.addEventListener('seeked', onSeeked, { once: true });
        }
        try { audio.currentTime = clampedEnd; } catch { clearTimeout(timer); finish(); }
      });
      if (!activePodcast || activePodcast.id !== podId) return false;

      if (typeof offsetAfter === 'number' && Number.isFinite(offsetAfter)) {
        podcastSyncOffset = offsetAfter;
        podcastAlignedOnce = true;
      }
      podcastAdBreak = false;
      podcastLastAlignAt = Date.now();
      podcastLastAdScanAt = Date.now() - 15000;
      podcastLastAdScanPos = clampedEnd;
      recordSkippedAdWindow(recStart, clampedEnd);

      const ttmlNow = Math.max(0, clampedEnd + (Number(podcastSyncOffset) || 0));
      if (activePodcastCues.length) {
        const nextIdx = findPodcastCueIndexAt(ttmlNow);
        if (nextIdx >= 0) {
          activeCueIndex = nextIdx;
          highlightActiveCue(true);
        }
      }
      applyKaraoke();
      ensureUpcomingPodcastTranslations();

      if (wasPlaying && origVol > 0.02) {
        await rampAudioVolume(audio, 0.02, origVol, 80);
      }

      const durLabel = fmtTime(Math.max(1, Math.round(actualSkipped)));
      const notice = preRoll
        ? `已无缝跳过 ${durLabel} 片头广告`
        : `已无缝跳过 ${durLabel} 动态广告`;
      showAdSkipNotice(notice);
      toast(notice);
      return true;
    } finally {
      try { audio.volume = origVol; } catch {}
      podcastAdSkipping = false;
      updatePodcastSyncBadge();
      notifyWallpaperUpdate(false);
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
    }
  }

  function scheduleUpcomingAdTrigger() {
    clearUpcomingAdTrigger();
    if (!upcomingAdBreak || !activePodcast || upcomingAdBreak.podcastId !== activePodcast.id) return;
    if (podcastAdSkipping || !getPodcastPrefs().autoSkipAd) return;
    const audio = $('#podcast-audio');
    if (!audio || audio.paused || audio.ended) return;
    const curTime = Math.max(0, Number(audio.currentTime) || 0);
    const remainSec = (upcomingAdBreak.adStart - 0.18) - curTime;
    if (remainSec <= 0 || remainSec > 4.0) return;
    const rate = Math.max(0.5, Number(audio.playbackRate) || 1);
    const delayMs = Math.max(12, Math.round((remainSec / rate) * 1000));
    const targetPodId = activePodcast.id;
    upcomingAdSkipTimer = setTimeout(() => {
      upcomingAdSkipTimer = null;
      if (!upcomingAdBreak || !activePodcast || activePodcast.id !== targetPodId) return;
      if (podcastAdSkipping || !getPodcastPrefs().autoSkipAd) return;
      const el = $('#podcast-audio');
      if (!el || el.paused || el.ended) return;
      const nowT = Math.max(0, Number(el.currentTime) || 0);
      if (nowT >= upcomingAdBreak.adStart - 0.28 && nowT < upcomingAdBreak.adEnd - 1.0) {
        if (isWindowSuppressedForAutoSkip(upcomingAdBreak.adStart, upcomingAdBreak.adEnd)) {
          upcomingAdBreak = null;
          return;
        }
        const armed = upcomingAdBreak;
        upcomingAdBreak = null;
        executeSeamlessAdSkip({
          adStart: armed.adStart,
          adEnd: armed.adEnd,
          offsetAfter: armed.offsetAfter,
          skippedSec: armed.adDuration,
          auto: true,
          preRoll: armed.adStart < 2,
        });
      }
    }, delayMs);
  }

  function isAdScanDue(audioTime, now = Date.now()) {
    if (!podcastLastAdScanAt || podcastLastAdScanPos < 0) return true;
    if ((now - podcastLastAdScanAt) >= 25000) return true;
    if (Math.abs((Number(audioTime) || 0) - podcastLastAdScanPos) >= 24) return true;
    return false;
  }

  async function scanUpcomingPodcastAd() {
    if (!activePodcast || !activePodcast.hasAudio || !activePodcast.hasShazamSig) return;
    if (!podcastAlignedOnce || podcastAdBreak || podcastAdSkipping || podcastAdScanBusy || upcomingAdBreak) return;
    if (!getPodcastPrefs().autoSkipAd) return;
    const audio = $('#podcast-audio');
    if (!audio || audio.paused || audio.ended) return;
    const podId = activePodcast.id;
    const audioTime = Math.max(0, Number(audio.currentTime) || 0);
    const durationSec = Math.max(Number(audio.duration) || 0, Number(activePodcast.durationSec) || 0);
    if (durationSec > 20 && audioTime + 15 >= durationSec) return;

    podcastAdScanBusy = true;
    podcastLastAdScanAt = Date.now();
    podcastLastAdScanPos = audioTime;
    try {
      const res = await apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/scan-ad`, {
        method: 'POST',
        body: {
          audioTime,
          durationSec,
          currentOffset: Number(podcastSyncOffset) || 0,
          lookaheadSec: 35,
        },
      });
      if (!activePodcast || activePodcast.id !== podId) return;
      if (podcastAdSkipping || podcastAdBreak || !getPodcastPrefs().autoSkipAd) return;
      const nowAudioTime = Math.max(0, Number(audio.currentTime) || 0);
      if (Math.abs(nowAudioTime - audioTime) > 45) return;

      if (res && res.adAhead && Number.isFinite(Number(res.adStart)) && Number.isFinite(Number(res.adEnd))) {
        const adStart = Number(res.adStart);
        const adEnd = Number(res.adEnd);
        const adDuration = Number(res.adDuration) || Math.max(0, adEnd - adStart);
        if (adEnd > adStart + 2.0 && !isWindowSuppressedForAutoSkip(adStart, adEnd)) {
          upcomingAdBreak = {
            podcastId: podId,
            adStart,
            adEnd,
            adDuration,
            offsetBefore: Number.isFinite(Number(res.offsetBefore)) ? Number(res.offsetBefore) : podcastSyncOffset,
            offsetAfter: Number.isFinite(Number(res.offsetAfter)) ? Number(res.offsetAfter) : podcastSyncOffset,
            resumeTtml: Number(res.resumeTtml) || 0,
          };
          if (!audio.paused && !audio.ended && nowAudioTime >= adStart - 0.18 && nowAudioTime < adEnd - 1.0) {
            const armed = upcomingAdBreak;
            upcomingAdBreak = null;
            await executeSeamlessAdSkip({
              adStart: armed.adStart,
              adEnd: armed.adEnd,
              offsetAfter: armed.offsetAfter,
              skippedSec: armed.adDuration,
              auto: true,
              preRoll: armed.adStart < 2,
            });
          } else {
            scheduleUpcomingAdTrigger();
          }
        }
      }
    } catch {
      // ignore transient lookahead errors
    } finally {
      podcastAdScanBusy = false;
    }
  }

  async function skipCurrentAdBreak({ auto = false } = {}) {
    if (!activePodcast || !activePodcast.hasAudio || podcastAdSkipping) return false;
    const audio = $('#podcast-audio');
    if (!audio) return false;
    const podId = activePodcast.id;
    const curTime = Math.max(0, Number(audio.currentTime) || 0);
    if (auto && isTimeSuppressedForAutoSkip(curTime)) return false;

    clearUpcomingAdTrigger();
    upcomingAdBreak = null;
    podcastAdSkipping = true;
    updatePodcastSyncBadge();
    notifyWallpaperUpdate(false);
    if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });

    let skippedOk = false;
    try {
      const durationSec = Math.max(Number(audio.duration) || 0, Number(activePodcast.durationSec) || 0);
      const res = await apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/skip-ad`, {
        method: 'POST',
        body: {
          audioTime: curTime,
          durationSec,
          prevOffset: podcastAlignedOnce ? Number(podcastSyncOffset) : null,
        },
      });
      if (!activePodcast || activePodcast.id !== podId) return false;
      if (res && res.skipped && Number.isFinite(Number(res.adEnd))) {
        skippedOk = await executeSeamlessAdSkip({
          adStart: res.adStart,
          adEnd: res.adEnd,
          offsetAfter: res.offsetAfter,
          skippedSec: res.skippedSec,
          auto,
          preRoll: Boolean(res.preRoll),
        });
        return skippedOk;
      }
      if (res && res.reason === 'not_ad_break' && Number.isFinite(Number(res.offsetAfter))) {
        podcastSyncOffset = Number(res.offsetAfter);
        podcastAlignedOnce = true;
        podcastAdBreak = false;
      }
      if (auto) {
        podcastLastAutoSkipFailAt = Date.now();
        podcastLastAutoSkipFailPos = curTime;
      } else {
        const msg = res && res.reason === 'no_signature'
          ? '该集暂无 Apple 音频指纹，暂无法自动定位广告终点'
          : (res && res.reason === 'not_ad_break'
            ? '当前时段属于正片内容（非动态广告），无需跳过'
            : '暂未定位到广告终点，可稍后再试或手动拖动进度条');
        toast(msg);
      }
      return false;
    } catch (err) {
      if (auto) {
        podcastLastAutoSkipFailAt = Date.now();
        podcastLastAutoSkipFailPos = curTime;
      } else {
        toast(err.message || '跳过广告失败');
      }
      return false;
    } finally {
      if (!skippedOk) {
        podcastAdSkipping = false;
        updatePodcastSyncBadge();
        notifyWallpaperUpdate(false);
        if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
      }
    }
  }

  function findPodcastCueIndexAt(t) {
    const cues = activePodcastCues || [];
    if (!cues.length) return -1;
    let lo = 0, hi = cues.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((cues[mid].startSec || 0) <= t + 0.15) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  async function alignActivePodcast({ force = false, silent = true } = {}) {
    if (!activePodcast || !activePodcast.hasAudio || !activePodcastCues.length) return;
    if (podcastAdSkipping) return;
    if (podcastAlignBusy) {
      if (force) podcastAlignQueued = true;
      return;
    }
    const audio = $('#podcast-audio');
    if (!audio) return;
    const now = Date.now();
    const minGap = podcastAdBreak ? 4500 : 18000;
    if (!force && (now - podcastLastAlignAt) < minGap) return;

    const podId = activePodcast.id;
    const audioTime = Math.max(0, Number(audio.currentTime) || 0);
    const durationSec = Number(audio.duration) || Number(activePodcast.durationSec) || 0;
    podcastAlignBusy = true;
    podcastAlignQueued = false;
    podcastLastAlignAt = now;
    if (!silent) updatePodcastSyncBadge('对齐中…');
    let shouldAutoSkip = false;
    let shouldScanAhead = false;
    try {
      const res = await apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/align`, {
        method: 'POST',
        body: { audioTime, durationSec },
      });
      if (!activePodcast || activePodcast.id !== podId || podcastAdSkipping) return;
      if (!res || !res.aligned) {
        updatePodcastSyncBadge();
        return;
      }
      activePodcast.hasShazamSig = true;
      if (res.matched && typeof res.offset === 'number') {
        const prevOff = podcastSyncOffset;
        const wasAd = podcastAdBreak;
        podcastSyncOffset = res.offset;
        podcastAlignedOnce = true;
        podcastAdBreak = false;
        updatePodcastSyncBadge();
        onPodcastTimeUpdate();
        if (wasAd) notifyWallpaperUpdate(false);
        if (podcastLiveActive && (wasAd || Math.abs(res.offset - prevOff) > 0.3)) syncPodcastLiveDesktop({ forceFull: false });
        if (
          getPodcastPrefs().autoSkipAd &&
          !audio.paused &&
          !audio.ended &&
          !upcomingAdBreak &&
          isAdScanDue(audio.currentTime)
        ) {
          shouldScanAhead = true;
        }
      } else if (res.adBreak) {
        const wasAd = podcastAdBreak;
        podcastAdBreak = true;
        updatePodcastSyncBadge();
        if (!wasAd) notifyWallpaperUpdate(false);
        if (podcastLiveActive && !wasAd) syncPodcastLiveDesktop({ forceFull: false });
        const curT = Math.max(0, Number(audio.currentTime) || 0);
        const failCooldownOk = (Date.now() - podcastLastAutoSkipFailAt) > 20000
          || Math.abs(curT - podcastLastAutoSkipFailPos) > 15;
        if (
          getPodcastPrefs().autoSkipAd &&
          !podcastAdSkipping &&
          failCooldownOk &&
          !isTimeSuppressedForAutoSkip(curT)
        ) {
          shouldAutoSkip = true;
        }
      }
    } catch {
      updatePodcastSyncBadge();
    } finally {
      podcastAlignBusy = false;
      if (shouldAutoSkip) {
        podcastAlignQueued = false;
        skipCurrentAdBreak({ auto: true });
      } else if (podcastAlignQueued) {
        podcastAlignQueued = false;
        alignActivePodcast({ force: true, silent: true });
      } else if (shouldScanAhead) {
        scanUpcomingPodcastAd();
      }
    }
  }

  function syncCurrentCueToPatrick(force = false) {
    if (!activePodcast) return;
    const order = getPodcastPrefs().bilingualOrder;
    const key = `${activePodcast.id}:${activeCueIndex}:${podcastAdBreak}:${Math.round(podcastSyncOffset * 10)}:${activePodcast.displayMode || 'bilingual'}:${activePodcast.targetLang || 'zh'}:${order}`;
    if (!force && key === lastPatrickCueKey) return;
    lastPatrickCueKey = key;
    if (podcastLiveActive) {
      syncPodcastLiveDesktop({ forceFull: Boolean(force) });
    }
  }

  function onPodcastTimeUpdate() {
    const audio = $('#podcast-audio');
    if (!audio) return;
    const curAudioTime = Math.max(0, Number(audio.currentTime) || 0);

    // 1) Armed seamless ad skip trigger right at adStart - 0.18s
    if (
      upcomingAdBreak &&
      activePodcast &&
      upcomingAdBreak.podcastId === activePodcast.id &&
      !podcastAdSkipping &&
      getPodcastPrefs().autoSkipAd &&
      !audio.paused &&
      !audio.ended
    ) {
      if (curAudioTime >= upcomingAdBreak.adStart - 0.18 && curAudioTime < upcomingAdBreak.adEnd - 1.0) {
        if (!isWindowSuppressedForAutoSkip(upcomingAdBreak.adStart, upcomingAdBreak.adEnd)) {
          const armed = upcomingAdBreak;
          upcomingAdBreak = null;
          executeSeamlessAdSkip({
            adStart: armed.adStart,
            adEnd: armed.adEnd,
            offsetAfter: armed.offsetAfter,
            skippedSec: armed.adDuration,
            auto: true,
            preRoll: armed.adStart < 2,
          });
          return;
        }
        upcomingAdBreak = null;
        clearUpcomingAdTrigger();
      } else if (curAudioTime >= upcomingAdBreak.adEnd - 1.0) {
        upcomingAdBreak = null;
        clearUpcomingAdTrigger();
      } else if (upcomingAdBreak.adStart - curAudioTime <= 3.5 && !upcomingAdSkipTimer) {
        scheduleUpcomingAdTrigger();
      }
    }

    const t = Math.max(0, curAudioTime + (Number(podcastSyncOffset) || 0));
    if (activePodcastCues.length && !podcastAdBreak) {
      const found = findPodcastCueIndexAt(t);
      if (found >= 0 && found !== activeCueIndex) {
        activeCueIndex = found;
        highlightActiveCue(true);
        notifyWallpaperUpdate(false);
        syncCurrentCueToPatrick(false);
        ensureUpcomingPodcastTranslations();
      }
    }
    applyKaraoke();
    if (!audio.paused && !audio.ended && activePodcastCues.length) {
      const now = Date.now();
      const alignEvery = podcastAdBreak ? 5000 : 22000;
      if ((now - podcastLastAlignAt) >= alignEvery) {
        alignActivePodcast({ force: false, silent: true });
      }
      // 2) Proactive DAI lookahead scanner every ~25s when aligned & not in ad break
      if (
        activePodcast &&
        activePodcast.hasShazamSig &&
        podcastAlignedOnce &&
        !podcastAdBreak &&
        !podcastAdSkipping &&
        !podcastAdScanBusy &&
        !upcomingAdBreak &&
        getPodcastPrefs().autoSkipAd &&
        isAdScanDue(curAudioTime, now)
      ) {
        scanUpcomingPodcastAd();
      }
    }
    if (podcastLiveActive && !audio.paused && Date.now() - lastLiveHeartbeatAt > 2500) {
      syncPodcastLiveDesktop({ forceFull: false });
    }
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
          setChannel('podcast');
          await loadPodcasts();
          await selectPodcast(res.podcast.id);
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
            primePodcastAudioUnlock();
            try {
              await apiJson('/api/media/open-apple-podcast', { method: 'POST', body: { url: ep.appleEpisodeUrl } });
              startHandoff(ep.trackId);
              toast('已在 Apple 播客打开该单集：点开字幕或播放后，WordPaper 会自动关闭原播客并无缝接管 ✓');
              clearInterval(pickerTtmlWatchTimer);
              let tries = 0;
              pickerTtmlWatchTimer = setInterval(async () => {
                tries += 1;
                if (tries > 25 || modal.hidden) { clearInterval(pickerTtmlWatchTimer); pickerTtmlWatchTimer = null; return; }
                try {
                  const fresh = await apiJson('/api/media/podcasts/apple-podcasts');
                  const matched = (fresh.episodes || []).find(x => (ep.trackId && x.trackId === ep.trackId) || x.title === ep.title);
                  if (matched && matched.hasTranscript) {
                    clearInterval(pickerTtmlWatchTimer); pickerTtmlWatchTimer = null;
                    if (!pendingHandoff) {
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
            await loadPodcasts();
            await selectPodcast(res.podcast.id);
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

  function bindEvents() {
    $$('#content-channel-tabs .channel-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.dataset.channel === 'podcast') primePodcastAudioUnlock();
        setChannel(btn.dataset.channel);
      });
    });

    // Modals close
    $('#btn-close-media-picker')?.addEventListener('click', () => { $('#media-picker-modal').hidden = true; });
    $('#media-picker-modal')?.addEventListener('click', e => { if (e.target.id === 'media-picker-modal') e.target.hidden = true; });
    $('#btn-close-media-vocab')?.addEventListener('click', () => { $('#media-vocab-modal').hidden = true; });
    $('#media-vocab-modal')?.addEventListener('click', e => { if (e.target.id === 'media-vocab-modal') e.target.hidden = true; });
    $('#btn-media-vocab-add-all')?.addEventListener('click', () => {
      const vm = currentVocabModalData && currentVocabModalData.vocabMatch;
      const filtered = filterVocabMatches(vm, currentVocabLibrary(), getPodcastPrefs());
      const matches = (filtered && filtered.matches) || [];
      let added = 0;
      matches.slice(0, 60).forEach(item => {
        if (appBridge && appBridge.addWordToSrs && !appBridge.isWordInSrs(item)) {
          appBridge.addWordToSrs(item);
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
      if (!currentLookupEntry) return;
      pushPatrickSubtitle({
        mode: 'novel',
        header: '派大星查词',
        primary: currentLookupEntry.word,
        secondary: currentLookupEntry.meaning || '',
        speak: true,
        speakText: currentLookupEntry.word,
        ms: 7000,
      });
    });
    $('#btn-lookup-add-srs')?.addEventListener('click', () => {
      if (!currentLookupEntry || !appBridge || !appBridge.addWordToSrs) return;
      appBridge.addWordToSrs(currentLookupEntry);
      $('#btn-lookup-add-srs').textContent = '已在记忆本';
      $('#btn-lookup-add-srs').disabled = true;
      toast(`已将「${currentLookupEntry.word}」加入记忆本`);
    });
    $('#btn-lookup-find-pages')?.addEventListener('click', () => {
      if (!currentLookupEntry || !activeNovel) return;
      openNovelNotesModal({ tab: 'find', query: currentLookupEntry.word });
    });
    $('#btn-lookup-add-note')?.addEventListener('click', () => {
      if (!currentLookupEntry || !activeNovel) return;
      const defaultMeaning = currentLookupEntry.meaning
        ? ((currentLookupEntry.pos ? currentLookupEntry.pos + ' ' : '') + currentLookupEntry.meaning)
        : '';
      openNovelNotesModal({
        tab: 'notes',
        compose: {
          pageIndex: activeNovel.pageIndex || 0,
          word: currentLookupEntry.word || '',
          quote: currentLookupContext.slice(0, 180),
          note: defaultMeaning,
          color: 'amber',
        },
      });
    });

    // Novel controls
    $('#btn-novel-apple-books')?.addEventListener('click', openAppleBooksPicker);
    $('#file-novel-import')?.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        toast(`正在解析《${file.name}》…`);
        const isEpub = /\.epub$/i.test(file.name);
        const body = {
          source: 'local',
          fileName: file.name,
          vocabLibrary: currentVocabLibrary(),
          targetLang: $('#sel-novel-lang')?.value || 'en',
        };
        if (isEpub) body.base64 = await readFileAsBase64(file);
        else body.content = await file.text();
        const res = await apiJson('/api/media/novels/import', { method: 'POST', body });
        await loadNovels();
        await selectNovel(res.novel.id, true);
        openVocabModal(res.novel.title, res.vocabMatch);
      } catch (err) {
        toast(err.message || '导入小说失败');
      }
    });
    $('#btn-novel-prev')?.addEventListener('click', () => turnNovelPage(-1));
    $('#btn-novel-next')?.addEventListener('click', () => turnNovelPage(1));
    $('#btn-nbar-prev')?.addEventListener('click', () => turnNovelPage(-1));
    $('#btn-nbar-next')?.addEventListener('click', () => turnNovelPage(1));
    $('#inp-nbar-page')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); jumpNovelPage(e.target.value); e.target.blur(); }
    });
    $('#inp-nbar-page')?.addEventListener('change', (e) => jumpNovelPage(e.target.value));
    $('#chk-nbar-auto')?.addEventListener('change', () => {
      resetNovelAutoTimer();
      const mins = Math.max(1, Number($('#sel-nbar-min')?.value) || 3);
      toast($('#chk-nbar-auto').checked ? `已开启小说自动翻页（每 ${mins} 分钟翻一页并更新壁纸）` : '已关闭小说自动翻页');
    });
    $('#sel-nbar-min')?.addEventListener('change', resetNovelAutoTimer);

    // Keyboard shortcuts for novel page turning: ← / → / Space / PageUp / PageDown / [ / ] / T / R
    document.addEventListener('keydown', (e) => {
      if (activeChannel !== 'novel' || !activeNovel) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('dialog[open], .modal-overlay:not([hidden])')) return;
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || document.activeElement?.isContentEditable) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ']' || e.key === ' ') {
        e.preventDefault();
        turnNovelPage(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || e.key === '[') {
        e.preventDefault();
        turnNovelPage(-1);
      } else if (e.key === 't' || e.key === 'T') {
        e.preventDefault();
        translateNovelPages(1);
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        pushNovelToPatrick(true);
      } else if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        openNovelNotesModal({ tab: 'find' });
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const modal = $('#novel-notes-modal');
      if (modal && !modal.hidden) closeNovelNotesModal();
    });

    // Click left / right 18% edge of preview canvas to turn novel pages effortlessly
    const previewCanvas = $('#preview-canvas');
    if (previewCanvas) {
      let downX = 0, downY = 0;
      previewCanvas.addEventListener('pointerdown', (e) => { downX = e.clientX; downY = e.clientY; });
      previewCanvas.addEventListener('pointerup', (e) => {
        if (activeChannel !== 'novel' || !activeNovel) return;
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 8) return; // ignore drags
        const rect = previewCanvas.getBoundingClientRect();
        if (!rect.width) return;
        const frac = (e.clientX - rect.left) / rect.width;
        if (frac <= 0.18) turnNovelPage(-1);
        else if (frac >= 0.82) turnNovelPage(1);
      });
    }

    // Fallback poll ONLY when SSE isn't connected (SSE handles < 2ms instant desktop page turns!)
    setInterval(async () => {
      if (activeChannel !== 'novel' || !activeNovel) return;
      if (desktopSse && desktopSse.readyState === 1) return;
      try {
        const r = await fetch('pet-novel-page.json', { cache: 'no-store' });
        if (!r.ok) return;
        const d = await r.json();
        const seq = Number(d && d.seq) || 0;
        if (lastRemoteNovelSeq < 0) {
          lastRemoteNovelSeq = seq;
        } else if (seq > lastRemoteNovelSeq) {
          lastRemoteNovelSeq = seq;
          handleRemoteNovelEvent(d);
        }
      } catch {}
    }, 3000);
    $('#btn-novel-vocab-hits')?.addEventListener('click', () => {
      if (activeNovel) openVocabModal(activeNovel.title, activeNovelVocab);
    });
    $('#btn-novel-notes')?.addEventListener('click', () => {
      if (activeNovel) openNovelNotesModal({ tab: activeNovelNotes.length ? 'notes' : 'find' });
    });
    $('#btn-novel-notes-close')?.addEventListener('click', closeNovelNotesModal);
    $('#novel-notes-modal')?.addEventListener('click', (e) => {
      if (e.target && e.target.id === 'novel-notes-modal') closeNovelNotesModal();
    });
    $('#tab-novel-find-word')?.addEventListener('click', () => switchNovelNotesTab('find'));
    $('#tab-novel-all-notes')?.addEventListener('click', () => switchNovelNotesTab('notes'));
    $('#btn-novel-word-search')?.addEventListener('click', () => searchNovelWordPages($('#inp-novel-word-search')?.value || ''));
    $('#inp-novel-word-search')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); searchNovelWordPages(e.target.value); }
    });
    $('#inp-notes-filter')?.addEventListener('input', () => renderNovelNotesList());
    $('#btn-novel-notes-new')?.addEventListener('click', () => {
      if (!activeNovel) return;
      openNoteComposer({
        pageIndex: activeNovel.pageIndex || 0,
        word: '',
        quote: ((activeNovelPage && activeNovelPage.paragraphs && activeNovelPage.paragraphs[0]) || '').slice(0, 180),
        note: '',
        color: 'amber',
      });
    });
    $('#btn-novel-notes-export')?.addEventListener('click', exportNovelNotesMarkdown);
    $$('#novel-note-composer .nnc-color-btn').forEach((btn) => {
      btn.addEventListener('click', () => setNoteComposerColor(btn.dataset.noteColor));
    });
    $('#btn-novel-note-save')?.addEventListener('click', saveNovelNoteFromComposer);
    $('#btn-novel-note-cancel')?.addEventListener('click', closeNoteComposer);

    $('#sel-novel-mode')?.addEventListener('change', async (e) => {
      if (!activeNovel) return;
      const res = await apiJson(`/api/media/novels/${encodeURIComponent(activeNovel.id)}`, {
        method: 'PATCH',
        body: { displayMode: e.target.value },
      });
      activeNovel = res.novel; activeNovelPage = res.page;
      syncActiveNovelNotesFromResponse(res);
      renderNovelDeck();
      notifyWallpaperUpdate(true);
    });
    $('#sel-novel-lang')?.addEventListener('change', async (e) => {
      if (!activeNovel) return;
      const res = await apiJson(`/api/media/novels/${encodeURIComponent(activeNovel.id)}`, {
        method: 'PATCH',
        body: { targetLang: e.target.value },
      });
      activeNovel = res.novel; activeNovelPage = res.page;
      syncActiveNovelNotesFromResponse(res);
      renderNovelDeck();
      notifyWallpaperUpdate(false);
    });
    $('#sel-novel-bilingual-order')?.addEventListener('change', (e) => applyBilingualOrderChange(e.target.value));
    $('#btn-novel-swap-order')?.addEventListener('click', () => {
      applyBilingualOrderChange(getPodcastPrefs().bilingualOrder === 'target-top' ? 'original-top' : 'target-top');
    });
    $('#chk-novel-show-vocab')?.addEventListener('change', (e) => {
      const show = Boolean(e.target.checked);
      savePodcastPrefs({ showVocabPanel: show });
      applyPodcastVocabPrefsChange({ refreshModal: true });
      toast(show ? '已开启词书实时捕捉面板' : '已隐藏词书实时捕捉面板');
    });
    $('#sel-novel-vocab-pos')?.addEventListener('change', (e) => {
      const pos = ['right', 'left', 'bottom'].includes(e.target.value) ? e.target.value : 'right';
      savePodcastPrefs({ vocabPanelPosition: pos });
      applyPodcastVocabPrefsChange({ refreshModal: false });
    });
    $$('#novel-vocab-config input[data-novel-vocab-state]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const states = $$('#novel-vocab-config input[data-novel-vocab-state]')
          .filter(el => el.checked)
          .map(el => el.dataset.novelVocabState)
          .filter(x => ['learning', 'unlearned', 'mastered'].includes(x));
        savePodcastPrefs({ vocabFilterStates: states });
        applyPodcastVocabPrefsChange({ refreshModal: true });
      });
    });
    $('#chk-novel-exclude-basic')?.addEventListener('change', (e) => {
      savePodcastPrefs({ excludeBasicWords: Boolean(e.target.checked) });
      applyPodcastVocabPrefsChange({ refreshModal: true });
    });
    $('#btn-novel-translate')?.addEventListener('click', () => translateNovelPages(1));
    $('#btn-novel-translate-batch')?.addEventListener('click', runOneClickNovelPretranslate);
    $('#btn-novel-patrick')?.addEventListener('click', () => { pushNovelToPatrick(true); toast('派大星正在同步朗读当前页'); });

    // Podcast controls
    $('#btn-podcast-apple')?.addEventListener('click', openApplePodcastsPicker);
    $('#file-podcast-import')?.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        await importPodcastFile(file);
      } catch (err) {
        toast(err.message || '导入播客失败');
      }
    });
    $('#file-podcast-sub')?.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file || !activePodcast) return;
      try {
        const res = await apiJson(`/api/media/podcasts/${encodeURIComponent(activePodcast.id)}/subtitles`, {
          method: 'POST',
          body: { subtitleText: await file.text(), subtitleFileName: file.name },
        });
        activePodcast = res.podcast;
        activePodcastCues = res.cues || [];
        activePodcastVocab = res.vocabMatch;
        activeCueIndex = activePodcastCues.length ? 0 : -1;
        renderPodcastList();
        renderPodcastDeck();
        openVocabModal(activePodcast.title, activePodcastVocab);
      } catch (err) {
        toast(err.message || '字幕解析失败');
      }
    });
    $('#btn-podcast-vocab-hits')?.addEventListener('click', () => {
      if (activePodcast) openVocabModal(activePodcast.title, activePodcastVocab);
    });
    $('#sel-podcast-mode')?.addEventListener('change', async (e) => {
      if (!activePodcast) return;
      const res = await apiJson(`/api/media/podcasts/${encodeURIComponent(activePodcast.id)}`, {
        method: 'PATCH',
        body: { displayMode: e.target.value },
      });
      activePodcast = res.podcast;
      renderPodcastDeck();
      syncCurrentCueToPatrick(true);
      notifyWallpaperUpdate(false);
    });
    $('#sel-podcast-lang')?.addEventListener('change', async (e) => {
      if (!activePodcast) return;
      const res = await apiJson(`/api/media/podcasts/${encodeURIComponent(activePodcast.id)}`, {
        method: 'PATCH',
        body: { targetLang: e.target.value },
      });
      activePodcast = res.podcast;
      renderPodcastDeck();
      syncCurrentCueToPatrick(true);
    });
    $('#sel-podcast-bilingual-order')?.addEventListener('change', (e) => applyBilingualOrderChange(e.target.value));
    $('#btn-podcast-swap-order')?.addEventListener('click', () => {
      applyBilingualOrderChange(getPodcastPrefs().bilingualOrder === 'target-top' ? 'original-top' : 'target-top');
    });
    $('#sel-podcast-rate')?.addEventListener('change', (e) => {
      const audio = $('#podcast-audio');
      if (audio) audio.playbackRate = Number(e.target.value) || 1;
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
    });
    $('#chk-podcast-live-wallpaper')?.addEventListener('change', () => {
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
    });
    $('#chk-podcast-patrick')?.addEventListener('change', () => {
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
    });
    $('#chk-podcast-auto-skip-ad')?.addEventListener('change', (e) => {
      const on = Boolean(e.target.checked);
      savePodcastPrefs({ autoSkipAd: on });
      if (!on) {
        upcomingAdBreak = null;
        clearUpcomingAdTrigger();
      } else {
        const audio = $('#podcast-audio');
        if (podcastAdBreak && !podcastAdSkipping && (!audio || !isTimeSuppressedForAutoSkip(audio.currentTime))) {
          skipCurrentAdBreak({ auto: true });
        } else if (activePodcast && activePodcast.hasShazamSig && podcastAlignedOnce && audio && !audio.paused && !audio.ended) {
          podcastLastAdScanAt = 0;
          podcastLastAdScanPos = -1;
          scanUpcomingPodcastAd();
        }
      }
      updatePodcastAdBar();
      toast(on ? '已开启自动跳过动态广告' : '已关闭自动跳过动态广告（遇广告仍可手动跳过）');
    });
    $('#btn-podcast-skip-ad')?.addEventListener('click', () => {
      skipCurrentAdBreak({ auto: false });
    });
    $('#chk-podcast-show-vocab')?.addEventListener('change', (e) => {
      const show = Boolean(e.target.checked);
      savePodcastPrefs({ showVocabPanel: show });
      applyPodcastVocabPrefsChange({ refreshModal: true });
      toast(show ? '已开启词书实时捕捉面板' : '已隐藏词书实时捕捉面板');
    });
    $('#sel-podcast-vocab-pos')?.addEventListener('change', (e) => {
      const pos = ['right', 'left', 'bottom'].includes(e.target.value) ? e.target.value : 'right';
      savePodcastPrefs({ vocabPanelPosition: pos });
      applyPodcastVocabPrefsChange({ refreshModal: false });
    });
    $$('#podcast-vocab-config input[data-vocab-state]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const states = $$('#podcast-vocab-config input[data-vocab-state]')
          .filter(el => el.checked)
          .map(el => el.dataset.vocabState)
          .filter(x => ['learning', 'unlearned', 'mastered'].includes(x));
        savePodcastPrefs({ vocabFilterStates: states });
        applyPodcastVocabPrefsChange({ refreshModal: true });
      });
    });
    $('#chk-podcast-exclude-basic')?.addEventListener('change', (e) => {
      savePodcastPrefs({ excludeBasicWords: Boolean(e.target.checked) });
      applyPodcastVocabPrefsChange({ refreshModal: true });
    });

    const podAudioEl = $('#podcast-audio');
    podAudioEl?.addEventListener('timeupdate', onPodcastTimeUpdate);
    podAudioEl?.addEventListener('play', () => {
      syncPodcastLiveDesktop({ forceFull: true, activeOverride: true });
      alignActivePodcast({ force: true, silent: true });
      scheduleUpcomingAdTrigger();
      ensureUpcomingPodcastTranslations();
    });
    podAudioEl?.addEventListener('pause', () => {
      clearUpcomingAdTrigger();
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
    });
    podAudioEl?.addEventListener('seeked', () => {
      const isProgrammatic = Date.now() < programmaticSeekUntil;
      if (!isProgrammatic) {
        handleManualPodcastSeek();
      }
      onPodcastTimeUpdate();
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
      if (!isProgrammatic) {
        alignActivePodcast({ force: true, silent: true });
      }
      ensureUpcomingPodcastTranslations();
    });
    podAudioEl?.addEventListener('ratechange', () => {
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
    });
    podAudioEl?.addEventListener('loadedmetadata', () => {
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
      if (activePodcastCues.length) alignActivePodcast({ force: true, silent: true });
    });
    $('#btn-podcast-wallpaper')?.addEventListener('click', async () => {
      if (!activePodcast) return;
      if (podcastLiveActive) {
        await stopPodcastLiveDesktop();
        toast('已退出播客实时桌面态，桌面壁纸与派大星已恢复正常模式');
      } else {
        await syncPodcastLiveDesktop({ forceFull: true, activeOverride: true });
        const audio = $('#podcast-audio');
        if (audio && audio.paused && activePodcast.hasAudio) {
          audio.play().catch(() => {});
        }
        toast('已开启实时动态桌面壁纸 + 派大星静态耳机字幕态 ✓（可拖动派大星或字幕卡）');
      }
    });
  }

  async function importNovelFile(file) {
    toast(`正在解析《${file.name}》…`);
    const isEpub = /\.epub$/i.test(file.name);
    const body = {
      source: 'local',
      fileName: file.name,
      vocabLibrary: currentVocabLibrary(),
      targetLang: $('#sel-novel-lang')?.value || 'en',
    };
    if (isEpub) body.base64 = await readFileAsBase64(file);
    else body.content = await file.text();
    const res = await apiJson('/api/media/novels/import', { method: 'POST', body });
    setChannel('novel');
    await loadNovels();
    await selectNovel(res.novel.id, true);
    openVocabModal(res.novel.title, res.vocabMatch);
  }

  async function importPodcastFile(file) {
    const isSub = /\.(srt|vtt|ttml|lrc)$/i.test(file.name);
    if (isSub && activeChannel === 'podcast' && activePodcast) {
      const res = await apiJson(`/api/media/podcasts/${encodeURIComponent(activePodcast.id)}/subtitles`, {
        method: 'POST',
        body: { subtitleText: await file.text(), subtitleFileName: file.name },
      });
      activePodcast = res.podcast;
      activePodcastCues = res.cues || [];
      activePodcastVocab = res.vocabMatch;
      activeCueIndex = activePodcastCues.length ? 0 : -1;
      renderPodcastList();
      renderPodcastDeck();
      openVocabModal(activePodcast.title, activePodcastVocab);
      return;
    }
    if (isSub) {
      const res = await apiJson('/api/media/podcasts/import', {
        method: 'POST',
        body: {
          source: 'local',
          title: file.name,
          subtitleText: await file.text(),
          subtitleFileName: file.name,
          vocabLibrary: currentVocabLibrary(),
          targetLang: $('#sel-podcast-lang')?.value || 'zh',
        },
      });
      setChannel('podcast');
      await loadPodcasts();
      await selectPodcast(res.podcast.id);
      if (res.vocabMatch && res.vocabMatch.uniqueCount > 0) openVocabModal(res.podcast.title, res.vocabMatch);
      else toast(`已导入播客字幕《${res.podcast.title}》`);
      return;
    }
    // Binary stream upload supports large podcast MP3s (up to 220MB) with zero base64 bloat
    toast(`正在导入音频 ${file.name}…`);
    const q = new URLSearchParams({
      name: file.name,
      vocabLibrary: currentVocabLibrary(),
      targetLang: $('#sel-podcast-lang')?.value || 'zh',
    });
    const uploadType = /^audio\//i.test(String(file && file.type || '')) ? file.type : 'application/octet-stream';
    const uploadRes = await fetch(`/api/media/podcasts/upload?${q.toString()}`, {
      method: 'POST',
      headers: Object.assign(csrfHeaders(false), { 'Content-Type': uploadType }),
      body: file,
    });
    const res = await uploadRes.json().catch(() => ({}));
    if (!uploadRes.ok) throw new Error(res.error || `音频上传失败 (${uploadRes.status})`);
    setChannel('podcast');
    await loadPodcasts();
    await selectPodcast(res.podcast.id);
    if (res.vocabMatch && res.vocabMatch.uniqueCount > 0) {
      openVocabModal(res.podcast.title, res.vocabMatch);
    } else if (res.cues && res.cues.length) {
      toast(`已自动抓取《${res.podcast.title}》的 ${res.cues.length} 句官方字幕 ✓`);
    } else {
      toast(`已导入《${res.podcast.title}》，点「抓 Apple 字幕」或拖入 .ttml/.srt 字幕即可开始双语学习`);
    }
  }

  function bindGlobalDropZone() {
    let overlay = $('#global-drop-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'global-drop-overlay';
      overlay.className = 'global-drop-overlay';
      overlay.hidden = true;
      overlay.innerHTML = `
        <div class="global-drop-card">
          <img class="perm-app-icon" src="assets/favicon-128.png?v=20261022" alt="WordPaper" width="48" height="48">
          <strong>松手即可导入到 WordPaper</strong>
          <span>支持直接拖入小说（EPUB / TXT）、播客音频（MP3 / M4A / WAV）或字幕（SRT / VTT / TTML）</span>
        </div>
      `;
      document.body.appendChild(overlay);
    }
    let depth = 0;
    const isFileDrag = (e) => {
      const types = e.dataTransfer && e.dataTransfer.types;
      return Boolean(types && Array.from(types).includes('Files'));
    };
    window.addEventListener('dragenter', (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      depth += 1;
      overlay.hidden = false;
    });
    window.addEventListener('dragover', (e) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (e) => {
      if (!isFileDrag(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) overlay.hidden = true;
    });
    window.addEventListener('drop', async (e) => {
      if (!isFileDrag(e)) return;
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      const mediaFile = files.find(f => /\.(epub|txt|mp3|m4a|wav|aac|ogg|srt|vtt|ttml|lrc)$/i.test(f.name));
      depth = 0;
      overlay.hidden = true;
      if (!mediaFile) return;
      e.preventDefault();
      const picker = $('#media-picker-modal');
      if (picker) picker.hidden = true;
      try {
        if (/\.(epub|txt)$/i.test(mediaFile.name)) {
          await importNovelFile(mediaFile);
        } else {
          await importPodcastFile(mediaFile);
        }
      } catch (err) {
        toast(err.message || '拖入导入失败');
      }
    });
  }

  /* ---------------- Whole-episode pre-translation (optional, set in 设置) ---------------- */
  const AUTO_PRETRANSLATE_KEY = 'podcastAutoPretranslate';
  function autoPretranslateEnabled() {
    try { return Boolean(window.Store && window.Store.read(AUTO_PRETRANSLATE_KEY, false)); } catch { return false; }
  }

  function maybeAutoPretranslate() {
    if (!autoPretranslateEnabled() || podcastPretranslateRunning || !activePodcast || !activePodcastCues.length) return;
    if ((activePodcast.displayMode || 'bilingual') === 'original') return;
    const lang = activePodcast.targetLang || 'zh';
    if (activePodcastCues.every(c => c.translations && c.translations[lang])) return;
    runPodcastPretranslate();
  }

  // Translates the whole episode in the background, starting from where you're listening.
  // UI refreshes are throttled so a long episode doesn't rebuild the list hundreds of times.
  async function runPodcastPretranslate() {
    if (!activePodcast || podcastPretranslateRunning || !activePodcastCues.length) return;
    const prog = $('#podcast-translate-progress');
    podcastPretranslateRunning = true;
    podcastPretranslateStop = false;
    const podId = activePodcast.id;
    const targetLang = activePodcast.targetLang || $('#sel-podcast-lang')?.value || 'zh';
    const totalCues = activePodcastCues.length;
    let lastRefresh = 0;
    const refresh = (force) => {
      const now = Date.now();
      if (!force && now - lastRefresh < 4000) return;
      lastRefresh = now;
      renderPodcastList();
      renderPodcastDeck();
      if (podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
    };
    try {
      const CHUNK = 20;
      const curStart = Math.floor(Math.max(0, activeCueIndex) / CHUNK) * CHUNK;
      const queue = [];
      for (let s = curStart; s < totalCues; s += CHUNK) queue.push(s);
      for (let s = 0; s < curStart; s += CHUNK) queue.push(s);
      const pendingStarts = queue.filter(s => {
        for (let i = s; i < Math.min(totalCues, s + CHUNK); i++) {
          const c = activePodcastCues[i];
          if (!c || !c.translations || !c.translations[targetLang]) return true;
        }
        return false;
      });
      if (!pendingStarts.length) return;
      let modelLabel = aiModelCache.label || 'AI 模型';
      let doneCues = 0;
      const tracker = createTranslateTracker(prog, {
        kind: 'podcast-batch',
        initialText: `正在调用 AI（${modelLabel}）后台翻译整集（0 / ${totalCues} 句）…`,
        onRetry: () => runPodcastPretranslate(),
      });
      getActiveAiModelLabel().then((lbl) => {
        if (lbl && lbl !== modelLabel) {
          modelLabel = lbl;
          tracker.update(`正在调用 AI（${modelLabel}）后台翻译整集（${doneCues} / ${totalCues} 句）…`, { syncDesktop: true });
        }
      });
      let cursor = 0;
      const worker = async () => {
        while (cursor < pendingStarts.length) {
          if (podcastPretranslateStop || !activePodcast || activePodcast.id !== podId) break;
          const startIdx = pendingStarts[cursor++];
          let res = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              res = await apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/translate`, {
                method: 'POST',
                body: { targetLang, startIndex: startIdx, batchSize: CHUNK },
              });
              break;
            } catch (e) {
              if (attempt === 1) throw e;
            }
          }
          if (!res || !activePodcast || activePodcast.id !== podId) break;
          if (res.model) {
            updateCachedAiModelLabel(res.model);
            modelLabel = res.model;
          }
          activePodcast = res.podcast;
          activePodcastCues = res.cues || [];
          activePodcastVocab = res.vocabMatch;
          doneCues = totalCues - (Number(res.remaining) || 0);
          tracker.update(`正在调用 AI（${modelLabel}）后台翻译整集（${doneCues} / ${totalCues} 句）…`);
          refresh(false);
        }
      };
      try {
        await Promise.all([worker(), worker()]);
        if (!activePodcast || activePodcast.id !== podId) {
          tracker.cancel(true);
        } else {
          const doneMsg = podcastPretranslateStop
            ? `已暂停整集翻译（${doneCues} / ${totalCues} 句）`
            : `✓ 已由 ${modelLabel} 完成整集字幕翻译（${doneCues} / ${totalCues} 句）`;
          tracker.succeed(doneMsg, 3000);
          refresh(true);
        }
      } catch (innerErr) {
        const msg = (innerErr && innerErr.message) || '整集预翻译中断';
        tracker.fail(`整集字幕翻译失败：${msg}`);
        toast(msg);
      }
    } catch (err) {
      toast((err && err.message) || '整集预翻译中断');
    } finally {
      podcastPretranslateRunning = false;
      podcastPretranslateStop = false;
    }
  }

  /* ---------------- Seamless Apple Podcasts → WordPaper Handoff & Auto-Takeover ---------------- */
  const AUTO_TAKEOVER_STORAGE_KEY = 'wp:podcastAutoTakeover';
  let pendingHandoff = null;
  let handoffTimer = null;
  let handoffChecking = false;
  let podcastAudioUnlocked = false;
  let applePlayingFirstSeen = null; // { trackId, since }
  let lastAutoTakeoverKey = '';

  const SILENT_WAV_URI = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
  function primePodcastAudioUnlock() {
    if (podcastAudioUnlocked) return;
    const audio = $('#podcast-audio');
    if (!audio) return;
    if (!audio.paused) { podcastAudioUnlocked = true; return; }
    if (audio.getAttribute('src')) return;
    try {
      audio.muted = true;
      audio.setAttribute('src', SILENT_WAV_URI);
      const p = audio.play();
      const finish = (ok) => {
        if (ok) podcastAudioUnlocked = true;
        try { audio.pause(); } catch {}
        audio.muted = false;
        if (audio.getAttribute('src') === SILENT_WAV_URI) audio.removeAttribute('src');
      };
      if (p && typeof p.then === 'function') p.then(() => finish(true), () => finish(false));
      else finish(true);
    } catch {
      audio.muted = false;
    }
  }

  function autoTakeoverEnabled() {
    try {
      const raw = localStorage.getItem(AUTO_TAKEOVER_STORAGE_KEY);
      if (raw === null) return true;
      return raw !== 'false' && raw !== '0';
    } catch { return true; }
  }

  function setAutoTakeoverEnabled(enabled) {
    try { localStorage.setItem(AUTO_TAKEOVER_STORAGE_KEY, enabled ? 'true' : 'false'); } catch {}
  }

  function stopHandoff() {
    pendingHandoff = null;
    clearInterval(handoffTimer);
    handoffTimer = null;
    handoffChecking = false;
  }

  function startHandoff(trackId) {
    if (!trackId) return;
    stopHandoff();
    pendingHandoff = { trackId: String(trackId), since: Date.now() };
    handoffTimer = setInterval(checkHandoff, 1200);
    setTimeout(checkHandoff, 900);
  }

  async function checkHandoff() {
    if (!pendingHandoff || handoffChecking || appleTakeoverBusy) return;
    if (Date.now() - pendingHandoff.since > 10 * 60 * 1000) return stopHandoff();
    handoffChecking = true;
    try {
      const targetId = pendingHandoff.trackId;
      const res = await apiJson(`/api/media/podcasts/apple-now?trackId=${encodeURIComponent(targetId)}`);
      if (!pendingHandoff || pendingHandoff.trackId !== targetId) return;
      const target = res.targetEpisode || (res.episode && res.episode.trackId === targetId ? res.episode : null);
      if (!target || !target.hasTranscript) return;
      stopHandoff();
      clearInterval(pickerTtmlWatchTimer);
      pickerTtmlWatchTimer = null;
      const pickerModal = $('#media-picker-modal');
      if (pickerModal) pickerModal.hidden = true;
      try { await apiJson('/api/media/activate-app', { method: 'POST', body: {} }); } catch {}
      if (activeChannel !== 'podcast') setChannel('podcast');
      const ok = await takeOverFromApple({ trackId: targetId, auto: true });
      if (ok) toast('已自动同步官方字幕、关闭原 Apple 播客并无缝接管续播 ✓');
    } catch {
      // ignore transient poll failure
    } finally {
      handoffChecking = false;
    }
  }

  function fmtClock(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    const pad = n => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  function updatePodcastTabLiveBadge(ep, wpPlaying) {
    const tab = $('#content-channel-tabs .channel-tab[data-channel="podcast"]');
    if (!tab) return;
    const appleLive = Boolean(ep && ep.playing && !wpPlaying);
    if (!tab.dataset.baseLabel) tab.dataset.baseLabel = tab.textContent.trim() || '播客';
    tab.dataset.appleLive = String(appleLive);
    if (appleLive && activeChannel !== 'podcast') {
      tab.textContent = `${tab.dataset.baseLabel} ●`;
      tab.title = `Apple 播客正在播放《${ep.title || ''}》，点击即可自动接管`;
    } else {
      tab.textContent = tab.dataset.baseLabel;
      tab.removeAttribute('title');
    }
  }

  function renderAppleNowBar() {
    const bar = $('#apple-now-bar');
    const ep = appleNowState;
    const audio = $('#podcast-audio');
    const wpPlaying = Boolean(audio && !audio.paused && !audio.ended);
    updatePodcastTabLiveBadge(ep, wpPlaying);
    if (!bar) return;
    // Show while Apple Podcasts plays or its window is open on a recent episode; if paused, show for 15 min unless already open.
    const recent = ep && (ep.playing || ep.appRunning || (Date.now() - ep.lastPlayedAt) < 15 * 60 * 1000);
    const sameAsActive = ep && activePodcast && ep.trackId && activePodcast.trackId === ep.trackId;
    const show = Boolean(ep && recent && !wpPlaying && (ep.playing || !sameAsActive));
    bar.style.display = show ? 'flex' : 'none';
    if (!show) return;
    $('#apple-now-label').textContent = ep.playing
      ? `Apple 播客正在播放 · ${fmtClock(ep.position)}`
      : (ep.appRunning ? `Apple 播客已打开 · ${fmtClock(ep.position)}` : `Apple 播客上次听到 ${fmtClock(ep.position)}`);
    $('#apple-now-title').textContent = ep.title || '';
  }

  async function maybeAutoTakeoverPlayingApple(ep) {
    if (!ep || !ep.playing || activeChannel !== 'podcast' || pendingHandoff || appleTakeoverBusy || !autoTakeoverEnabled()) {
      if (!ep || !ep.playing) applePlayingFirstSeen = null;
      return;
    }
    const audio = $('#podcast-audio');
    const wpPlaying = Boolean(audio && !audio.paused && !audio.ended);
    if (wpPlaying) return;

    const now = Date.now();
    if (!applePlayingFirstSeen || applePlayingFirstSeen.trackId !== ep.trackId) {
      applePlayingFirstSeen = { trackId: ep.trackId, since: now };
    }
    const sessionKey = `${ep.trackId}:${ep.lastPlayedAt || 0}`;
    if (sessionKey === lastAutoTakeoverKey) return;

    // If official TTML is already cached, take over immediately; if Apple has a transcript that
    // Podcasts.app may still be downloading right after pressing Play, wait up to 6.5s so TTML finishes landing.
    const waitedMs = now - applePlayingFirstSeen.since;
    const ready = ep.hasTranscript || (!ep.hasAppleTranscript && waitedMs >= 1200) || waitedMs >= 6500;
    if (!ready) return;

    lastAutoTakeoverKey = sessionKey;
    try { await apiJson('/api/media/activate-app', { method: 'POST', body: {} }); } catch {}
    const ok = await takeOverFromApple({ trackId: ep.trackId, auto: true });
    if (ok) {
      toast(`已自动接管《${ep.title || 'Apple 播客'}》并关闭原播客 ✓`);
    }
  }

  async function pollAppleNow() {
    if (activeChannel !== 'podcast' || document.hidden || (window.Store && window.Store.isGuest && window.Store.isGuest())) return;
    try {
      const res = await apiJson('/api/media/podcasts/apple-now');
      appleNowState = res && res.episode ? res.episode : null;
    } catch {
      appleNowState = null;
    }
    renderAppleNowBar();
    await maybeAutoTakeoverPlayingApple(appleNowState);
  }

  function startAppleNowPolling() {
    if (appleNowTimer) return;
    pollAppleNow();
    appleNowTimer = setInterval(pollAppleNow, 2500);
  }

  async function takeOverFromApple(opts = {}) {
    if (appleTakeoverBusy) return false;
    if (!opts.auto) primePodcastAudioUnlock();
    appleTakeoverBusy = true;
    let ok = false;
    const btn = $('#btn-apple-takeover');
    if (btn) { btn.disabled = true; btn.textContent = '接管中…'; }
    try {
      const reqBody = {
        vocabLibrary: currentVocabLibrary(),
        targetLang: $('#sel-podcast-lang')?.value || 'zh',
      };
      const targetTrackId = String(opts.trackId || (appleNowState && appleNowState.trackId) || '').trim();
      if (targetTrackId) reqBody.trackId = targetTrackId;

      const res = await apiJson('/api/media/podcasts/apple-takeover', {
        method: 'POST',
        body: reqBody,
      });
      if (res.permissionRequired) { toast('需要「完全磁盘访问权限」才能接管 Apple 播客'); return false; }

      const startAt = Math.max(0, Number(res.startAt) || 0);
      await loadPodcasts();
      await selectPodcast(res.podcastId);

      if (activePodcastCues.length && startAt > 0) {
        const preIdx = findPodcastCueIndexAt(startAt);
        if (preIdx >= 0) {
          activeCueIndex = preIdx;
          highlightActiveCue(true);
          notifyWallpaperUpdate(false);
        }
      }

      const audio = $('#podcast-audio');
      if (audio && activePodcast && activePodcast.hasAudio) {
        const go = () => {
          try { if (startAt > 0) audio.currentTime = startAt; } catch {}
          onPodcastTimeUpdate();
          const playPromise = audio.play();
          if (playPromise && typeof playPromise.then === 'function') {
            playPromise.then(() => {
              podcastAudioUnlocked = true;
            }).catch(() => {
              syncPodcastLiveDesktop({ forceFull: true, activeOverride: true });
              ensureUpcomingPodcastTranslations();
              toast('已关闭原 Apple 播客并定位到续播位置，点一下播放键即可开听');
            });
          }
        };
        if (audio.readyState >= 1) go();
        else audio.addEventListener('loadedmetadata', go, { once: true });
      } else if (activePodcast) {
        syncPodcastLiveDesktop({ forceFull: true, activeOverride: true });
        ensureUpcomingPodcastTranslations();
      }
      appleNowState = null;
      applePlayingFirstSeen = null;
      renderAppleNowBar();
      ok = true;
    } catch (err) {
      toast(err.message || '接管失败');
    } finally {
      appleTakeoverBusy = false;
      if (btn) { btn.disabled = false; btn.textContent = '在这里继续听'; }
    }
    return ok;
  }

  function notifyCompanionState(up) {
    const next = Boolean(up) && !(window.Store && window.Store.isGuest && window.Store.isGuest());
    if (next === companionReady && (next ? Boolean(desktopSse || desktopSseTimer) : !desktopSse)) return;
    companionReady = next;
    clearTimeout(desktopSseTimer);
    desktopSseTimer = 0;
    if (!companionReady) {
      if (desktopSse) {
        try { desktopSse.close(); } catch {}
        desktopSse = null;
      }
      return;
    }
    if (activeChannel === 'novel' || activeChannel === 'podcast' || podcastLiveActive) {
      seedPodcastActionSeq();
      connectDesktopLiveEvents();
    }
  }

  function init(bridge) {
    appBridge = bridge;
    bindEvents();
    bindGlobalDropZone();
    syncPodcastPrefsUI();
    updatePodcastAdBar();
    if (bridge && bridge.isCompanionUp && bridge.isCompanionUp()) {
      notifyCompanionState(true);
    }
    $('#btn-apple-takeover')?.addEventListener('click', () => takeOverFromApple({ auto: false }));
    const autoTakeoverChk = $('#chk-podcast-auto-takeover');
    if (autoTakeoverChk) {
      autoTakeoverChk.checked = autoTakeoverEnabled();
      autoTakeoverChk.addEventListener('change', () => {
        setAutoTakeoverEnabled(autoTakeoverChk.checked);
        if (autoTakeoverChk.checked) pollAppleNow();
      });
    }
    const autoChk = $('#chk-podcast-auto-pretranslate');
    if (autoChk) {
      autoChk.checked = autoPretranslateEnabled();
      autoChk.addEventListener('change', () => {
        try { window.Store && window.Store.write(AUTO_PRETRANSLATE_KEY, autoChk.checked); } catch {}
        if (autoChk.checked) maybeAutoPretranslate();
        else podcastPretranslateStop = true;
      });
    }
    const podAudio = $('#podcast-audio');
    podAudio?.addEventListener('play', () => { podcastAudioUnlocked = true; renderAppleNowBar(); applyKaraoke(); });
    podAudio?.addEventListener('pause', () => { renderAppleNowBar(); applyKaraoke(); });
    window.addEventListener('wordpaper:model-updated', () => {
      aiModelCache.label = '';
      aiModelCache.at = 0;
    });
    window.addEventListener('wordpaper:state-applied', (ev) => {
      const keys = ev && ev.detail && Array.isArray(ev.detail.keys) ? ev.detail.keys : [];
      if (!keys.includes('settings')) return;
      syncPodcastPrefsUI();
      if (activePodcast) {
        renderPodcastDeck();
        syncCurrentCueToPatrick(false);
      }
      if (activeNovel && activeNovelPage) renderNovelDeck();
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) pollAppleNow(); });
    window.addEventListener('focus', () => { pollAppleNow(); });
    startAppleNowPolling();
  }

  window.MediaChannels = {
    init,
    setChannel,
    getActiveChannel: () => activeChannel,
    getWallpaperState,
    getTranslateStatus: () => ({ ...activeTranslateState }),
    resolveCueDisplay,
    handleRemoteNovelEvent,
    openVocabModal,
    openNovelNotesModal,
    turnNovelPage,
    syncLiveTheme,
    notifyCompanionState,
    onLibraryChanged,
    onLearningStateChanged,
    filterVocabMatches,
  };
})();
