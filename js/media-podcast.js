/* media-podcast.js — Podcast player, delegated karaoke subtitles,
 * ShazamKit dynamic ad skipping & Apple Podcasts seamless takeover for WordPaper. */
(function () {
  'use strict';

  const M = window.__WordPaperMedia;
  const S = M.state;
  const { $, $$ } = M;

  let lastPatrickCueKey = '';
  let podcastAutoTransBusy = false;
  let appleTtmlWatchTimer = null;
  let podcastAlignedOnce = false;
  let podcastAdSkipNoticeTimer = null;
  let upcomingAdBreak = null;
  let upcomingAdSkipTimer = null;
  let podcastAdScanBusy = false;
  let podcastLastAdScanAt = 0;
  let podcastLastAdScanPos = -1;
  let podcastLastAutoSkipFailAt = 0;
  let podcastLastAutoSkipFailPos = -1;
  let recentSkippedAdWindows = [];
  let suppressedAdWindows = [];
  let programmaticSeekUntil = 0;
  let podcastAlignBusy = false;
  let podcastAlignQueued = false;
  let podcastLastAlignAt = 0;
  let podcastVocabRematchBusy = false;
  let appleNowTimer = null;
  let appleNowState = null;
  let appleTakeoverBusy = false;
  let lastLiveHeartbeatAt = 0;
  let lastLiveThemeSig = '';
  let lastPodcastActionSeq = 0;
  let podcastActionPollTimer = null;
  let podcastAutoTransBackoffUntil = 0;

  async function rematchActivePodcastVocab(lib, { silent = true } = {}) {
    if (!S.activePodcast || !S.activePodcastCues.length || podcastVocabRematchBusy) return false;
    const podId = S.activePodcast.id;
    const targetLib = lib || M.currentVocabLibrary();
    podcastVocabRematchBusy = true;
    try {
      const res = await M.apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/match-vocab`, {
        method: 'POST',
        body: { vocabLibrary: targetLib },
      });
      if (!S.activePodcast || S.activePodcast.id !== podId) return false;
      if (res && res.podcast) S.activePodcast = res.podcast;
      if (res && res.vocabMatch) S.activePodcastVocab = res.vocabMatch;
      const listIdx = S.podcastList.findIndex(x => x && x.id === podId);
      if (listIdx >= 0 && res && res.podcast) S.podcastList[listIdx] = res.podcast;
      if (S.currentVocabModalData && S.currentVocabModalData.sourceTitle === S.activePodcast.title) {
        S.currentVocabModalData.vocabMatch = S.activePodcastVocab;
      }
      renderPodcastList();
      M.applyPodcastVocabPrefsChange({ refreshModal: true });
      return true;
    } catch (err) {
      if (!silent) M.toast(err.message || '重新匹配词书失败');
      return false;
    } finally {
      podcastVocabRematchBusy = false;
    }
  }


  /* ---------------- PODCASTS ---------------- */
  async function loadPodcasts() {
    try {
      const data = await M.apiJson('/api/media/podcasts');
      S.podcastList = data.podcasts || [];
      renderPodcastList();
      if (!S.activePodcast && S.podcastList.length) {
        await selectPodcast(S.podcastList[0].id);
      }
    } catch (err) {
      M.toast(err.message || '无法加载播客列表');
    }
  }

  function renderPodcastList() {
    const box = $('#podcast-list');
    if (!box) return;
    box.innerHTML = '';
    if (!S.podcastList.length) {
      box.innerHTML = '<div class="muted">还没有播客，点击上方「Apple 播客」扫描本机缓存或导入本地音频/字幕～</div>';
      const deck = $('#podcast-player-deck');
      if (deck) deck.hidden = true;
      return;
    }
    S.podcastList.forEach(item => {
      const row = document.createElement('div');
      row.className = 'media-item' + (S.activePodcast && S.activePodcast.id === item.id ? ' on' : '');
      const body = document.createElement('div');
      body.className = 'media-item-body';
      body.innerHTML = `
        <span class="media-item-title">${M.escapeHtml(item.title)}</span>
        <span class="media-item-meta">${M.escapeHtml(item.showTitle)} · ${item.cueCount} 句字幕 · 命中 ${item.vocabSummary?.uniqueCount || 0} 词</span>
      `;
      row.addEventListener('click', () => selectPodcast(item.id));
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'rem-del'; del.textContent = '×'; del.title = '移除';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        await M.apiJson(`/api/media/podcasts/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        if (S.activePodcast && S.activePodcast.id === item.id) {
          S.activePodcast = null; S.activePodcastCues = []; S.activePodcastVocab = null;
          resetPodcastPlaybackState();
          updatePodcastSyncBadge();
          const audio = $('#podcast-audio'); if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load(); }
          if (S.podcastLiveActive) stopPodcastLiveDesktop();
        }
        await loadPodcasts();
        M.toast(`已移除《${item.title}》`);
      });
      row.append(body, del);
      box.appendChild(row);
    });
  }

  async function selectPodcast(id) {
    try {
      const data = await M.apiJson(`/api/media/podcasts/${encodeURIComponent(id)}`);
      S.activePodcast = data.podcast;
      S.activePodcastCues = data.cues || [];
      S.activePodcastVocab = data.vocabMatch;
      S.activeCueIndex = S.activePodcastCues.length ? 0 : -1;
      lastPatrickCueKey = '';
      resetPodcastPlaybackState();
      M.syncPodcastPrefsUI();
      updatePodcastSyncBadge();
      renderPodcastList();
      renderPodcastDeck();
      const audio = $('#podcast-audio');
      if (audio) {
        if (S.activePodcast.hasAudio) {
          const nextSrc = `/api/media/podcasts/${encodeURIComponent(S.activePodcast.id)}/audio`;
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
      M.notifyWallpaperUpdate(false);
      if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
      stopAppleTtmlWatcher();
      S.lastPodcastSyncMeta = null;
      // Upgrade cached pre-v2.7.5 vocabMatch missing isBasic or stale library silently
      if (S.activePodcastCues.length && (S.activePodcast.vocabLibrary !== M.currentVocabLibrary() || M.needsBasicWordAnnotation(S.activePodcastVocab))) {
        rematchActivePodcastVocab(M.currentVocabLibrary(), { silent: true });
      }
      // No subtitles yet: read Apple Podcasts' own transcript automatically, and keep watching
      // for it (it appears as soon as the episode is opened in Apple Podcasts).
      if (S.activePodcastCues.length) maybeAutoPretranslate();
      if (!S.activePodcastCues.length) {
        syncActivePodcastAppleTtml({ silent: true }).then((ok) => {
          if (ok || !S.activePodcast || S.activePodcast.id !== id) return;
          renderPodcastDeck();
          const meta = S.lastPodcastSyncMeta;
          if (meta && meta.id === id && !meta.permissionRequired && meta.appleEpisodeUrl) startAppleTtmlWatcher(id);
        });
      }
    } catch (err) {
      M.toast(err.message || '打开播客失败');
    }
  }

  function renderPodcastDeck() {
    const deck = $('#podcast-player-deck');
    if (!deck) return;
    if (!S.activePodcast) { deck.hidden = true; updatePodcastAdBar(); return; }
    deck.hidden = false;
    M.syncPodcastPrefsUI();
    updatePodcastAdBar();
    $('#podcast-active-title').textContent = S.activePodcast.title;
    const prefs = M.getPodcastPrefs();
    const filteredVocab = M.getFilteredPodcastVocab(prefs);
    S.lastPodcastVocabFilterSig = M.computePodcastVocabFilterSig(prefs, filteredVocab);
    M.updatePodcastVocabHitsButton(filteredVocab);
    $('#sel-podcast-mode').value = S.activePodcast.displayMode || 'bilingual';
    $('#sel-podcast-lang').value = S.activePodcast.targetLang || 'zh';

    const list = $('#podcast-cue-list');
    bindPodcastCueListDelegation(list);
    const prevPodId = list.dataset.renderedPodId || '';
    const prevScrollTop = prevPodId === S.activePodcast.id ? list.scrollTop : 0;
    list.dataset.renderedPodId = S.activePodcast.id;
    activeCueEl = null;
    podcastCueEls = [];
    list.innerHTML = '';
    if (!S.activePodcastCues.length) {
      const meta = (S.lastPodcastSyncMeta && S.lastPodcastSyncMeta.id === S.activePodcast.id) ? S.lastPodcastSyncMeta : null;
      const appleUrl = (meta && meta.appleEpisodeUrl) || S.activePodcast.appleEpisodeUrl || '';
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
          await M.apiJson('/api/media/open-apple-podcast', { method: 'POST', body: { url: appleUrl } });
          startAppleTtmlWatcher(S.activePodcast.id);
          startHandoff(S.activePodcast.trackId);
          M.toast('已在 Apple 播客打开：字幕就绪后会自动关闭原播客并在 WordPaper 接管续播 ✓');
        } catch (err) { M.toast(err.message || '打开 Apple 播客失败'); }
      });
      $('#btn-podcast-fix-perm', list)?.addEventListener('click', async () => {
        try {
          await M.apiJson('/api/media/podcasts/open-fda-settings', { method: 'POST', body: {} });
          M.toast('已打开「完全磁盘访问权限」：若开关已开仍无权限，请关开一次开关后按 ⌘Q 重启 WordPaper');
        } catch {
          try {
            await M.apiJson('/api/media/open-privacy', { method: 'POST', body: {} });
            M.toast('已打开「完全磁盘访问权限」：若开关已开仍无权限，请关开一次开关后按 ⌘Q 重启 WordPaper');
          } catch (err) { M.toast(err.message || '打开设置失败'); }
        }
      });
      $('#btn-podcast-whisper-fallback', list)?.addEventListener('click', () => runOptionalWhisperFallback());
      return;
    }
    const hitSet = M.buildHitSet(filteredVocab);
    const frag = document.createDocumentFragment();
    const delegatedOpts = { delegated: true };
    S.activePodcastCues.forEach((cue, idx) => {
      const el = document.createElement('div');
      el.className = 'podcast-cue' + (idx === S.activeCueIndex ? ' active' : '');
      el.dataset.cueIndex = String(idx);
      el.style.contentVisibility = 'auto';
      el.style.containIntrinsicSize = '0 56px';
      const ts = document.createElement('div');
      ts.className = 'podcast-cue-ts';
      ts.textContent = M.fmtTime(cue.startSec);
      const lines = M.resolveCueDisplay(cue, S.activePodcast, prefs.bilingualOrder);
      const hasKara = Boolean(cue.words && cue.words.length);
      const main = (lines.origSlot === 'primary' && hasKara)
        ? renderKaraokeParagraph(cue.words, hitSet, cue.text)
        : M.renderInteractiveParagraph(lines.primary, hitSet, lines.origSlot === 'primary' ? cue.text : lines.primary, null, delegatedOpts);
      el.append(ts, main);
      if (lines.secondary) {
        let sub;
        if (lines.origSlot === 'secondary' && hasKara) {
          sub = renderKaraokeParagraph(cue.words, hitSet, cue.text);
          sub.classList.add('podcast-cue-sub');
        } else {
          sub = M.renderInteractiveParagraph(lines.secondary, hitSet, lines.origSlot === 'secondary' ? cue.text : lines.secondary, null, delegatedOpts);
          sub.className = 'podcast-cue-sub';
        }
        el.appendChild(sub);
      }
      if (idx === S.activeCueIndex) activeCueEl = el;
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
        const cue = cueIdx >= 0 ? S.activePodcastCues[cueIdx] : null;
        const ctx = (wordEl.parentElement && wordEl.parentElement.textContent) || (cue && cue.text) || '';
        M.lookupWord(wordEl.dataset.lookupWord, ctx);
        return;
      }
      const cueEl = target && target.closest ? target.closest('.podcast-cue[data-cue-index]') : null;
      if (!cueEl || !list.contains(cueEl)) return;
      const idx = Number(cueEl.dataset.cueIndex);
      const cue = S.activePodcastCues[idx];
      if (!cue) return;
      S.activeCueIndex = idx;
      highlightActiveCue(true);
      const audio = $('#podcast-audio');
      if (audio && S.activePodcast && S.activePodcast.hasAudio) {
        audio.currentTime = Math.max(0, cue.startSec - S.podcastSyncOffset);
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
    if (!audio || !S.activePodcast || !list) return;
    const cue = S.activePodcastCues[S.activeCueIndex];
    const cueEl = (podcastCueEls[S.activeCueIndex] && podcastCueEls[S.activeCueIndex].isConnected)
      ? podcastCueEls[S.activeCueIndex]
      : list.querySelector(`.podcast-cue[data-cue-index="${S.activeCueIndex}"]`);
    const line = cueEl ? cueEl.querySelector('.kara-line') : null;
    if (!cue || !cue.words || !line) return;
    const t = (Number(audio.currentTime) || 0) + (Number(S.podcastSyncOffset) || 0);
    const wi = S.podcastAdBreak ? -1 : findWordIndex(cue.words, t);
    const key = `${S.activeCueIndex}:${wi}`;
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
    const cur = (podcastCueEls[S.activeCueIndex] && podcastCueEls[S.activeCueIndex].isConnected)
      ? podcastCueEls[S.activeCueIndex]
      : list.querySelector(`.podcast-cue[data-cue-index="${S.activeCueIndex}"]`);
    activeCueEl = cur || null;
    if (cur) {
      cur.classList.add('active');
      if (scrollIntoView) cur.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }


  function updateLiveDesktopButtonUI() {
    const btn = $('#btn-podcast-wallpaper');
    if (!btn) return;
    if (S.podcastLiveActive) {
      M.setButtonLabel(btn, '退出实时桌面态');
      btn.classList.remove('primary');
      btn.classList.add('soft');
    } else {
      M.setButtonLabel(btn, '开启实时桌面壁纸');
      btn.classList.remove('soft');
      btn.classList.add('primary');
    }
  }


  async function seedPodcastActionSeq() {
    if (!M.isCompanionOnline()) return;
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
      if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
    } else if (d.action === 'skip-ad') {
      skipCurrentAdBreak({ auto: false });
    } else if (d.action === 'exit') {
      S.podcastLiveActive = false;
      updateLiveDesktopButtonUI();
      if (audio && !audio.paused) audio.pause();
    }
  }

  function startPodcastActionPoller() {
    if (podcastActionPollTimer) return;
    podcastActionPollTimer = setInterval(async () => {
      if (!S.podcastLiveActive) return;
      try {
        const r = await fetch('desktop-live-podcast-action.json', { cache: 'no-store' });
        if (!r.ok) return;
        handlePodcastActionEvent(await r.json());
      } catch {}
    }, 750);
  }


  async function syncPodcastLiveDesktop(opts = {}) {
    if (!S.activePodcast) return;
    const desktopWallpaper = $('#chk-podcast-live-wallpaper') ? $('#chk-podcast-live-wallpaper').checked : true;
    const patrickMode = $('#chk-podcast-patrick') ? $('#chk-podcast-patrick').checked : true;
    const wantActive = opts.activeOverride !== undefined ? Boolean(opts.activeOverride) : S.podcastLiveActive;
    if (!wantActive || (!desktopWallpaper && !patrickMode)) {
      await stopPodcastLiveDesktop();
      return;
    }
    S.podcastLiveActive = true;
    M.connectDesktopLiveEvents();
    updateLiveDesktopButtonUI();
    startPodcastActionPoller();
    const audio = $('#podcast-audio');
    const style = (S.appBridge && S.appBridge.getWallpaperStyle && S.appBridge.getWallpaperStyle()) || {};
    const prefs = M.getPodcastPrefs();
    const filteredVocab = M.getFilteredPodcastVocab(prefs);
    const vocabFilterLabel = M.buildVocabFilterLabel(prefs);
    const body = {
      active: true,
      channel: 'podcast',
      desktopWallpaper,
      patrickMode,
      podcastId: S.activePodcast.id,
      title: S.activePodcast.title,
      showTitle: S.activePodcast.showTitle,
      playing: Boolean(audio && !audio.paused && !audio.ended),
      currentTime: audio ? (Number(audio.currentTime) || 0) : 0,
      timeOffset: Number(S.podcastSyncOffset) || 0,
      adBreak: Boolean(S.podcastAdBreak),
      adSkipping: Boolean(S.podcastAdSkipping),
      adSkipNotice: String(S.podcastAdSkipNotice || ''),
      translating: Boolean(S.activeTranslateState.active),
      translateStatus: S.activeTranslateState.active ? S.activeTranslateState.status : '',
      showVocabPanel: Boolean(prefs.showVocabPanel),
      vocabPanelPosition: prefs.vocabPanelPosition,
      vocabFilterLabel,
      durationSec: Math.max(Number(audio && audio.duration) || 0, Number(S.activePodcast.durationSec) || 0),
      playbackRate: audio ? (Number(audio.playbackRate) || 1) : 1,
      displayMode: S.activePodcast.displayMode || 'bilingual',
      bilingualOrder: prefs.bilingualOrder,
      targetLang: S.activePodcast.targetLang || 'zh',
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
        ? M.buildLiveVocabPayload(filteredVocab)
        : { vocabDict: {}, vocabOrder: [] };
      body.cues = S.activePodcastCues;
      body.vocabDict = vocabDict;
      body.vocabOrder = vocabOrder;
    }
    lastLiveHeartbeatAt = Date.now();
    lastLiveThemeSig = JSON.stringify([body.theme && body.theme.name, body.bgPattern, (body.bgImage || '').length, body.fontScale, body.layoutOffsetX, body.layoutOffsetY]);
    try {
      const r = await fetch('desktop-live-podcast.php', {
        method: 'POST',
        headers: M.csrfHeaders(true),
        body: JSON.stringify(body),
      });
      if (r.ok) {
        const rj = await r.json().catch(() => null);
        if (rj && rj.pendingAction) handlePodcastActionEvent(rj.pendingAction);
      }
    } catch {}
  }

  async function stopPodcastLiveDesktop() {
    S.podcastLiveActive = false;
    updateLiveDesktopButtonUI();
    try {
      const r = await fetch('desktop-live-podcast.php', {
        method: 'POST',
        headers: M.csrfHeaders(true),
        body: JSON.stringify({ active: false }),
      });
      await r.text();
    } catch {}
  }

  /* Rolling just-in-time auto-translation: while playing or seeking anywhere in the episode,
   * silently translate the upcoming 25 cues ahead so desktop wallpaper & Patrick NEVER run dry! */
  async function ensureUpcomingPodcastTranslations({ forceRetry = false } = {}) {
    if (!S.activePodcast || !S.activePodcastCues.length) return;
    if (S.podcastPretranslateRunning || podcastAutoTransBusy) return;
    if (!forceRetry && Date.now() < podcastAutoTransBackoffUntil) return;
    const mode = S.activePodcast.displayMode || 'bilingual';
    if (mode === 'original') return;
    const targetLang = S.activePodcast.targetLang || $('#sel-podcast-lang')?.value || 'zh';
    const cur = Math.max(0, S.activeCueIndex);
    const lookEnd = Math.min(S.activePodcastCues.length, cur + 32);
    let firstMissing = -1;
    for (let i = cur; i < lookEnd; i++) {
      const c = S.activePodcastCues[i];
      if (!c.translations || !c.translations[targetLang]) { firstMissing = i; break; }
    }
    if (firstMissing < 0) return;
    podcastAutoTransBusy = true;
    const podId = S.activePodcast.id;
    const prog = $('#podcast-translate-progress');
    let modelLabel = S.aiModelCache.label || 'AI 模型';
    const tracker = (!S.podcastPretranslateRunning)
      ? M.createTranslateTracker(prog, {
          kind: 'podcast',
          initialText: `正在调用 AI（${modelLabel}）翻译第 ${firstMissing + 1} 句附近字幕…`,
          onRetry: () => {
            podcastAutoTransBackoffUntil = 0;
            ensureUpcomingPodcastTranslations({ forceRetry: true });
          },
        })
      : null;
    if (tracker) {
      M.getActiveAiModelLabel().then((lbl) => {
        if (lbl && lbl !== modelLabel) {
          modelLabel = lbl;
          tracker.update(`正在调用 AI（${modelLabel}）翻译第 ${firstMissing + 1} 句附近字幕…`, { syncDesktop: true });
        }
      });
    }
    try {
      const res = await M.apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/translate`, {
        method: 'POST',
        body: { targetLang, startIndex: firstMissing, batchSize: 25 },
      });
      if (res && res.model) {
        M.updateCachedAiModelLabel(res.model);
        modelLabel = res.model;
      }
      if (!S.activePodcast || S.activePodcast.id !== podId) {
        if (tracker) tracker.cancel(true);
        return;
      }
      podcastAutoTransBackoffUntil = 0;
      S.activePodcast = res.podcast;
      S.activePodcastCues = res.cues || [];
      S.activePodcastVocab = res.vocabMatch;
      renderPodcastList();
      renderPodcastDeck();
      const doneCount = S.activePodcastCues.length - (Number(res.remaining) || 0);
      if (tracker && !S.podcastPretranslateRunning) {
        tracker.succeed(`✓ 已由 ${modelLabel} 自动翻译至第 ${Math.min(S.activePodcastCues.length, firstMissing + 25)} 句（共 ${doneCount} / ${S.activePodcastCues.length} 句）`, 3200);
      }
      if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
    } catch (err) {
      podcastAutoTransBackoffUntil = Date.now() + 15000;
      const msg = (err && err.message) || '网络或模型响应异常';
      if (tracker && !S.podcastPretranslateRunning) {
        tracker.fail(`字幕翻译失败：${msg}`);
      }
    } finally {
      podcastAutoTransBusy = false;
    }
  }

  function syncLiveTheme() {
    if (!S.podcastLiveActive || !S.activePodcast) return;
    const style = (S.appBridge && S.appBridge.getWallpaperStyle && S.appBridge.getWallpaperStyle()) || {};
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
      if (ticks > 150 || !S.activePodcast || S.activePodcast.id !== podId || S.activePodcastCues.length > 0) {
        stopAppleTtmlWatcher();
        return;
      }
      const ok = await syncActivePodcastAppleTtml({ silent: true });
      if (ok) stopAppleTtmlWatcher();
    }, 1800);
  }

  async function syncActivePodcastAppleTtml({ silent = false } = {}) {
    if (!S.activePodcast) return false;
    const podId = S.activePodcast.id;
    const btn = $('#btn-podcast-sync-apple');
    const oldTxt = btn ? btn.textContent : '';
    if (!silent && btn) { btn.disabled = true; btn.textContent = '同步中…'; }
    try {
      const res = await M.apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/sync-apple-ttml`, { method: 'POST', body: {} });
      if (!S.activePodcast || S.activePodcast.id !== podId) return false;
      if (res.ok && Array.isArray(res.cues) && res.cues.length) {
        stopAppleTtmlWatcher();
        S.lastPodcastSyncMeta = null;
        S.activePodcast = res.podcast;
        S.activePodcastCues = res.cues;
        S.activePodcastVocab = res.vocabMatch;
        S.activeCueIndex = 0;
        podcastAlignedOnce = false;
        S.podcastAdBreak = false;
        upcomingAdBreak = null;
        clearUpcomingAdTrigger();
        podcastLastAdScanAt = 0;
        podcastLastAdScanPos = -1;
        renderPodcastList();
        renderPodcastDeck();
        onPodcastTimeUpdate();
        if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
        alignActivePodcast({ force: true, silent: true });
        ensureUpcomingPodcastTranslations();
        maybeAutoPretranslate();
        const srcLabel = res.source === 'rss-transcript' ? 'RSS 官方字幕' : 'Apple 播客官方字幕';
        M.toast(`已抓到 ${srcLabel}（${res.cues.length} 句）并开始自动对齐与翻译 ✓`);
        return true;
      }
      S.lastPodcastSyncMeta = {
        id: podId,
        permissionRequired: Boolean(res.permissionRequired),
        appleEpisodeUrl: res.appleEpisodeUrl || '',
        hasAppleTranscript: Boolean(res.hasAppleTranscript),
        whisperAvailable: Boolean(res.whisperAvailable),
      };
      if (!silent) {
        renderPodcastDeck();
        M.toast(res.error || '暂未在本机 Apple 播客缓存中找到该集官方字幕');
      }
      return false;
    } catch (err) {
      if (!silent) M.toast(err.message || '同步官方字幕失败');
      return false;
    } finally {
      if (!silent && btn) { btn.disabled = false; btn.textContent = oldTxt || '抓 Apple 字幕'; }
    }
  }

  async function runOptionalWhisperFallback() {
    if (!S.activePodcast) return;
    const podId = S.activePodcast.id;
    const prog = $('#podcast-translate-progress');
    if (prog) { prog.hidden = false; prog.textContent = '正在用本机 Whisper 兜底识别前 3 分钟字幕…'; }
    try {
      const audio = $('#podcast-audio');
      const res = await M.apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/whisper-fallback`, {
        method: 'POST',
        body: { startSec: audio ? Math.floor(audio.currentTime || 0) : 0 },
      });
      if (!S.activePodcast || S.activePodcast.id !== podId) return;
      S.activePodcast = res.podcast;
      S.activePodcastCues = res.cues || [];
      S.activePodcastVocab = res.vocabMatch;
      S.activeCueIndex = S.activePodcastCues.length ? 0 : -1;
      renderPodcastList();
      renderPodcastDeck();
      if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
      ensureUpcomingPodcastTranslations();
      M.toast(`已完成本机 Whisper 兜底识别（${S.activePodcastCues.length} 句）`);
    } catch (err) {
      M.toast(err.message || '兜底识别失败');
    } finally {
      if (prog && !S.podcastPretranslateRunning) setTimeout(() => { prog.hidden = true; }, 2500);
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
    S.podcastSyncOffset = 0;
    podcastAlignedOnce = false;
    S.podcastAdBreak = false;
    S.podcastAdSkipping = false;
    S.podcastAdSkipNotice = '';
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
    S.lastPodcastVocabFilterSig = '';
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
    S.podcastAdSkipNotice = String(msg || '');
    updatePodcastAdBar();
    if (S.podcastAdSkipNotice) {
      podcastAdSkipNoticeTimer = setTimeout(() => {
        podcastAdSkipNoticeTimer = null;
        S.podcastAdSkipNotice = '';
        updatePodcastAdBar();
        if (S.activeChannel === 'podcast') M.notifyWallpaperUpdate(false);
        if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
      }, 4500);
    }
  }

  function updatePodcastAdBar() {
    const bar = $('#podcast-ad-bar');
    const lbl = $('#podcast-ad-label');
    const btn = $('#btn-podcast-skip-ad');
    if (!bar) return;
    if (!S.activePodcast) {
      bar.hidden = true;
      return;
    }
    if (S.podcastAdSkipping) {
      bar.hidden = false;
      if (lbl) lbl.innerHTML = '<img class="wp-ic" src="assets/icons/feat-ad-skip.png" alt="" aria-hidden="true"><span>正在精准定位广告终点并无缝衔接…</span>';
      if (btn) { btn.hidden = false; btn.disabled = true; M.setButtonLabel(btn, '跳过中…'); }
      return;
    }
    if (S.podcastAdBreak) {
      const audio = $('#podcast-audio');
      const suppressed = audio && isTimeSuppressedForAutoSkip(audio.currentTime);
      bar.hidden = false;
      if (lbl) {
        lbl.textContent = suppressed
          ? '动态插播广告中 · 已暂停本段自动跳过，可手动跳回正片'
          : '动态插播广告中 · 可一键跳回正片';
      }
      if (btn) { btn.hidden = false; btn.disabled = false; M.setButtonLabel(btn, '跳过广告'); }
      return;
    }
    if (S.podcastAdSkipNotice) {
      bar.hidden = false;
      if (lbl) lbl.textContent = S.podcastAdSkipNotice;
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
      } else if (S.podcastAdSkipping) {
        el.textContent = '跳过广告中…';
      } else if (S.podcastAdBreak) {
        el.textContent = '动态广告中';
      } else {
        const off = Number(S.podcastSyncOffset) || 0;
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
    if (!audio || !S.activePodcast) return false;
    const podId = S.activePodcast.id;
    const curTime = Math.max(0, Number(audio.currentTime) || 0);
    const dur = Math.max(Number(audio.duration) || 0, Number(S.activePodcast.durationSec) || 0);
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
    S.podcastAdSkipping = true;
    updatePodcastSyncBadge();
    M.notifyWallpaperUpdate(false);
    if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });

    try {
      if (wasPlaying && origVol > 0.02) {
        await rampAudioVolume(audio, origVol, 0.02, 60);
      }
      if (!S.activePodcast || S.activePodcast.id !== podId) return false;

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
      if (!S.activePodcast || S.activePodcast.id !== podId) return false;

      if (typeof offsetAfter === 'number' && Number.isFinite(offsetAfter)) {
        S.podcastSyncOffset = offsetAfter;
        podcastAlignedOnce = true;
      }
      S.podcastAdBreak = false;
      podcastLastAlignAt = Date.now();
      podcastLastAdScanAt = Date.now() - 15000;
      podcastLastAdScanPos = clampedEnd;
      recordSkippedAdWindow(recStart, clampedEnd);

      const ttmlNow = Math.max(0, clampedEnd + (Number(S.podcastSyncOffset) || 0));
      if (S.activePodcastCues.length) {
        const nextIdx = findPodcastCueIndexAt(ttmlNow);
        if (nextIdx >= 0) {
          S.activeCueIndex = nextIdx;
          highlightActiveCue(true);
        }
      }
      applyKaraoke();
      ensureUpcomingPodcastTranslations();

      if (wasPlaying && origVol > 0.02) {
        await rampAudioVolume(audio, 0.02, origVol, 80);
      }

      const durLabel = M.fmtTime(Math.max(1, Math.round(actualSkipped)));
      const notice = preRoll
        ? `已无缝跳过 ${durLabel} 片头广告`
        : `已无缝跳过 ${durLabel} 动态广告`;
      showAdSkipNotice(notice);
      M.toast(notice);
      return true;
    } finally {
      try { audio.volume = origVol; } catch {}
      S.podcastAdSkipping = false;
      updatePodcastSyncBadge();
      M.notifyWallpaperUpdate(false);
      if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
    }
  }

  function scheduleUpcomingAdTrigger() {
    clearUpcomingAdTrigger();
    if (!upcomingAdBreak || !S.activePodcast || upcomingAdBreak.podcastId !== S.activePodcast.id) return;
    if (S.podcastAdSkipping || !M.getPodcastPrefs().autoSkipAd) return;
    const audio = $('#podcast-audio');
    if (!audio || audio.paused || audio.ended) return;
    const curTime = Math.max(0, Number(audio.currentTime) || 0);
    const remainSec = (upcomingAdBreak.adStart - 0.18) - curTime;
    if (remainSec <= 0 || remainSec > 4.0) return;
    const rate = Math.max(0.5, Number(audio.playbackRate) || 1);
    const delayMs = Math.max(12, Math.round((remainSec / rate) * 1000));
    const targetPodId = S.activePodcast.id;
    upcomingAdSkipTimer = setTimeout(() => {
      upcomingAdSkipTimer = null;
      if (!upcomingAdBreak || !S.activePodcast || S.activePodcast.id !== targetPodId) return;
      if (S.podcastAdSkipping || !M.getPodcastPrefs().autoSkipAd) return;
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
    if (!S.activePodcast || !S.activePodcast.hasAudio || !S.activePodcast.hasShazamSig) return;
    if (!podcastAlignedOnce || S.podcastAdBreak || S.podcastAdSkipping || podcastAdScanBusy || upcomingAdBreak) return;
    if (!M.getPodcastPrefs().autoSkipAd) return;
    const audio = $('#podcast-audio');
    if (!audio || audio.paused || audio.ended) return;
    const podId = S.activePodcast.id;
    const audioTime = Math.max(0, Number(audio.currentTime) || 0);
    const durationSec = Math.max(Number(audio.duration) || 0, Number(S.activePodcast.durationSec) || 0);
    if (durationSec > 20 && audioTime + 15 >= durationSec) return;

    podcastAdScanBusy = true;
    podcastLastAdScanAt = Date.now();
    podcastLastAdScanPos = audioTime;
    try {
      const res = await M.apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/scan-ad`, {
        method: 'POST',
        body: {
          audioTime,
          durationSec,
          currentOffset: Number(S.podcastSyncOffset) || 0,
          lookaheadSec: 35,
        },
      });
      if (!S.activePodcast || S.activePodcast.id !== podId) return;
      if (S.podcastAdSkipping || S.podcastAdBreak || !M.getPodcastPrefs().autoSkipAd) return;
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
            offsetBefore: Number.isFinite(Number(res.offsetBefore)) ? Number(res.offsetBefore) : S.podcastSyncOffset,
            offsetAfter: Number.isFinite(Number(res.offsetAfter)) ? Number(res.offsetAfter) : S.podcastSyncOffset,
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
    if (!S.activePodcast || !S.activePodcast.hasAudio || S.podcastAdSkipping) return false;
    const audio = $('#podcast-audio');
    if (!audio) return false;
    const podId = S.activePodcast.id;
    const curTime = Math.max(0, Number(audio.currentTime) || 0);
    if (auto && isTimeSuppressedForAutoSkip(curTime)) return false;

    clearUpcomingAdTrigger();
    upcomingAdBreak = null;
    S.podcastAdSkipping = true;
    updatePodcastSyncBadge();
    M.notifyWallpaperUpdate(false);
    if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });

    let skippedOk = false;
    try {
      const durationSec = Math.max(Number(audio.duration) || 0, Number(S.activePodcast.durationSec) || 0);
      const res = await M.apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/skip-ad`, {
        method: 'POST',
        body: {
          audioTime: curTime,
          durationSec,
          prevOffset: podcastAlignedOnce ? Number(S.podcastSyncOffset) : null,
        },
      });
      if (!S.activePodcast || S.activePodcast.id !== podId) return false;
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
        S.podcastSyncOffset = Number(res.offsetAfter);
        podcastAlignedOnce = true;
        S.podcastAdBreak = false;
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
        M.toast(msg);
      }
      return false;
    } catch (err) {
      if (auto) {
        podcastLastAutoSkipFailAt = Date.now();
        podcastLastAutoSkipFailPos = curTime;
      } else {
        M.toast(err.message || '跳过广告失败');
      }
      return false;
    } finally {
      if (!skippedOk) {
        S.podcastAdSkipping = false;
        updatePodcastSyncBadge();
        M.notifyWallpaperUpdate(false);
        if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
      }
    }
  }

  function findPodcastCueIndexAt(t) {
    const cues = S.activePodcastCues || [];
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
    if (!S.activePodcast || !S.activePodcast.hasAudio || !S.activePodcastCues.length) return;
    if (S.podcastAdSkipping) return;
    if (podcastAlignBusy) {
      if (force) podcastAlignQueued = true;
      return;
    }
    const audio = $('#podcast-audio');
    if (!audio) return;
    const now = Date.now();
    const minGap = S.podcastAdBreak ? 4500 : 18000;
    if (!force && (now - podcastLastAlignAt) < minGap) return;

    const podId = S.activePodcast.id;
    const audioTime = Math.max(0, Number(audio.currentTime) || 0);
    const durationSec = Number(audio.duration) || Number(S.activePodcast.durationSec) || 0;
    podcastAlignBusy = true;
    podcastAlignQueued = false;
    podcastLastAlignAt = now;
    if (!silent) updatePodcastSyncBadge('对齐中…');
    let shouldAutoSkip = false;
    let shouldScanAhead = false;
    try {
      const res = await M.apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/align`, {
        method: 'POST',
        body: { audioTime, durationSec },
      });
      if (!S.activePodcast || S.activePodcast.id !== podId || S.podcastAdSkipping) return;
      if (!res || !res.aligned) {
        updatePodcastSyncBadge();
        return;
      }
      S.activePodcast.hasShazamSig = true;
      if (res.matched && typeof res.offset === 'number') {
        const prevOff = S.podcastSyncOffset;
        const wasAd = S.podcastAdBreak;
        S.podcastSyncOffset = res.offset;
        podcastAlignedOnce = true;
        S.podcastAdBreak = false;
        updatePodcastSyncBadge();
        onPodcastTimeUpdate();
        if (wasAd) M.notifyWallpaperUpdate(false);
        if (S.podcastLiveActive && (wasAd || Math.abs(res.offset - prevOff) > 0.3)) syncPodcastLiveDesktop({ forceFull: false });
        if (
          M.getPodcastPrefs().autoSkipAd &&
          !audio.paused &&
          !audio.ended &&
          !upcomingAdBreak &&
          isAdScanDue(audio.currentTime)
        ) {
          shouldScanAhead = true;
        }
      } else if (res.adBreak) {
        const wasAd = S.podcastAdBreak;
        S.podcastAdBreak = true;
        updatePodcastSyncBadge();
        if (!wasAd) M.notifyWallpaperUpdate(false);
        if (S.podcastLiveActive && !wasAd) syncPodcastLiveDesktop({ forceFull: false });
        const curT = Math.max(0, Number(audio.currentTime) || 0);
        const failCooldownOk = (Date.now() - podcastLastAutoSkipFailAt) > 20000
          || Math.abs(curT - podcastLastAutoSkipFailPos) > 15;
        if (
          M.getPodcastPrefs().autoSkipAd &&
          !S.podcastAdSkipping &&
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
    if (!S.activePodcast) return;
    const order = M.getPodcastPrefs().bilingualOrder;
    const key = `${S.activePodcast.id}:${S.activeCueIndex}:${S.podcastAdBreak}:${Math.round(S.podcastSyncOffset * 10)}:${S.activePodcast.displayMode || 'bilingual'}:${S.activePodcast.targetLang || 'zh'}:${order}`;
    if (!force && key === lastPatrickCueKey) return;
    lastPatrickCueKey = key;
    if (S.podcastLiveActive) {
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
      S.activePodcast &&
      upcomingAdBreak.podcastId === S.activePodcast.id &&
      !S.podcastAdSkipping &&
      M.getPodcastPrefs().autoSkipAd &&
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

    const t = Math.max(0, curAudioTime + (Number(S.podcastSyncOffset) || 0));
    if (S.activePodcastCues.length && !S.podcastAdBreak) {
      const found = findPodcastCueIndexAt(t);
      if (found >= 0 && found !== S.activeCueIndex) {
        S.activeCueIndex = found;
        highlightActiveCue(true);
        M.notifyWallpaperUpdate(false);
        syncCurrentCueToPatrick(false);
        ensureUpcomingPodcastTranslations();
      }
    }
    applyKaraoke();
    if (!audio.paused && !audio.ended && S.activePodcastCues.length) {
      const now = Date.now();
      const alignEvery = S.podcastAdBreak ? 5000 : 22000;
      if ((now - podcastLastAlignAt) >= alignEvery) {
        alignActivePodcast({ force: false, silent: true });
      }
      // 2) Proactive DAI lookahead scanner every ~25s when aligned & not in ad break
      if (
        S.activePodcast &&
        S.activePodcast.hasShazamSig &&
        podcastAlignedOnce &&
        !S.podcastAdBreak &&
        !S.podcastAdSkipping &&
        !podcastAdScanBusy &&
        !upcomingAdBreak &&
        M.getPodcastPrefs().autoSkipAd &&
        isAdScanDue(curAudioTime, now)
      ) {
        scanUpcomingPodcastAd();
      }
    }
    if (S.podcastLiveActive && !audio.paused && Date.now() - lastLiveHeartbeatAt > 2500) {
      syncPodcastLiveDesktop({ forceFull: false });
    }
  }


  async function importPodcastFile(file) {
    const isSub = /\.(srt|vtt|ttml|lrc)$/i.test(file.name);
    if (isSub && S.activeChannel === 'podcast' && S.activePodcast) {
      const res = await M.apiJson(`/api/media/podcasts/${encodeURIComponent(S.activePodcast.id)}/subtitles`, {
        method: 'POST',
        body: { subtitleText: await file.text(), subtitleFileName: file.name },
      });
      S.activePodcast = res.podcast;
      S.activePodcastCues = res.cues || [];
      S.activePodcastVocab = res.vocabMatch;
      S.activeCueIndex = S.activePodcastCues.length ? 0 : -1;
      renderPodcastList();
      renderPodcastDeck();
      M.openVocabModal(S.activePodcast.title, S.activePodcastVocab);
      return;
    }
    if (isSub) {
      const res = await M.apiJson('/api/media/podcasts/import', {
        method: 'POST',
        body: {
          source: 'local',
          title: file.name,
          subtitleText: await file.text(),
          subtitleFileName: file.name,
          vocabLibrary: M.currentVocabLibrary(),
          targetLang: $('#sel-podcast-lang')?.value || 'zh',
        },
      });
      M.setChannel('podcast');
      await loadPodcasts();
      await selectPodcast(res.podcast.id);
      if (res.vocabMatch && res.vocabMatch.uniqueCount > 0) M.openVocabModal(res.podcast.title, res.vocabMatch);
      else M.toast(`已导入播客字幕《${res.podcast.title}》`);
      return;
    }
    // Binary stream upload supports large podcast MP3s (up to 220MB) with zero base64 bloat
    M.toast(`正在导入音频 ${file.name}…`);
    const q = new URLSearchParams({
      name: file.name,
      vocabLibrary: M.currentVocabLibrary(),
      targetLang: $('#sel-podcast-lang')?.value || 'zh',
    });
    const uploadType = /^audio\//i.test(String(file && file.type || '')) ? file.type : 'application/octet-stream';
    const uploadRes = await fetch(`/api/media/podcasts/upload?${q.toString()}`, {
      method: 'POST',
      headers: Object.assign(M.csrfHeaders(false), { 'Content-Type': uploadType }),
      body: file,
    });
    const res = await uploadRes.json().catch(() => ({}));
    if (!uploadRes.ok) throw new Error(res.error || `音频上传失败 (${uploadRes.status})`);
    M.setChannel('podcast');
    await loadPodcasts();
    await selectPodcast(res.podcast.id);
    if (res.vocabMatch && res.vocabMatch.uniqueCount > 0) {
      M.openVocabModal(res.podcast.title, res.vocabMatch);
    } else if (res.cues && res.cues.length) {
      M.toast(`已自动抓取《${res.podcast.title}》的 ${res.cues.length} 句官方字幕 ✓`);
    } else {
      M.toast(`已导入《${res.podcast.title}》，点「抓 Apple 字幕」或拖入 .ttml/.srt 字幕即可开始双语学习`);
    }
  }


  /* ---------------- Whole-episode pre-translation (optional, set in 设置) ---------------- */
  const AUTO_PRETRANSLATE_KEY = 'podcastAutoPretranslate';
  function autoPretranslateEnabled() {
    try { return Boolean(window.Store && window.Store.read(AUTO_PRETRANSLATE_KEY, false)); } catch { return false; }
  }

  function maybeAutoPretranslate() {
    if (!autoPretranslateEnabled() || S.podcastPretranslateRunning || !S.activePodcast || !S.activePodcastCues.length) return;
    if ((S.activePodcast.displayMode || 'bilingual') === 'original') return;
    const lang = S.activePodcast.targetLang || 'zh';
    if (S.activePodcastCues.every(c => c.translations && c.translations[lang])) return;
    runPodcastPretranslate();
  }

  // Translates the whole episode in the background, starting from where you're listening.
  // UI refreshes are throttled so a long episode doesn't rebuild the list hundreds of times.
  async function runPodcastPretranslate() {
    if (!S.activePodcast || S.podcastPretranslateRunning || !S.activePodcastCues.length) return;
    const prog = $('#podcast-translate-progress');
    S.podcastPretranslateRunning = true;
    S.podcastPretranslateStop = false;
    const podId = S.activePodcast.id;
    const targetLang = S.activePodcast.targetLang || $('#sel-podcast-lang')?.value || 'zh';
    const totalCues = S.activePodcastCues.length;
    let lastRefresh = 0;
    const refresh = (force) => {
      const now = Date.now();
      if (!force && now - lastRefresh < 4000) return;
      lastRefresh = now;
      renderPodcastList();
      renderPodcastDeck();
      if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
    };
    try {
      const CHUNK = 20;
      const curStart = Math.floor(Math.max(0, S.activeCueIndex) / CHUNK) * CHUNK;
      const queue = [];
      for (let s = curStart; s < totalCues; s += CHUNK) queue.push(s);
      for (let s = 0; s < curStart; s += CHUNK) queue.push(s);
      const pendingStarts = queue.filter(s => {
        for (let i = s; i < Math.min(totalCues, s + CHUNK); i++) {
          const c = S.activePodcastCues[i];
          if (!c || !c.translations || !c.translations[targetLang]) return true;
        }
        return false;
      });
      if (!pendingStarts.length) return;
      let modelLabel = S.aiModelCache.label || 'AI 模型';
      let doneCues = 0;
      const tracker = M.createTranslateTracker(prog, {
        kind: 'podcast-batch',
        initialText: `正在调用 AI（${modelLabel}）后台翻译整集（0 / ${totalCues} 句）…`,
        onRetry: () => runPodcastPretranslate(),
      });
      M.getActiveAiModelLabel().then((lbl) => {
        if (lbl && lbl !== modelLabel) {
          modelLabel = lbl;
          tracker.update(`正在调用 AI（${modelLabel}）后台翻译整集（${doneCues} / ${totalCues} 句）…`, { syncDesktop: true });
        }
      });
      let cursor = 0;
      const worker = async () => {
        while (cursor < pendingStarts.length) {
          if (S.podcastPretranslateStop || !S.activePodcast || S.activePodcast.id !== podId) break;
          const startIdx = pendingStarts[cursor++];
          let res = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              res = await M.apiJson(`/api/media/podcasts/${encodeURIComponent(podId)}/translate`, {
                method: 'POST',
                body: { targetLang, startIndex: startIdx, batchSize: CHUNK },
              });
              break;
            } catch (e) {
              if (attempt === 1) throw e;
            }
          }
          if (!res || !S.activePodcast || S.activePodcast.id !== podId) break;
          if (res.model) {
            M.updateCachedAiModelLabel(res.model);
            modelLabel = res.model;
          }
          S.activePodcast = res.podcast;
          S.activePodcastCues = res.cues || [];
          S.activePodcastVocab = res.vocabMatch;
          doneCues = totalCues - (Number(res.remaining) || 0);
          tracker.update(`正在调用 AI（${modelLabel}）后台翻译整集（${doneCues} / ${totalCues} 句）…`);
          refresh(false);
        }
      };
      try {
        await Promise.all([worker(), worker()]);
        if (!S.activePodcast || S.activePodcast.id !== podId) {
          tracker.cancel(true);
        } else {
          const doneMsg = S.podcastPretranslateStop
            ? `已暂停整集翻译（${doneCues} / ${totalCues} 句）`
            : `✓ 已由 ${modelLabel} 完成整集字幕翻译（${doneCues} / ${totalCues} 句）`;
          tracker.succeed(doneMsg, 3000);
          refresh(true);
        }
      } catch (innerErr) {
        const msg = (innerErr && innerErr.message) || '整集预翻译中断';
        tracker.fail(`整集字幕翻译失败：${msg}`);
        M.toast(msg);
      }
    } catch (err) {
      M.toast((err && err.message) || '整集预翻译中断');
    } finally {
      S.podcastPretranslateRunning = false;
      S.podcastPretranslateStop = false;
    }
  }


  /* ---------------- Seamless Apple Podcasts → WordPaper Handoff & Auto-Takeover ---------------- */
  const AUTO_TAKEOVER_STORAGE_KEY = 'wp:podcastAutoTakeover';
  let handoffTimer = null;
  let handoffChecking = false;
  let applePlayingFirstSeen = null; // { trackId, since }
  let lastAutoTakeoverKey = '';

  const SILENT_WAV_B64 = 'UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
  let silentWavBlobUrl = '';
  function getSilentWavBlobUrl() {
    if (silentWavBlobUrl) return silentWavBlobUrl;
    if (typeof atob !== 'function' || typeof Blob !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return '';
    try {
      const raw = atob(SILENT_WAV_B64);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      silentWavBlobUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
      return silentWavBlobUrl;
    } catch {
      return '';
    }
  }
  function primePodcastAudioUnlock() {
    if (S.podcastAudioUnlocked) return;
    const audio = $('#podcast-audio');
    if (!audio) return;
    if (!audio.paused) { S.podcastAudioUnlocked = true; return; }
    if (audio.getAttribute('src')) return;
    const silentUrl = getSilentWavBlobUrl();
    if (!silentUrl) return;
    try {
      audio.muted = true;
      audio.setAttribute('src', silentUrl);
      const p = audio.play();
      const finish = (ok) => {
        if (ok) S.podcastAudioUnlocked = true;
        try { audio.pause(); } catch {}
        audio.muted = false;
        if (audio.getAttribute('src') === silentUrl) audio.removeAttribute('src');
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
    S.pendingHandoff = null;
    clearInterval(handoffTimer);
    handoffTimer = null;
    handoffChecking = false;
  }

  function startHandoff(trackId) {
    if (!trackId) return;
    stopHandoff();
    S.pendingHandoff = { trackId: String(trackId), since: Date.now() };
    handoffTimer = setInterval(checkHandoff, 1200);
    setTimeout(checkHandoff, 900);
  }

  async function checkHandoff() {
    if (!S.pendingHandoff || handoffChecking || appleTakeoverBusy) return;
    if (Date.now() - S.pendingHandoff.since > 10 * 60 * 1000) return stopHandoff();
    handoffChecking = true;
    try {
      const targetId = S.pendingHandoff.trackId;
      const res = await M.apiJson(`/api/media/podcasts/apple-now?trackId=${encodeURIComponent(targetId)}`);
      if (!S.pendingHandoff || S.pendingHandoff.trackId !== targetId) return;
      const target = res.targetEpisode || (res.episode && res.episode.trackId === targetId ? res.episode : null);
      if (!target || !target.hasTranscript) return;
      stopHandoff();
      clearInterval(S.pickerTtmlWatchTimer);
      S.pickerTtmlWatchTimer = null;
      const pickerModal = $('#media-picker-modal');
      if (pickerModal) pickerModal.hidden = true;
      try { await M.apiJson('/api/media/activate-app', { method: 'POST', body: {} }); } catch {}
      if (S.activeChannel !== 'podcast') M.setChannel('podcast');
      const ok = await takeOverFromApple({ trackId: targetId, auto: true });
      if (ok) M.toast('已自动同步官方字幕、关闭原 Apple 播客并无缝接管续播 ✓');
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
    if (appleLive && S.activeChannel !== 'podcast') {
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
    const sameAsActive = ep && S.activePodcast && ep.trackId && S.activePodcast.trackId === ep.trackId;
    const show = Boolean(ep && recent && !wpPlaying && (ep.playing || !sameAsActive));
    bar.style.display = show ? 'flex' : 'none';
    if (!show) return;
    $('#apple-now-label').textContent = ep.playing
      ? `Apple 播客正在播放 · ${fmtClock(ep.position)}`
      : (ep.appRunning ? `Apple 播客已打开 · ${fmtClock(ep.position)}` : `Apple 播客上次听到 ${fmtClock(ep.position)}`);
    $('#apple-now-title').textContent = ep.title || '';
  }

  async function maybeAutoTakeoverPlayingApple(ep) {
    if (!ep || !ep.playing || S.activeChannel !== 'podcast' || S.pendingHandoff || appleTakeoverBusy || !autoTakeoverEnabled()) {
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
    try { await M.apiJson('/api/media/activate-app', { method: 'POST', body: {} }); } catch {}
    const ok = await takeOverFromApple({ trackId: ep.trackId, auto: true });
    if (ok) {
      M.toast(`已自动接管《${ep.title || 'Apple 播客'}》并关闭原播客 ✓`);
    }
  }

  async function pollAppleNow() {
    if (S.activeChannel !== 'podcast' || document.hidden || (window.Store && window.Store.isGuest && window.Store.isGuest())) return;
    try {
      const res = await M.apiJson('/api/media/podcasts/apple-now');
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
        vocabLibrary: M.currentVocabLibrary(),
        targetLang: $('#sel-podcast-lang')?.value || 'zh',
      };
      const targetTrackId = String(opts.trackId || (appleNowState && appleNowState.trackId) || '').trim();
      if (targetTrackId) reqBody.trackId = targetTrackId;

      const res = await M.apiJson('/api/media/podcasts/apple-takeover', {
        method: 'POST',
        body: reqBody,
      });
      if (res.permissionRequired) { M.toast('需要「完全磁盘访问权限」才能接管 Apple 播客'); return false; }

      const startAt = Math.max(0, Number(res.startAt) || 0);
      await loadPodcasts();
      await selectPodcast(res.podcastId);

      if (S.activePodcastCues.length && startAt > 0) {
        const preIdx = findPodcastCueIndexAt(startAt);
        if (preIdx >= 0) {
          S.activeCueIndex = preIdx;
          highlightActiveCue(true);
          M.notifyWallpaperUpdate(false);
        }
      }

      const audio = $('#podcast-audio');
      if (audio && S.activePodcast && S.activePodcast.hasAudio) {
        const go = () => {
          try { if (startAt > 0) audio.currentTime = startAt; } catch {}
          onPodcastTimeUpdate();
          const playPromise = audio.play();
          if (playPromise && typeof playPromise.then === 'function') {
            playPromise.then(() => {
              S.podcastAudioUnlocked = true;
            }).catch(() => {
              syncPodcastLiveDesktop({ forceFull: true, activeOverride: true });
              ensureUpcomingPodcastTranslations();
              M.toast('已关闭原 Apple 播客并定位到续播位置，点一下播放键即可开听');
            });
          }
        };
        if (audio.readyState >= 1) go();
        else audio.addEventListener('loadedmetadata', go, { once: true });
      } else if (S.activePodcast) {
        syncPodcastLiveDesktop({ forceFull: true, activeOverride: true });
        ensureUpcomingPodcastTranslations();
      }
      appleNowState = null;
      applePlayingFirstSeen = null;
      renderAppleNowBar();
      ok = true;
    } catch (err) {
      M.toast(err.message || '接管失败');
    } finally {
      appleTakeoverBusy = false;
      if (btn) { btn.disabled = false; btn.textContent = '在这里继续听'; }
    }
    return ok;
  }


  function bindPodcastEvents() {
    // Podcast controls
    $('#btn-podcast-apple')?.addEventListener('click', M.openApplePodcastsPicker);
    $('#file-podcast-import')?.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        await importPodcastFile(file);
      } catch (err) {
        M.toast(err.message || '导入播客失败');
      }
    });
    $('#file-podcast-sub')?.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file || !S.activePodcast) return;
      try {
        const res = await M.apiJson(`/api/media/podcasts/${encodeURIComponent(S.activePodcast.id)}/subtitles`, {
          method: 'POST',
          body: { subtitleText: await file.text(), subtitleFileName: file.name },
        });
        S.activePodcast = res.podcast;
        S.activePodcastCues = res.cues || [];
        S.activePodcastVocab = res.vocabMatch;
        S.activeCueIndex = S.activePodcastCues.length ? 0 : -1;
        renderPodcastList();
        renderPodcastDeck();
        M.openVocabModal(S.activePodcast.title, S.activePodcastVocab);
      } catch (err) {
        M.toast(err.message || '字幕解析失败');
      }
    });
    $('#btn-podcast-vocab-hits')?.addEventListener('click', () => {
      if (S.activePodcast) M.openVocabModal(S.activePodcast.title, S.activePodcastVocab);
    });
    $('#sel-podcast-mode')?.addEventListener('change', async (e) => {
      if (!S.activePodcast) return;
      const res = await M.apiJson(`/api/media/podcasts/${encodeURIComponent(S.activePodcast.id)}`, {
        method: 'PATCH',
        body: { displayMode: e.target.value },
      });
      S.activePodcast = res.podcast;
      renderPodcastDeck();
      syncCurrentCueToPatrick(true);
      M.notifyWallpaperUpdate(false);
    });
    $('#sel-podcast-lang')?.addEventListener('change', async (e) => {
      if (!S.activePodcast) return;
      const res = await M.apiJson(`/api/media/podcasts/${encodeURIComponent(S.activePodcast.id)}`, {
        method: 'PATCH',
        body: { targetLang: e.target.value },
      });
      S.activePodcast = res.podcast;
      renderPodcastDeck();
      syncCurrentCueToPatrick(true);
    });
    $('#sel-podcast-bilingual-order')?.addEventListener('change', (e) => M.applyBilingualOrderChange(e.target.value));
    $('#btn-podcast-swap-order')?.addEventListener('click', () => {
      M.applyBilingualOrderChange(M.getPodcastPrefs().bilingualOrder === 'target-top' ? 'original-top' : 'target-top');
    });
    $('#sel-podcast-rate')?.addEventListener('change', (e) => {
      const audio = $('#podcast-audio');
      if (audio) audio.playbackRate = Number(e.target.value) || 1;
      if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
    });
    $('#chk-podcast-live-wallpaper')?.addEventListener('change', () => {
      if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
    });
    $('#chk-podcast-patrick')?.addEventListener('change', () => {
      if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: true });
    });
    $('#chk-podcast-auto-skip-ad')?.addEventListener('change', (e) => {
      const on = Boolean(e.target.checked);
      M.savePodcastPrefs({ autoSkipAd: on });
      if (!on) {
        upcomingAdBreak = null;
        clearUpcomingAdTrigger();
      } else {
        const audio = $('#podcast-audio');
        if (S.podcastAdBreak && !S.podcastAdSkipping && (!audio || !isTimeSuppressedForAutoSkip(audio.currentTime))) {
          skipCurrentAdBreak({ auto: true });
        } else if (S.activePodcast && S.activePodcast.hasShazamSig && podcastAlignedOnce && audio && !audio.paused && !audio.ended) {
          podcastLastAdScanAt = 0;
          podcastLastAdScanPos = -1;
          scanUpcomingPodcastAd();
        }
      }
      updatePodcastAdBar();
      M.toast(on ? '已开启自动跳过动态广告' : '已关闭自动跳过动态广告（遇广告仍可手动跳过）');
    });
    $('#btn-podcast-skip-ad')?.addEventListener('click', () => {
      skipCurrentAdBreak({ auto: false });
    });
    $('#chk-podcast-show-vocab')?.addEventListener('change', (e) => {
      const show = Boolean(e.target.checked);
      M.savePodcastPrefs({ showVocabPanel: show });
      M.applyPodcastVocabPrefsChange({ refreshModal: true });
      M.toast(show ? '已开启词书实时捕捉面板' : '已隐藏词书实时捕捉面板');
    });
    $('#sel-podcast-vocab-pos')?.addEventListener('change', (e) => {
      const pos = ['right', 'left', 'bottom'].includes(e.target.value) ? e.target.value : 'right';
      M.savePodcastPrefs({ vocabPanelPosition: pos });
      M.applyPodcastVocabPrefsChange({ refreshModal: false });
    });
    $$('#podcast-vocab-config input[data-vocab-state]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const states = $$('#podcast-vocab-config input[data-vocab-state]')
          .filter(el => el.checked)
          .map(el => el.dataset.vocabState)
          .filter(x => ['learning', 'unlearned', 'mastered'].includes(x));
        M.savePodcastPrefs({ vocabFilterStates: states });
        M.applyPodcastVocabPrefsChange({ refreshModal: true });
      });
    });
    $('#chk-podcast-exclude-basic')?.addEventListener('change', (e) => {
      M.savePodcastPrefs({ excludeBasicWords: Boolean(e.target.checked) });
      M.applyPodcastVocabPrefsChange({ refreshModal: true });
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
      if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
    });
    podAudioEl?.addEventListener('seeked', () => {
      const isProgrammatic = Date.now() < programmaticSeekUntil;
      if (!isProgrammatic) {
        handleManualPodcastSeek();
      }
      onPodcastTimeUpdate();
      if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
      if (!isProgrammatic) {
        alignActivePodcast({ force: true, silent: true });
      }
      ensureUpcomingPodcastTranslations();
    });
    podAudioEl?.addEventListener('ratechange', () => {
      if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
    });
    podAudioEl?.addEventListener('loadedmetadata', () => {
      if (S.podcastLiveActive) syncPodcastLiveDesktop({ forceFull: false });
      if (S.activePodcastCues.length) alignActivePodcast({ force: true, silent: true });
    });
    $('#btn-podcast-wallpaper')?.addEventListener('click', async () => {
      if (!S.activePodcast) return;
      if (S.podcastLiveActive) {
        await stopPodcastLiveDesktop();
        M.toast('已退出播客实时桌面态，桌面壁纸与派大星已恢复正常模式');
      } else {
        await syncPodcastLiveDesktop({ forceFull: true, activeOverride: true });
        const audio = $('#podcast-audio');
        if (audio && audio.paused && S.activePodcast.hasAudio) {
          audio.play().catch(() => {});
        }
        M.toast('已开启实时动态桌面壁纸 + 派大星静态耳机字幕态 ✓（可拖动派大星或字幕卡）');
      }
    });
  }

  Object.assign(M, {
    rematchActivePodcastVocab, loadPodcasts, renderPodcastList, selectPodcast, renderPodcastDeck, applyKaraoke, highlightActiveCue, updateLiveDesktopButtonUI, seedPodcastActionSeq, handlePodcastActionEvent, startPodcastActionPoller, syncPodcastLiveDesktop, stopPodcastLiveDesktop, syncLiveTheme, ensureUpcomingPodcastTranslations, stopAppleTtmlWatcher, startAppleTtmlWatcher, syncActivePodcastAppleTtml, runOptionalWhisperFallback, updatePodcastAdBar, updatePodcastSyncBadge, syncCurrentCueToPatrick, onPodcastTimeUpdate, importPodcastFile, autoPretranslateEnabled, maybeAutoPretranslate, runPodcastPretranslate, primePodcastAudioUnlock, autoTakeoverEnabled, setAutoTakeoverEnabled, stopHandoff, startHandoff, renderAppleNowBar, pollAppleNow, startAppleNowPolling, takeOverFromApple, bindPodcastEvents, AUTO_PRETRANSLATE_KEY,
  });
})();
