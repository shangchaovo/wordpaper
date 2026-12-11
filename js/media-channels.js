/* media-channels.js — Orchestrator facade for Novel & Podcast channels.
 * Depends on sequential classic IIFE load: media-core.js -> media-novel.js -> media-podcast.js -> media-channels.js.
 * Exposes window.MediaChannels for js/app.js. */
(function () {
  'use strict';

  const M = window.__WordPaperMedia;
  const S = M.state;
  const { $, $$ } = M;

  /* ---------------- Channel Tabs ---------------- */
  function setChannel(ch) {
    if (!['words', 'novel', 'podcast'].includes(ch)) ch = 'words';
    S.activeChannel = ch;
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

    if (ch === 'novel') { M.connectDesktopLiveEvents(); M.loadNovels(); }
    if (ch === 'podcast') { M.connectDesktopLiveEvents(); M.loadPodcasts(); M.pollAppleNow(); }
    if (ch === 'words' && !S.podcastLiveActive && S.desktopSse) {
      try { S.desktopSse.close(); } catch {}
      S.desktopSse = null;
    }
    if (ch !== 'podcast' && S.podcastLiveActive) {
      const audio = $('#podcast-audio');
      if (audio && !audio.paused) audio.pause();
      // Keep live desktop wallpaper smoothly crossfading into Words/Novel instead of closing it; Patrick auto-exits headphones!
      S.podcastLiveActive = false;
      M.updateLiveDesktopButtonUI();
    }
    M.syncNovelFloatBar();
    if (S.appBridge && S.appBridge.onChannelChange) S.appBridge.onChannelChange(ch);
  }


  /* ---------------- Wallpaper Render Descriptors ---------------- */
  function getWallpaperState() {
    if (S.activeChannel === 'novel' && S.activeNovel && S.activeNovelPage) {
      const prefs = M.getPodcastPrefs();
      const filtered = M.getFilteredNovelVocab(prefs);
      const style = (S.appBridge && S.appBridge.getWallpaperStyle && S.appBridge.getWallpaperStyle()) || {};
      const targetLang = S.activeNovel.targetLang || 'en';
      const translatedParagraphs = (S.activeNovelPage.translations && S.activeNovelPage.translations[targetLang]) || [];
      return {
        page: 'novel',
        novel: {
          id: S.activeNovel.id,
          title: S.activeNovel.title,
          chapterTitle: S.activeNovelPage.chapterTitle || '',
          pageIndex: S.activeNovel.pageIndex || 0,
          totalPages: S.activeNovel.totalPages || 1,
          displayMode: S.activeNovel.displayMode || 'original',
          bilingualOrder: prefs.bilingualOrder,
          targetLang,
          paragraphs: S.activeNovelPage.paragraphs || [],
          translatedParagraphs,
          vocabMatches: filtered.matches,
          vocabLibraryLabel: style.vocabLibraryLabel || '词书',
          showVocabPanel: Boolean(prefs.showVocabPanel),
          vocabPanelPosition: prefs.vocabPanelPosition,
          vocabFilterLabel: M.buildVocabFilterLabel(prefs),
          pageNotes: S.activeNovelPageNotes.slice(),
        },
        metaLabel: `小说 · ${S.activeNovel.title} · 第 ${(S.activeNovel.pageIndex || 0) + 1}/${S.activeNovel.totalPages || 1} 页`,
      };
    }
    if (S.activeChannel === 'podcast' && S.activePodcast) {
      const cue = S.activePodcastCues[Math.max(0, S.activeCueIndex)] || S.activePodcastCues[0] || null;
      const prefs = M.getPodcastPrefs();
      const lines = M.resolveCueDisplay(cue, S.activePodcast, prefs.bilingualOrder);
      const filtered = M.getFilteredPodcastVocab(prefs);
      const style = (S.appBridge && S.appBridge.getWallpaperStyle && S.appBridge.getWallpaperStyle()) || {};
      const nearbyTexts = [];
      if (S.activePodcastCues.length) {
        const baseIdx = Math.max(0, S.activeCueIndex);
        for (let d = -2; d <= 4; d++) {
          const c = S.activePodcastCues[baseIdx + d];
          if (c && c.text) nearbyTexts.push(c.text);
        }
      }
      return {
        page: 'podcast',
        podcast: {
          showTitle: S.activePodcast.showTitle,
          title: S.activePodcast.title,
          timeLabel: cue ? M.fmtTime(cue.startSec) : '',
          primary: lines.primary || S.activePodcast.title,
          secondary: lines.secondary || (S.activePodcastCues.length ? '' : '点击左侧「抓 Apple 字幕」或「导入字幕」开启同步字幕'),
          bilingualOrder: prefs.bilingualOrder,
          currentText: cue ? (cue.text || '') : '',
          nearbyTexts,
          vocabMatches: filtered.matches,
          vocabLibraryLabel: style.vocabLibraryLabel || '词书',
          showVocabPanel: Boolean(prefs.showVocabPanel),
          vocabPanelPosition: prefs.vocabPanelPosition,
          vocabFilterLabel: M.buildVocabFilterLabel(prefs),
          adBreak: Boolean(S.podcastAdBreak),
          adSkipping: Boolean(S.podcastAdSkipping),
          adSkipNotice: String(S.podcastAdSkipNotice || ''),
        },
        metaLabel: `播客 · ${S.activePodcast.title}`,
      };
    }
    return null;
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
          await M.importNovelFile(mediaFile);
        } else {
          await M.importPodcastFile(mediaFile);
        }
      } catch (err) {
        M.toast(err.message || '拖入导入失败');
      }
    });
  }


  function init(bridge) {
    S.appBridge = bridge;
    $$('#content-channel-tabs .channel-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.dataset.channel === 'podcast') M.primePodcastAudioUnlock();
        setChannel(btn.dataset.channel);
      });
    });
    M.bindCoreEvents();
    M.bindNovelEvents();
    M.bindPodcastEvents();
    bindGlobalDropZone();
    M.syncPodcastPrefsUI();
    M.updatePodcastAdBar();
    if (bridge && bridge.isCompanionUp && bridge.isCompanionUp()) {
      M.notifyCompanionState(true);
    }
    $('#btn-apple-takeover')?.addEventListener('click', () => M.takeOverFromApple({ auto: false }));
    const autoTakeoverChk = $('#chk-podcast-auto-takeover');
    if (autoTakeoverChk) {
      autoTakeoverChk.checked = M.autoTakeoverEnabled();
      autoTakeoverChk.addEventListener('change', () => {
        M.setAutoTakeoverEnabled(autoTakeoverChk.checked);
        if (autoTakeoverChk.checked) M.pollAppleNow();
      });
    }
    const autoChk = $('#chk-podcast-auto-pretranslate');
    if (autoChk) {
      autoChk.checked = M.autoPretranslateEnabled();
      autoChk.addEventListener('change', () => {
        try { window.Store && window.Store.write(M.AUTO_PRETRANSLATE_KEY, autoChk.checked); } catch {}
        if (autoChk.checked) M.maybeAutoPretranslate();
        else S.podcastPretranslateStop = true;
      });
    }
    const podAudio = $('#podcast-audio');
    podAudio?.addEventListener('play', () => { S.podcastAudioUnlocked = true; M.renderAppleNowBar(); M.applyKaraoke(); });
    podAudio?.addEventListener('pause', () => { M.renderAppleNowBar(); M.applyKaraoke(); });
    window.addEventListener('wordpaper:model-updated', () => {
      S.aiModelCache.label = '';
      S.aiModelCache.at = 0;
    });
    window.addEventListener('wordpaper:state-applied', (ev) => {
      const keys = ev && ev.detail && Array.isArray(ev.detail.keys) ? ev.detail.keys : [];
      if (!keys.includes('settings')) return;
      M.syncPodcastPrefsUI();
      if (S.activePodcast) {
        M.renderPodcastDeck();
        M.syncCurrentCueToPatrick(false);
      }
      if (S.activeNovel && S.activeNovelPage) M.renderNovelDeck();
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) M.pollAppleNow(); });
    window.addEventListener('focus', () => { M.pollAppleNow(); });
    M.startAppleNowPolling();
  }


  window.MediaChannels = {
    init,
    setChannel,
    getActiveChannel: () => S.activeChannel,
    getWallpaperState,
    getTranslateStatus: () => ({ ...S.activeTranslateState }),
    resolveCueDisplay: M.resolveCueDisplay,
    handleRemoteNovelEvent: M.handleRemoteNovelEvent,
    openVocabModal: M.openVocabModal,
    openNovelNotesModal: M.openNovelNotesModal,
    turnNovelPage: M.turnNovelPage,
    syncLiveTheme: M.syncLiveTheme,
    notifyCompanionState: M.notifyCompanionState,
    onLibraryChanged: M.onLibraryChanged,
    onLearningStateChanged: M.onLearningStateChanged,
    filterVocabMatches: M.filterVocabMatches,
  };

  Object.assign(M, {
    setChannel, getWallpaperState, bindGlobalDropZone, init,
  });
})();
