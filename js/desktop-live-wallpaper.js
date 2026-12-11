(function () {
  'use strict';
  const $ = s => document.querySelector(s);

  let state = {
    channel: 'podcast', // 'podcast' | 'novel' | 'words'
    active: false,
    playing: false,
    title: '',
    showTitle: '',
    currentTime: 0,
    timeOffset: 0,
    adBreak: false,
    adSkipping: false,
    adSkipNotice: '',
    durationSec: 0,
    playbackRate: 1,
    updatedAt: 0,
    displayMode: 'bilingual',
    bilingualOrder: 'original-top',
    targetLang: 'zh',
    vocabLibraryLabel: '词书',
    showVocabPanel: true,
    vocabPanelPosition: 'right',
    vocabFilterLabel: '',
    cuesVer: 0,
    bgVer: -1,
    bgImage: '',
    cues: [],
    vocabDict: {},
    vocabOrder: [],
    novelData: null,
    wordsData: null,
    contentVer: 0,
    remoteContentVer: 0,
    canvasVer: 0,
    canvasContentVer: 0,
    translating: false,
    translateStatus: '',
    canvasTheme: null,
    canvasBgPattern: 'none',
    canvasHasBgImage: false,
    canvasPhotoBg: null,
    fontScale: 1,
    layoutOffsetX: 0,
    layoutOffsetY: 0,
  };

  let lastChannel = '';
  let lastRenderedCueIdx = -2;
  let lastTimeText = '';
  let lastPctStr = '';
  let lastNovelVer = -1;
  let lastWordsVer = -1;
  let lastCanvasVer = 0;
  let lastCanvasThemeKey = '';
  let targetCanvasVer = 0;
  let targetCanvasThemeKey = '';
  let canvasReqSeq = 0;
  let canvasCleanupTimer = 0;
  let lastCanvasSwapAt = 0;
  let activeCanvasSlot = 'a';
  let lastThemeKey = '';
  let lastPhotoKey = '';
  let podTickTimer = null;

  function buildCanvasFrameBackground(theme, meta) {
    if (meta && meta.hasBgImage && meta.photoBg && meta.photoBg.top && meta.photoBg.bottom) {
      return `linear-gradient(to bottom, ${meta.photoBg.top} 0%, ${meta.photoBg.bottom} 100%)`;
    }
    const t = theme || {};
    const dark = Boolean(t.dark);
    if (t.liquid) {
      const neutral = !dark && (t.bg === '#ffffff' || t.name === '珍珠');
      if (dark) {
        const c0 = t.bg || '#0b0e17';
        const c1 = t.bg2 || '#131a2c';
        return [
          'radial-gradient(58vmax 58vmax at 12% 5%, rgba(122, 162, 247, 0.22), transparent 72%)',
          'radial-gradient(44vmax 44vmax at 91% 12%, rgba(96, 120, 200, 0.16), transparent 72%)',
          'radial-gradient(46vmax 46vmax at 18% 94%, rgba(70, 92, 160, 0.15), transparent 72%)',
          `linear-gradient(to bottom right, ${c0} 0%, ${c1} 52%, #0a0d15 100%)`,
        ].join(', ');
      }
      if (neutral) {
        const c0 = t.bg || '#ffffff';
        const c2 = t.bg2 || '#f1f1f4';
        return [
          'radial-gradient(58vmax 58vmax at 12% 5%, rgba(255, 255, 255, 0.92), transparent 72%)',
          'radial-gradient(44vmax 44vmax at 91% 12%, rgba(228, 228, 234, 0.34), transparent 72%)',
          `linear-gradient(to bottom right, ${c0} 0%, #fbfbfd 55%, ${c2} 100%)`,
        ].join(', ');
      }
      return [
        'radial-gradient(58vmax 58vmax at 12% 5%, rgba(255, 255, 255, 0.92), transparent 72%)',
        'radial-gradient(44vmax 44vmax at 91% 12%, rgba(183, 219, 239, 0.36), transparent 72%)',
        'linear-gradient(to bottom right, #fbfdff 0%, #eef5fa 34%, #dfeaf2 72%, #d5e1ea 100%)',
      ].join(', ');
    }
    const bg = t.bg || '#f4f7fb';
    const bg2 = t.bg2 || bg;
    return `linear-gradient(to bottom right, ${bg} 0%, ${bg2} 100%)`;
  }

  function parseFrameThemeHeader(rawHeader) {
    if (!rawHeader) return null;
    try {
      const parsed = JSON.parse(rawHeader.startsWith('{') ? rawHeader : decodeURIComponent(rawHeader));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function canvasThemeSig(theme, meta) {
    const t = theme || {};
    const photo = meta && meta.hasBgImage && meta.photoBg ? `${meta.photoBg.top}|${meta.photoBg.bottom}` : '';
    return `${t.name || ''}|${t.bg || ''}|${t.bg2 || ''}|${Boolean(t.dark)}|${Boolean(t.liquid)}|${photo}`;
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = n => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  function applyTheme(theme, bgPattern, bgImage) {
    const key = JSON.stringify([theme || null, bgPattern || 'soft']);
    if (key !== lastThemeKey) {
      lastThemeKey = key;
      const root = document.documentElement;
      const t = theme || {};
      const isDark = Boolean(t.dark);
      if (t.bg) root.style.setProperty('--bg', t.bg);
      if (t.bg2) root.style.setProperty('--bg2', t.bg2);
      if (t.ink) root.style.setProperty('--ink', t.ink);
      if (t.sub) root.style.setProperty('--sub', t.sub);
      if (t.accent) root.style.setProperty('--accent', t.accent);
      if (t.accentSoft) root.style.setProperty('--accent-soft', t.accentSoft);
      if (t.line) root.style.setProperty('--line', t.line);
      if (t.patternInk) root.style.setProperty('--pat-ink', t.patternInk);
      root.style.setProperty('--glass', isDark ? 'rgba(20, 29, 48, 0.78)' : 'rgba(255, 255, 255, 0.74)');
      root.style.setProperty('--glass-strong', isDark ? 'rgba(22, 32, 54, 0.90)' : 'rgba(255, 255, 255, 0.90)');
      root.style.setProperty('--glass-border', isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.84)');
      root.style.setProperty('--shadow', isDark ? '0 24px 60px rgba(0, 0, 0, 0.44)' : '0 22px 54px rgba(15, 23, 42, 0.10)');
      root.style.setProperty('--page-bg', buildCanvasFrameBackground(t, null));
      document.body.dataset.pattern = bgPattern || 'soft';
    }
    const imgKey = bgImage ? String(bgImage).slice(0, 64) + ':' + bgImage.length : '';
    if (imgKey !== lastPhotoKey) {
      lastPhotoKey = imgKey;
      const el = $('#bg-photo');
      if (bgImage) {
        el.style.backgroundImage = `url(${bgImage})`;
        el.classList.add('on');
      } else {
        el.style.backgroundImage = '';
        el.classList.remove('on');
      }
    }
  }

  function normalizeNoteColor(c) {
    return (c === 'blue' || c === 'green' || c === 'pink' || c === 'amber') ? c : 'amber';
  }

  function escapeRegExp(s) {
    return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function highlightTextHtml(text, dict, noteWordMap, noteExtraTerms) {
    const map = dict || {};
    const notes = noteWordMap || null;
    let html = String(text || '').replace(/[A-Za-z][A-Za-z'-]{1,}|[^A-Za-z]+/g, (tok) => {
      if (/^[A-Za-z]/.test(tok)) {
        const lower = tok.toLowerCase();
        const isVocab = Boolean(map[lower]);
        const noteColor = notes ? notes[lower] : '';
        if (isVocab && noteColor) {
          return `<span class="vocab-hl note-hl note-${noteColor}">${escapeHtml(tok)}</span>`;
        }
        if (noteColor) {
          return `<span class="note-hl note-${noteColor}">${escapeHtml(tok)}</span>`;
        }
        if (isVocab) {
          return `<span class="vocab-hl">${escapeHtml(tok)}</span>`;
        }
      }
      return escapeHtml(tok);
    });
    if (Array.isArray(noteExtraTerms) && noteExtraTerms.length) {
      for (const item of noteExtraTerms) {
        const escTerm = escapeHtml(item.term);
        if (!escTerm) continue;
        const re = new RegExp(escapeRegExp(escTerm), 'gi');
        html = html.split(/(<[^>]+>)/g).map((seg, i) => (
          i % 2 === 1 ? seg : seg.replace(re, (m) => `<span class="note-hl note-${item.color}">${m}</span>`)
        )).join('');
      }
    }
    return html;
  }

  function extractMatchedWords(text, dict) {
    const map = dict || {};
    const found = [];
    const seen = new Set();
    const re = /[A-Za-z][A-Za-z'-]{1,}/g;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) {
      const k = m[0].toLowerCase();
      if (map[k] && !seen.has(k)) { seen.add(k); found.push(map[k]); }
    }
    return found;
  }

  function shouldUseCanvas(ch) {
    if (ch === 'words') return Number(state.canvasVer) > 0;
    const targetVer = Math.max(Number(state.contentVer) || 0, Number(state.remoteContentVer) || 0);
    if (ch === 'novel') return Number(state.canvasVer) > 0 && Number(state.canvasContentVer) >= targetVer;
    return false;
  }

  function syncTranslatePills() {
    const active = Boolean(state.translating);
    const text = String(state.translateStatus || '').trim() || 'AI 正在翻译中…';
    ['#nov-translate-pill', '#pod-translate-pill'].forEach((sel) => {
      const el = $(sel);
      if (!el) return;
      el.hidden = !active;
      if (active) el.textContent = text;
    });
  }

  function switchView(ch) {
    const useCanvas = shouldUseCanvas(ch);
    const key = useCanvas ? 'canvas' : ch;
    if (key === lastChannel) return;
    lastChannel = key;
    $('#view-canvas').hidden = !useCanvas;
    $('#view-podcast').hidden = useCanvas || ch !== 'podcast';
    $('#view-novel').hidden = useCanvas || ch !== 'novel';
    $('#view-words').hidden = useCanvas || ch !== 'words';
    // The canvas frame already contains the background: drop the full-screen background
    // layers so WebKit doesn't keep extra retina-sized compositing surfaces in memory.
    ['#bg-photo', '#bg-scrim', '#bg-pattern'].forEach(sel => { $(sel).style.display = useCanvas ? 'none' : ''; });
    if (!useCanvas) releaseCanvasSlots();
    if (!useCanvas && ch === 'novel' && state.novelData && typeof fitNovelCard === 'function') fitNovelCard();
  }

  const canvasSlotUrl = { a: '', b: '' };
  function getCanvasFrame(slot) {
    return $(slot === 'a' ? '#canvas-frame-a' : '#canvas-frame-b');
  }
  function setSlotImage(slot, url) {
    const img = $(slot === 'a' ? '#canvas-img-a' : '#canvas-img-b');
    const old = canvasSlotUrl[slot];
    canvasSlotUrl[slot] = url;
    if (url) img.src = url; else img.removeAttribute('src');
    if (old && old !== url) URL.revokeObjectURL(old);
    return img;
  }
  function releaseCanvasSlots() {
    clearTimeout(canvasCleanupTimer);
    canvasReqSeq += 1;
    setSlotImage('a', '');
    setSlotImage('b', '');
    ['a', 'b'].forEach(slot => {
      const frame = getCanvasFrame(slot);
      frame.classList.add('instant');
      frame.classList.remove('on', 'under', 'top');
    });
    lastCanvasVer = 0;
    lastCanvasThemeKey = '';
    targetCanvasVer = 0;
    targetCanvasThemeKey = '';
  }

  // Frames arrive as blobs: each .canvas-frame atomically binds the full-screen outer
  // background gradient (for 16:10 / notched MacBook screens) with the 16:9 canvas image
  // in the exact same GPU compositing layer so outer bands and inner proof cross-fade with 0ms skew.
  async function renderCanvasLayer(requestedVer, requestedTheme, requestedMeta) {
    const ver = Number(requestedVer !== undefined ? requestedVer : state.canvasVer) || 0;
    if (ver <= 0) return;
    const candidateTheme = requestedTheme || state.canvasTheme || null;
    const candidateMeta = Object.assign({
      bgPattern: state.canvasBgPattern || 'none',
      hasBgImage: Boolean(state.canvasHasBgImage),
      photoBg: state.canvasPhotoBg || null,
    }, requestedMeta || {});
    const candidateKey = canvasThemeSig(candidateTheme, candidateMeta);

    // If the image version is already displayed and only fallback theme metadata arrived,
    // update the active frame's outer background in place without re-fetching the blob.
    if (ver === lastCanvasVer && ver === targetCanvasVer) {
      if (candidateTheme && candidateKey !== lastCanvasThemeKey) {
        lastCanvasThemeKey = candidateKey;
        targetCanvasThemeKey = candidateKey;
        const curFrame = getCanvasFrame(activeCanvasSlot);
        curFrame.style.background = buildCanvasFrameBackground(candidateTheme, candidateMeta);
        applyTheme(candidateTheme, candidateMeta.bgPattern, '');
      }
      return;
    }
    if (ver === targetCanvasVer && candidateKey === targetCanvasThemeKey) return;

    targetCanvasVer = ver;
    targetCanvasThemeKey = candidateKey;
    const reqSeq = ++canvasReqSeq;

    let blob;
    let headerMeta = null;
    try {
      const r = await fetch(`/desktop-live-canvas.png?v=${ver}`, { cache: 'no-store' });
      if (!r.ok) {
        if (reqSeq === canvasReqSeq) { targetCanvasVer = lastCanvasVer; targetCanvasThemeKey = lastCanvasThemeKey; }
        return;
      }
      headerMeta = parseFrameThemeHeader(r.headers.get('x-wordpaper-theme'));
      blob = await r.blob();
    } catch {
      if (reqSeq === canvasReqSeq) { targetCanvasVer = lastCanvasVer; targetCanvasThemeKey = lastCanvasThemeKey; }
      return;
    }
    if (reqSeq !== canvasReqSeq) return;

    const effectiveTheme = (headerMeta && headerMeta.theme) || candidateTheme || state.canvasTheme || null;
    const effectiveMeta = headerMeta ? {
      bgPattern: headerMeta.bgPattern || candidateMeta.bgPattern || 'none',
      hasBgImage: Boolean(headerMeta.hasBgImage),
      photoBg: headerMeta.photoBg || null,
    } : candidateMeta;
    const effectiveVer = Number(headerMeta && headerMeta.ver) || ver;

    const nextSlot = activeCanvasSlot === 'a' ? 'b' : 'a';
    const prevSlot = activeCanvasSlot;
    const blobUrl = URL.createObjectURL(blob);
    const nextImg = setSlotImage(nextSlot, blobUrl);
    try { await nextImg.decode(); } catch {}
    if (reqSeq !== canvasReqSeq) {
      if (canvasSlotUrl[nextSlot] === blobUrl) setSlotImage(nextSlot, '');
      return;
    }

    clearTimeout(canvasCleanupTimer);
    const nextFrame = getCanvasFrame(nextSlot);
    const prevFrame = getCanvasFrame(prevSlot);
    const prevVisible = prevFrame.classList.contains('on') && Boolean(canvasSlotUrl[prevSlot]);
    const now = Date.now();
    const rapid = !prevVisible || (now - lastCanvasSwapAt) < 140;
    lastCanvasSwapAt = now;

    const frameBg = buildCanvasFrameBackground(effectiveTheme, effectiveMeta);
    state.canvasVer = Math.max(state.canvasVer, effectiveVer);
    if (effectiveTheme) {
      state.canvasTheme = effectiveTheme;
      state.canvasBgPattern = effectiveMeta.bgPattern;
      state.canvasHasBgImage = effectiveMeta.hasBgImage;
      state.canvasPhotoBg = effectiveMeta.photoBg;
    }
    lastCanvasVer = effectiveVer;
    lastCanvasThemeKey = canvasThemeSig(effectiveTheme, effectiveMeta);
    targetCanvasVer = lastCanvasVer;
    targetCanvasThemeKey = lastCanvasThemeKey;

    // Prepare nextFrame with its matched outer background before revealing it.
    nextFrame.style.background = frameBg;
    if (rapid) {
      nextFrame.classList.add('instant', 'on', 'top');
      nextFrame.classList.remove('under');
      prevFrame.classList.add('instant');
      prevFrame.classList.remove('on', 'under', 'top');
      activeCanvasSlot = nextSlot;
      if (effectiveTheme) applyTheme(effectiveTheme, effectiveMeta.bgPattern, '');
      setSlotImage(prevSlot, '');
      return;
    }

    // Keep prevFrame 100% opaque underneath (z-index: 1) while nextFrame (z-index: 2)
    // fades 0 -> 1 on top so total alpha stays 1.0 throughout with 0 html/body bleed-through.
    prevFrame.classList.add('instant', 'on', 'under');
    prevFrame.classList.remove('top');
    nextFrame.classList.add('instant', 'top');
    nextFrame.classList.remove('on', 'under');
    void nextFrame.offsetWidth;
    nextFrame.classList.remove('instant');
    nextFrame.classList.add('on');
    activeCanvasSlot = nextSlot;
    if (effectiveTheme) applyTheme(effectiveTheme, effectiveMeta.bgPattern, '');

    canvasCleanupTimer = setTimeout(() => {
      if (activeCanvasSlot === nextSlot) {
        prevFrame.classList.add('instant');
        prevFrame.classList.remove('on', 'under', 'top');
        setSlotImage(prevSlot, '');
      }
    }, 200);
  }

  /* ---- PODCAST RENDER (event/250ms driven, ZERO 60fps rAF!) ---- */
  function normalizeBilingualOrder(v) {
    return v === 'target-top' ? 'target-top' : 'original-top';
  }

  function resolvePodLines(cue) {
    if (!cue) return { primary: '', secondary: '', origSlot: 'none' };
    const tr = (cue.translations && cue.translations[state.targetLang]) || '';
    const mode = state.displayMode || 'bilingual';
    if (mode === 'original' || mode === 'en') return { primary: cue.text || '', secondary: '', origSlot: 'primary' };
    if (mode === 'target' || mode === 'zh') return { primary: tr || cue.text || '', secondary: '', origSlot: tr ? 'none' : 'primary' };
    if (state.bilingualOrder === 'target-top' && tr) {
      return { primary: tr, secondary: cue.text || '', origSlot: 'secondary' };
    }
    return { primary: cue.text || '', secondary: tr || '', origSlot: 'primary' };
  }

  function findCueIndexAt(t) {
    const cues = state.cues || [];
    if (!cues.length) return -1;
    let lo = 0, hi = cues.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((cues[mid].startSec || 0) <= t + 0.15) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return ans;
  }

  function normalizeVocabPos(pos) {
    return (pos === 'left' || pos === 'bottom' || pos === 'right') ? pos : 'right';
  }

  function renderPodVocabFocus(cueIdx) {
    const panel = $('#pod-vocab-panel');
    const grid = $('#pod-main-grid');
    const list = $('#pod-vocab-list');
    const cues = state.cues || [];
    const dict = state.vocabDict || {};
    const pos = normalizeVocabPos(state.vocabPanelPosition);
    grid.classList.remove('pos-right', 'pos-left', 'pos-bottom');
    grid.classList.add(`pos-${pos}`);
    if (state.showVocabPanel === false || !Object.keys(dict).length) {
      panel.hidden = true; grid.classList.add('no-vocab'); return;
    }
    panel.hidden = false; grid.classList.remove('no-vocab');
    $('#pod-vocab-badge').textContent = state.vocabLibraryLabel || '词书';
    const filterTag = $('#pod-vocab-filter-tag');
    if (filterTag) {
      const fl = String(state.vocabFilterLabel || '').trim();
      filterTag.textContent = fl;
      filterTag.hidden = !fl;
    }

    const maxCards = pos === 'bottom' ? 5 : 6;
    const picked = [], seen = new Set();
    const pushFrom = (idx, isNow) => {
      const c = cues[idx]; if (!c) return;
      for (const item of extractMatchedWords(c.text, dict)) {
        const k = item.word.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k); picked.push({ ...item, isNow });
        if (picked.length >= maxCards) return;
      }
    };
    pushFrom(cueIdx, true);
    for (let d = 1; d <= 12 && picked.length < maxCards; d++) {
      pushFrom(cueIdx + d, false);
      if (picked.length < maxCards) pushFrom(cueIdx - d, false);
    }
    if (picked.length < maxCards && Array.isArray(state.vocabOrder)) {
      for (const item of state.vocabOrder) {
        const k = String(item.word || '').toLowerCase();
        if (!k || seen.has(k)) continue;
        seen.add(k); picked.push({ ...item, isNow: false });
        if (picked.length >= maxCards) break;
      }
    }
    list.innerHTML = picked.map(it => `
      <div class="vocab-card${it.isNow ? ' is-now' : ''}">
        <div class="vocab-word-row">
          <span class="vocab-word">${escapeHtml(it.word)}</span>
          <span class="vocab-phonetic">${escapeHtml(it.phonetic || '')}</span>
        </div>
        <div class="vocab-meaning">${escapeHtml(it.meaning || '目标词书核心词')}</div>
      </div>
    `).join('');
  }

  function renderPodcastFrame(force = false) {
    if (state.channel !== 'podcast') return;
    document.body.classList.toggle('is-playing', Boolean(state.playing));
    $('#pod-show-name').textContent = state.showTitle || 'WordPaper · 实时播客壁纸';
    $('#pod-ep-title').textContent = state.title || '等待播客播放…';
    $('#pod-state-tag').textContent = state.adSkipping
      ? '正在跳过广告'
      : (state.adBreak ? '动态广告中' : (state.playing ? 'LIVE · 实时同步' : '已暂停'));
    const noticeEl = $('#pod-ad-notice');
    if (noticeEl) {
      const noticeText = String(state.adSkipNotice || '').trim();
      if (noticeText) {
        if (noticeEl.textContent !== noticeText) noticeEl.textContent = noticeText;
        noticeEl.hidden = false;
      } else {
        noticeEl.hidden = true;
        noticeEl.textContent = '';
      }
    }

    const elapsed = state.playing && state.updatedAt
      ? Math.max(0, (Date.now() - state.updatedAt) / 1000) * (Number(state.playbackRate) || 1)
      : 0;
    const audioTime = Math.max(0, (Number(state.currentTime) || 0) + elapsed);
    const liveTime = Math.max(0, audioTime + (Number(state.timeOffset) || 0));
    const cues = state.cues || [];
    const lastEnd = cues.length ? (cues[cues.length - 1].endSec || 0) : 0;
    const dur = Math.max(Number(state.durationSec) || 0, lastEnd, audioTime);

    const timeText = `${fmtTime(audioTime)} / ${fmtTime(dur)}`;
    if (force || timeText !== lastTimeText) {
      lastTimeText = timeText;
      $('#pod-timecode').textContent = timeText;
    }
    const pctStr = (dur > 0 ? Math.max(0, Math.min(100, (audioTime / dur) * 100)) : 0).toFixed(1) + '%';
    if (force || pctStr !== lastPctStr) {
      lastPctStr = pctStr;
      $('#pod-progress-fill').style.width = pctStr;
    }

    if (state.adSkipping || (state.adBreak && cues.length)) {
      const adModeKey = state.adSkipping ? -4 : -3;
      if (force || lastRenderedCueIdx !== adModeKey) {
        lastRenderedCueIdx = adModeKey;
        $('#prev-line').textContent = '';
        const primaryEl = $('#active-primary');
        const secondaryEl = $('#active-secondary');
        primaryEl.classList.remove('kara');
        secondaryEl.classList.remove('kara');
        primaryEl.textContent = state.adSkipping ? '正在定位广告终点并无缝跳过…' : '动态插播广告中';
        secondaryEl.textContent = state.adSkipping
          ? 'Apple ShazamKit 正在精准定位广告终点并自动衔接正文官方字幕'
          : 'Apple ShazamKit 检测到动态广告片段，广告结束后自动精准同步下一句官方字幕';
        $('#next-line-1').textContent = '';
        $('#next-line-2').textContent = '';
        $('#pod-cue-counter').textContent = state.adSkipping
          ? '正在无缝跳过动态广告…'
          : '动态广告插播中 · 正在监听正文恢复…';
        karaCueIdx = -1;
        karaKey = '';
        renderPodVocabFocus(findCueIndexAt(liveTime));
      }
      return;
    }

    if (!cues.length) {
      if (force || lastRenderedCueIdx !== -1) {
        lastRenderedCueIdx = -1;
        $('#prev-line').textContent = '';
        const primaryEl = $('#active-primary');
        const secondaryEl = $('#active-secondary');
        primaryEl.classList.remove('kara');
        secondaryEl.classList.remove('kara');
        primaryEl.textContent = state.title || '播客已就绪';
        secondaryEl.textContent = '当前单集暂无字幕，可在 WordPaper 中一键提取或抓取字幕';
        $('#next-line-1').textContent = '';
        $('#next-line-2').textContent = '';
        $('#pod-cue-counter').textContent = '暂无时间轴字幕';
        karaCueIdx = -1;
        karaKey = '';
        renderPodVocabFocus(-1);
      }
      return;
    }

    const idx = findCueIndexAt(liveTime);
    if (force || idx !== lastRenderedCueIdx) {
      lastRenderedCueIdx = idx;
      const prev = cues[idx - 1], cur = cues[idx], next1 = cues[idx + 1], next2 = cues[idx + 2];
      const lines = resolvePodLines(cur);
      $('#prev-line').textContent = prev ? resolvePodLines(prev).primary : '';
      const card = $('#active-card');
      card.classList.remove('slide-enter'); void card.offsetWidth; card.classList.add('slide-enter');
      const kara = Boolean(cur && cur.words && cur.words.length && lines.origSlot !== 'none');
      const primaryEl = $('#active-primary');
      const secondaryEl = $('#active-secondary');
      if (lines.origSlot === 'secondary') {
        primaryEl.innerHTML = highlightTextHtml(lines.primary, state.vocabDict);
        primaryEl.classList.remove('kara');
        secondaryEl.innerHTML = kara ? karaokeHtml(cur.words, state.vocabDict) : highlightTextHtml(lines.secondary, state.vocabDict);
        secondaryEl.classList.toggle('kara', kara);
      } else if (lines.origSlot === 'primary') {
        primaryEl.innerHTML = kara ? karaokeHtml(cur.words, state.vocabDict) : highlightTextHtml(lines.primary, state.vocabDict);
        primaryEl.classList.toggle('kara', kara);
        secondaryEl.innerHTML = highlightTextHtml(lines.secondary, state.vocabDict);
        secondaryEl.classList.remove('kara');
      } else {
        primaryEl.innerHTML = highlightTextHtml(lines.primary, state.vocabDict);
        primaryEl.classList.remove('kara');
        secondaryEl.innerHTML = highlightTextHtml(lines.secondary, state.vocabDict);
        secondaryEl.classList.remove('kara');
      }
      karaCueIdx = kara ? idx : -1;
      karaKey = '';
      if (kara) tickKaraoke();
      $('#next-line-1').textContent = next1 ? resolvePodLines(next1).primary : '';
      $('#next-line-2').textContent = next2 ? resolvePodLines(next2).primary : '';
      const translatedCount = cues.filter(c => c.translations && c.translations[state.targetLang]).length;
      $('#pod-cue-counter').textContent = `第 ${idx + 1} / ${cues.length} 句 · 已译 ${translatedCount} 句 · 词书匹配 ${Object.keys(state.vocabDict || {}).length} 词`;
      renderPodVocabFocus(idx);
    }
  }

  function syncPodTimer() {
    const needTick = state.channel === 'podcast' && state.playing;
    if (needTick && !podTickTimer) {
      podTickTimer = setInterval(() => renderPodcastFrame(false), 260);
    } else if (!needTick && podTickTimer) {
      clearInterval(podTickTimer);
      podTickTimer = null;
    }
    tickKaraoke();
  }

  /* ---- KARAOKE: highlight the spoken word using Apple's per-word timings.
   *      Wakes exactly at each word boundary (no animation loop -> near-zero CPU). ---- */
  let karaCueIdx = -1;
  let karaKey = '';
  let karaTimer = null;

  function karaokeHtml(words, dict) {
    const map = dict || {};
    return words.map((w, i) => {
      const tok = String(w[2] || '');
      const clean = tok.replace(/^[^A-Za-z']+|[^A-Za-z']+$/g, '').toLowerCase();
      const hl = clean && map[clean] ? ' vocab-hl' : '';
      return `<span class="kw${hl}" data-wi="${i}">${escapeHtml(tok)}</span>`;
    }).join(' ');
  }

  function liveTtmlTime() {
    const elapsed = state.playing && state.updatedAt
      ? Math.max(0, (Date.now() - state.updatedAt) / 1000) * (Number(state.playbackRate) || 1)
      : 0;
    return Math.max(0, (Number(state.currentTime) || 0) + elapsed + (Number(state.timeOffset) || 0));
  }

  function tickKaraoke() {
    clearTimeout(karaTimer);
    karaTimer = null;
    if (state.channel !== 'podcast' || state.adBreak || state.adSkipping || karaCueIdx < 0) return;
    const cue = (state.cues || [])[karaCueIdx];
    if (!cue || !cue.words || !cue.words.length) return;
    const words = cue.words;
    const t = liveTtmlTime();
    let wi = -1;
    if (t >= words[0][0] - 0.05) {
      let lo = 0, hi = words.length - 1;
      wi = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (words[mid][0] <= t + 0.03) { wi = mid; lo = mid + 1; } else hi = mid - 1;
      }
    }
    const key = `${karaCueIdx}:${wi}`;
    if (key !== karaKey) {
      karaKey = key;
      $('#active-card').querySelectorAll('.kw').forEach((s) => {
        const i = Number(s.dataset.wi);
        s.classList.toggle('done', i < wi);
        s.classList.toggle('now', i === wi);
      });
    }
    if (!state.playing) return;
    const next = words[wi + 1];
    const rate = Number(state.playbackRate) || 1;
    const delay = next ? ((next[0] - t) / rate) * 1000 : 250;
    karaTimer = setTimeout(tickKaraoke, Math.max(16, Math.min(400, delay)));
  }

  /* ---- NOVEL AUTO-FIT (binary-search exact typography so dense bilingual pages never clip!) ---- */
  function fitNovelCard() {
    const card = $('#nov-card');
    if (!card || !card.style || typeof card.style.setProperty !== 'function') return;
    const vw = (typeof window !== 'undefined' && Number(window.innerWidth)) || 1440;
    const fontScale = Math.max(0.6, Math.min(2.0, Number(state.fontScale) || 1));
    const n = state.novelData || {};
    const grid = $('#nov-main-grid');
    const isBottom = Boolean(grid && grid.classList && grid.classList.contains('pos-bottom') && !grid.classList.contains('no-vocab'));
    const isBilingual = (n.displayMode || 'original') === 'bilingual'
      && Array.isArray(n.translatedParagraphs) && n.translatedParagraphs.some(Boolean);
    const notesEl = $('#nov-page-notes');
    const hasNotes = Boolean(notesEl && !notesEl.hidden);

    const rawMain = Math.max(19, Math.min(26, vw * 0.0155));
    const baseMain = rawMain * fontScale;
    const baseSub = baseMain * 0.78;
    const basePadY = isBottom ? (hasNotes ? 20 : 24) : 30;
    const basePadX = isBottom ? 34 : 42;
    const baseGap = isBottom ? 13 : 16;
    const baseParaGap = isBilingual ? 6 : 4;

    const applyScale = (s) => {
      const t = Math.max(0, Math.min(1, (1 - s) / (1 - 0.42)));
      const mainFs = Math.max(11, baseMain * s);
      const subFs = Math.max(10, baseSub * s);
      const mainLh = 1.54 - (1.54 - 1.28) * t;
      const subLh = 1.50 - (1.50 - 1.26) * t;
      const gapPx = baseGap - (baseGap - 7) * t;
      const paraGapPx = baseParaGap - (baseParaGap - 2) * t;
      const padYPx = basePadY - (basePadY - 14) * t;
      const padXPx = basePadX - (basePadX - 24) * t;
      card.style.setProperty('--nov-main-fs', `${mainFs.toFixed(2)}px`);
      card.style.setProperty('--nov-sub-fs', `${subFs.toFixed(2)}px`);
      card.style.setProperty('--nov-main-lh', mainLh.toFixed(3));
      card.style.setProperty('--nov-sub-lh', subLh.toFixed(3));
      card.style.setProperty('--nov-gap', `${gapPx.toFixed(1)}px`);
      card.style.setProperty('--nov-para-gap', `${paraGapPx.toFixed(1)}px`);
      card.style.setProperty('--nov-pad-y', `${padYPx.toFixed(1)}px`);
      card.style.setProperty('--nov-pad-x', `${padXPx.toFixed(1)}px`);
    };

    card.style.overflowY = 'hidden';
    applyScale(1.0);
    const ch = Number(card.clientHeight) || 0;
    if (ch <= 0) return;
    if (card.scrollHeight <= card.clientHeight + 1) return;

    let lo = 0.42, hi = 1.0, best = 0.42;
    let fitsAtMin = false;
    applyScale(lo);
    if (card.scrollHeight <= card.clientHeight) {
      fitsAtMin = true;
      for (let step = 0; step < 8; step++) {
        const mid = (lo + hi) * 0.5;
        applyScale(mid);
        if (card.scrollHeight <= card.clientHeight) {
          best = mid;
          lo = mid;
        } else {
          hi = mid;
        }
      }
      applyScale(best);
    } else if (card.scrollHeight <= card.clientHeight + 1) {
      fitsAtMin = true;
    }
    if (!fitsAtMin && card.scrollHeight > card.clientHeight + 1) {
      card.style.overflowY = 'auto';
    }
  }

  /* ---- NOVEL RENDER (only on page/translation/layout/note change -> 0% idle CPU!) ---- */
  function renderNovelView() {
    if (state.channel !== 'novel' || !state.novelData) return;
    const n = state.novelData;
    const order = normalizeBilingualOrder(n.bilingualOrder || state.bilingualOrder);
    const showVocab = (typeof n.showVocabPanel === 'boolean')
      ? n.showVocabPanel
      : (state.showVocabPanel !== false);
    const pos = normalizeVocabPos(n.vocabPanelPosition || state.vocabPanelPosition);
    const filterLabel = String(
      n.vocabFilterLabel !== undefined ? n.vocabFilterLabel : (state.vocabFilterLabel || '')
    ).trim();
    const libLabel = String(n.vocabLibraryLabel || state.vocabLibraryLabel || '词书');
    const pageNotes = Array.isArray(n.pageNotes) ? n.pageNotes.filter(Boolean) : [];
    const fontScaleKey = Math.max(0.6, Math.min(2.0, Number(state.fontScale) || 1)).toFixed(2);
    const notesSig = pageNotes.map(nt => `${nt.id || ''}|${nt.word || ''}|${nt.color || ''}|${nt.updatedAt || ''}|${String(nt.note || '').slice(0, 24)}`).join(';');
    const novelRenderKey = `${state.contentVer}|${order}|${showVocab ? 1 : 0}|${pos}|${filterLabel}|${libLabel}|${fontScaleKey}|${pageNotes.length}|${notesSig}`;
    if (lastNovelVer === novelRenderKey) return;
    lastNovelVer = novelRenderKey;
    $('#nov-book-title').textContent = `${n.title || '小说阅读'}`;
    $('#nov-chapter').textContent = n.chapterTitle || '';
    const pageNum = (Number(n.pageIndex) || 0) + 1;
    const total = Math.max(1, Number(n.totalPages) || 1);
    $('#nov-page-meta').textContent = `第 ${pageNum} / ${total} 页`;
    $('#nov-progress-fill').style.width = `${((pageNum / total) * 100).toFixed(1)}%`;

    const dict = Object.create(null);
    const vocabOrdered = [];
    const seenOrdered = new Set();
    (n.vocabMatches || []).forEach(it => {
      if (!it || !it.word) return;
      const entry = {
        word: it.word,
        phonetic: it.phonetic || '',
        meaning: (it.pos ? it.pos + ' ' : '') + (it.meaning || ''),
        forms: Array.isArray(it.forms) ? it.forms : [],
      };
      const wl = it.word.toLowerCase();
      dict[wl] = entry;
      entry.forms.forEach(f => { if (f) dict[String(f).toLowerCase()] = entry; });
      if (!seenOrdered.has(wl)) { seenOrdered.add(wl); vocabOrdered.push(entry); }
    });

    const noteWordMap = Object.create(null);
    const noteExtraTerms = [];
    pageNotes.forEach(nt => {
      const w = String(nt.word || '').trim();
      if (!w) return;
      const col = normalizeNoteColor(nt.color);
      const wl = w.toLowerCase();
      if (/^[A-Za-z][A-Za-z'-]*$/.test(w)) {
        if (!noteWordMap[wl]) noteWordMap[wl] = col;
        const vEntry = dict[wl];
        if (vEntry) {
          const baseKey = vEntry.word.toLowerCase();
          if (!noteWordMap[baseKey]) noteWordMap[baseKey] = col;
          (vEntry.forms || []).forEach(f => {
            const fl = String(f || '').toLowerCase();
            if (fl && !noteWordMap[fl]) noteWordMap[fl] = col;
          });
        }
      } else {
        noteExtraTerms.push({ term: w, color: col });
      }
    });

    const paras = Array.isArray(n.paragraphs) ? n.paragraphs : [];
    const trans = Array.isArray(n.translatedParagraphs) ? n.translatedParagraphs : [];
    const mode = n.displayMode || 'original';
    const card = $('#nov-card');
    card.classList.remove('slide-enter'); void card.offsetWidth; card.classList.add('slide-enter');

    const pageTextAll = [];
    card.innerHTML = paras.map((p, i) => {
      const tr = trans[i] || '';
      let main = p, sub = '';
      if (mode === 'target') {
        main = tr || p;
      } else if (mode === 'bilingual') {
        if (order === 'target-top' && tr) {
          main = tr;
          sub = p;
        } else {
          main = p;
          sub = tr;
        }
      }
      pageTextAll.push(main, sub);
      return `<div class="novel-para-group">
        <div class="novel-p-main">${highlightTextHtml(main, dict, noteWordMap, noteExtraTerms)}</div>
        ${sub ? `<div class="novel-p-sub">${highlightTextHtml(sub, dict, noteWordMap, noteExtraTerms)}</div>` : ''}
      </div>`;
    }).join('');

    const notesEl = $('#nov-page-notes');
    if (notesEl) {
      if (pageNotes.length) {
        notesEl.hidden = false;
        notesEl.innerHTML = pageNotes.slice(0, 3).map(nt => {
          const col = normalizeNoteColor(nt.color);
          const w = String(nt.word || '').trim();
          const body = String(nt.note || '').trim();
          const wordHtml = w ? `<span class="nov-note-word">${escapeHtml(w)}</span>` : '';
          const sep = (w && body) ? '：' : '';
          const bodyHtml = body ? `<span class="nov-note-text">${escapeHtml(sep + body)}</span>` : '';
          return `<div class="nov-note-pill"><span class="nov-note-dot note-${col}"></span>${wordHtml}${bodyHtml}</div>`;
        }).join('');
      } else {
        notesEl.hidden = true;
        notesEl.innerHTML = '';
      }
    }

    const panel = $('#nov-vocab-panel'), grid = $('#nov-main-grid'), list = $('#nov-vocab-list');
    grid.classList.remove('pos-right', 'pos-left', 'pos-bottom');
    grid.classList.add(`pos-${pos}`);
    const maxCards = pos === 'bottom' ? 5 : 6;
    const hits = [];
    const seenHit = new Set();
    for (const it of extractMatchedWords(pageTextAll.join(' '), dict)) {
      const k = String(it.word || '').toLowerCase();
      if (!k || seenHit.has(k)) continue;
      seenHit.add(k);
      hits.push({ ...it, isNow: true });
      if (hits.length >= maxCards) break;
    }
    if (hits.length < maxCards) {
      for (const it of vocabOrdered) {
        const k = String(it.word || '').toLowerCase();
        if (!k || seenHit.has(k)) continue;
        seenHit.add(k);
        hits.push({ ...it, isNow: false });
        if (hits.length >= maxCards) break;
      }
    }
    if (!showVocab || !hits.length) {
      panel.hidden = true;
      grid.classList.add('no-vocab');
    } else {
      panel.hidden = false;
      grid.classList.remove('no-vocab');
      $('#nov-vocab-badge').textContent = libLabel;
      const filterTag = $('#nov-vocab-filter-tag');
      if (filterTag) {
        filterTag.textContent = filterLabel;
        filterTag.hidden = !filterLabel;
      }
      list.innerHTML = hits.map(it => `
        <div class="vocab-card${it.isNow ? ' is-now' : ''}">
          <div class="vocab-word-row">
            <span class="vocab-word">${escapeHtml(it.word)}</span>
            <span class="vocab-phonetic">${escapeHtml(it.phonetic || '')}</span>
          </div>
          <div class="vocab-meaning">${escapeHtml(it.meaning || '目标词书核心词')}</div>
        </div>
      `).join('');
    }
    fitNovelCard();
  }

  /* ---- WORDS RENDER (only on refresh/theme change -> 0% idle CPU!) ---- */
  function renderWordsView() {
    if (state.channel !== 'words' || !state.wordsData) return;
    if (lastWordsVer === state.contentVer) return;
    lastWordsVer = state.contentVer;
    const w = state.wordsData;
    $('#words-lib-name').textContent = w.libraryName || state.vocabLibraryLabel || 'WordPaper';
    $('#words-subtitle').textContent = w.subtitle || `本组 ${(w.words || []).length} 词`;
    $('#words-date').textContent = w.dateLabel || new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
    const list = Array.isArray(w.words) ? w.words : [];
    const grid = $('#words-grid');
    grid.classList.toggle('two-col', list.length >= 7);
    grid.classList.remove('slide-enter'); void grid.offsetWidth; grid.classList.add('slide-enter');
    grid.innerHTML = list.map(it => `
      <div class="word-row">
        <div class="word-top">
          <span class="word-head">${escapeHtml(it.word || '')}</span>
          ${it.phonetic ? `<span class="word-phon">${escapeHtml(it.phonetic)}</span>` : ''}
          ${it.pos ? `<span class="word-pos">${escapeHtml(it.pos)}</span>` : ''}
        </div>
        ${it.meaning ? `<div class="word-mean">${escapeHtml(it.meaning)}</div>` : ''}
        ${it.example ? `<div class="word-ex">${escapeHtml(it.example)}</div>` : ''}
      </div>
    `).join('');
    const rems = Array.isArray(w.reminders) ? w.reminders.filter(r => r && r.text) : [];
    $('#words-reminders').innerHTML = rems.slice(0, 6).map(r =>
      `<div class="rem-pill">${r.time ? `<b>${escapeHtml(r.time)}</b>` : ''}${escapeHtml(r.text)}</div>`
    ).join('');
    $('#words-custom-text').textContent = w.customText || '点击 WordPaper 顶部「换一组」即可丝滑切换';
  }

  let pollBusy = false;
  let pollQueued = false;
  let lastOwnerPid = '';
  async function pollState() {
    if (pollBusy) { pollQueued = true; return; }
    pollBusy = true;
    try {
      const r = await fetch(`/desktop-live-podcast.json?ver=${encodeURIComponent(state.cuesVer || 0)}&cver=${encodeURIComponent(state.contentVer || 0)}&bgver=${encodeURIComponent(state.bgVer)}`, { cache: 'no-store' });
      if (!r.ok) return;
      const d = await r.json();
      if (!d || !d.ok) return;
      const prevKey = `${state.channel}|${state.displayMode}|${state.bilingualOrder}|${state.targetLang}|${state.cuesVer}|${state.playing}|${state.timeOffset}|${state.adBreak}|${state.adSkipping}|${state.adSkipNotice}|${state.showVocabPanel}|${state.vocabPanelPosition}|${state.vocabFilterLabel}`;
      state.channel = d.channel || 'podcast';
      state.active = Boolean(d.active);
      state.playing = Boolean(d.playing);
      state.title = d.title || '';
      state.showTitle = d.showTitle || '';
      state.currentTime = Number(d.currentTime) || 0;
      state.timeOffset = Number(d.timeOffset) || 0;
      state.adBreak = Boolean(d.adBreak);
      state.adSkipping = Boolean(d.adSkipping);
      state.adSkipNotice = String(d.adSkipNotice || '');
      state.durationSec = Number(d.durationSec) || 0;
      state.playbackRate = Number(d.playbackRate) || 1;
      state.updatedAt = Number(d.updatedAt) || Date.now();
      state.displayMode = d.displayMode || 'bilingual';
      state.bilingualOrder = normalizeBilingualOrder(d.bilingualOrder);
      state.targetLang = d.targetLang || 'zh';
      state.vocabLibraryLabel = d.vocabLibraryLabel || '词书';
      state.showVocabPanel = d.showVocabPanel !== false;
      state.vocabPanelPosition = normalizeVocabPos(d.vocabPanelPosition);
      state.vocabFilterLabel = String(d.vocabFilterLabel || '');
      if (Array.isArray(d.cues)) {
        state.cues = d.cues;
        state.cuesVer = Number(d.cuesVer) || state.cuesVer;
      }
      if (d.vocabDict && typeof d.vocabDict === 'object') state.vocabDict = d.vocabDict;
      if (Array.isArray(d.vocabOrder)) state.vocabOrder = d.vocabOrder;
      if (d.ownerPid) {
        const pidStr = String(d.ownerPid);
        if (lastOwnerPid && pidStr !== lastOwnerPid) {
          state.canvasVer = 0;
          state.canvasContentVer = 0;
          state.contentVer = 0;
          state.remoteContentVer = 0;
          state.bgVer = -1;
        }
        lastOwnerPid = pidStr;
      }
      const incomingContentVer = d.contentVer !== undefined ? (Number(d.contentVer) || 0) : null;
      const staleContent = incomingContentVer !== null && incomingContentVer < (Number(state.contentVer) || 0);
      if (!staleContent) {
        if (d.novelData !== undefined) state.novelData = d.novelData;
        if (d.wordsData !== undefined) state.wordsData = d.wordsData;
        if (incomingContentVer !== null) {
          state.contentVer = incomingContentVer;
          state.remoteContentVer = Math.max(Number(state.remoteContentVer) || 0, incomingContentVer);
        }
      }
      if (d.translating !== undefined) state.translating = Boolean(d.translating);
      if (d.translateStatus !== undefined) state.translateStatus = String(d.translateStatus || '');
      const incomingCanvasVer = Number(d.canvasVer) || 0;
      // Never let a stale in-flight pollState() response regress canvasVer/canvasTheme backwards
      // after a newer SSE live event already advanced the canvas frame (prevents releaseCanvasSlots abort).
      if (d.canvasVer !== undefined && incomingCanvasVer >= (Number(state.canvasVer) || 0)) {
        state.canvasVer = incomingCanvasVer;
        if (d.canvasContentVer !== undefined) state.canvasContentVer = Number(d.canvasContentVer) || 0;
        if (d.canvasTheme && typeof d.canvasTheme === 'object') state.canvasTheme = d.canvasTheme;
        else if (d.theme && typeof d.theme === 'object' && !state.canvasTheme) state.canvasTheme = d.theme;
        if (d.canvasBgPattern !== undefined) state.canvasBgPattern = d.canvasBgPattern || 'none';
        if (d.canvasHasBgImage !== undefined) state.canvasHasBgImage = Boolean(d.canvasHasBgImage);
        if (d.canvasPhotoBg !== undefined) state.canvasPhotoBg = d.canvasPhotoBg || null;
      }
      state.fontScale = Number(d.fontScale) || 1;
      state.layoutOffsetX = Number(d.layoutOffsetX) || 0;
      state.layoutOffsetY = Number(d.layoutOffsetY) || 0;
      document.documentElement.style.setProperty('--pod-scale', String(state.fontScale));
      document.documentElement.style.setProperty('--pod-ox', `${state.layoutOffsetX}vw`);
      document.documentElement.style.setProperty('--pod-oy', `${state.layoutOffsetY}vh`);

      if (d.bgImage !== undefined) {
        state.bgImage = String(d.bgImage || '');
        if (d.bgVer !== undefined) state.bgVer = Number(d.bgVer) || 0;
      }
      const useCanvas = shouldUseCanvas(state.channel);
      applyTheme(useCanvas ? (state.canvasTheme || d.theme) : d.theme, d.bgPattern, useCanvas ? '' : state.bgImage);
      switchView(state.channel);
      syncTranslatePills();
      syncPodTimer();

      const nextKey = `${state.channel}|${state.displayMode}|${state.bilingualOrder}|${state.targetLang}|${state.cuesVer}|${state.playing}|${state.timeOffset}|${state.adBreak}|${state.adSkipping}|${state.adSkipNotice}|${state.showVocabPanel}|${state.vocabPanelPosition}|${state.vocabFilterLabel}`;
      if (state.channel === 'podcast') {
        renderPodcastFrame(prevKey !== nextKey);
      } else if (useCanvas) {
        renderCanvasLayer(state.canvasVer, state.canvasTheme || d.theme, {
          bgPattern: state.canvasBgPattern || d.bgPattern || 'none',
          hasBgImage: state.canvasHasBgImage,
          photoBg: state.canvasPhotoBg,
        });
      } else if (state.channel === 'novel') {
        renderNovelView();
      } else if (state.channel === 'words') {
        renderWordsView();
      }
    } catch {}
    finally {
      pollBusy = false;
      if (pollQueued) { pollQueued = false; pollState(); }
    }
  }

  const FALLBACK_POLL_SSE_MS = 60000;
  const FALLBACK_POLL_OFFLINE_MS = 12000;
  let fallbackPollTimer = null;
  let fallbackPollMs = 0;
  function setFallbackPollInterval(ms) {
    if (fallbackPollTimer && fallbackPollMs === ms) return;
    if (fallbackPollTimer) clearInterval(fallbackPollTimer);
    fallbackPollMs = ms;
    fallbackPollTimer = setInterval(pollState, ms);
  }

  pollState();
  setFallbackPollInterval(FALLBACK_POLL_OFFLINE_MS);
  // Event-driven SSE (< 2ms wakeup on page turn, drag, theme, or podcast cue!) + quiet 60s online / 12s offline fallback
  try {
    const es = new EventSource('/desktop-live-events');
    es.onopen = () => setFallbackPollInterval(FALLBACK_POLL_SSE_MS);
    es.onerror = () => setFallbackPollInterval(FALLBACK_POLL_OFFLINE_MS);
    es.addEventListener('live', (ev) => {
      try {
        const d = JSON.parse(ev.data || '{}');
        let novSseDirty = false;
        if (d) {
          if (d.translating !== undefined) state.translating = Boolean(d.translating);
          if (d.translateStatus !== undefined) state.translateStatus = String(d.translateStatus || '');
          if (d.translating !== undefined || d.translateStatus !== undefined) syncTranslatePills();
          if (d.contentVer !== undefined) state.remoteContentVer = Math.max(Number(state.remoteContentVer) || 0, Number(d.contentVer) || 0);
          if (d.canvasContentVer !== undefined) state.canvasContentVer = Number(d.canvasContentVer) || 0;
          if (d.channel === 'novel') {
            if (d.bilingualOrder !== undefined) {
              const nextOrder = normalizeBilingualOrder(d.bilingualOrder);
              if (state.bilingualOrder !== nextOrder) { state.bilingualOrder = nextOrder; novSseDirty = true; }
              if (state.novelData && typeof state.novelData === 'object' && state.novelData.bilingualOrder !== nextOrder) {
                state.novelData = Object.assign({}, state.novelData, { bilingualOrder: nextOrder });
                novSseDirty = true;
              }
            }
            if (d.showVocabPanel !== undefined) {
              const nextShow = Boolean(d.showVocabPanel);
              if (state.showVocabPanel !== nextShow) { state.showVocabPanel = nextShow; novSseDirty = true; }
              if (state.novelData && typeof state.novelData === 'object' && state.novelData.showVocabPanel !== nextShow) {
                state.novelData = Object.assign({}, state.novelData, { showVocabPanel: nextShow });
                novSseDirty = true;
              }
            }
            if (d.vocabPanelPosition !== undefined) {
              const nextPos = normalizeVocabPos(d.vocabPanelPosition);
              if (state.vocabPanelPosition !== nextPos) { state.vocabPanelPosition = nextPos; novSseDirty = true; }
              if (state.novelData && typeof state.novelData === 'object' && state.novelData.vocabPanelPosition !== nextPos) {
                state.novelData = Object.assign({}, state.novelData, { vocabPanelPosition: nextPos });
                novSseDirty = true;
              }
            }
            if (d.vocabFilterLabel !== undefined) {
              const nextFl = String(d.vocabFilterLabel || '');
              if (state.vocabFilterLabel !== nextFl) { state.vocabFilterLabel = nextFl; novSseDirty = true; }
              if (state.novelData && typeof state.novelData === 'object' && state.novelData.vocabFilterLabel !== nextFl) {
                state.novelData = Object.assign({}, state.novelData, { vocabFilterLabel: nextFl });
                novSseDirty = true;
              }
            }
          }
        }
        if (d && (d.channel === 'words' || d.channel === 'novel') && Number(d.canvasVer) > 0) {
          const channelChanged = state.channel !== d.channel;
          state.channel = d.channel;
          state.canvasVer = Number(d.canvasVer) || state.canvasVer;
          if (shouldUseCanvas(state.channel)) {
            if (d.theme && typeof d.theme === 'object') {
              state.canvasTheme = d.theme;
              if (d.bgPattern !== undefined) state.canvasBgPattern = d.bgPattern || 'none';
              if (d.hasBgImage !== undefined) state.canvasHasBgImage = Boolean(d.hasBgImage);
              if (d.photoBg !== undefined) state.canvasPhotoBg = d.photoBg || null;
            }
            switchView(state.channel);
            renderCanvasLayer(state.canvasVer, d.theme || state.canvasTheme, {
              bgPattern: d.bgPattern !== undefined ? d.bgPattern : state.canvasBgPattern,
              hasBgImage: d.hasBgImage !== undefined ? Boolean(d.hasBgImage) : state.canvasHasBgImage,
              photoBg: d.photoBg !== undefined ? d.photoBg : state.canvasPhotoBg,
            });
            if (!channelChanged && (d.theme || state.canvasTheme)) return;
          } else {
            // Direct novel page turn advanced contentVer past canvasContentVer: drop stale canvas immediately!
            switchView(state.channel);
          }
        }
        if (d && d.channel === 'novel' && novSseDirty && state.channel === 'novel' && !shouldUseCanvas('novel')) {
          renderNovelView();
        }
        if (d && d.channel === 'podcast') {
          let podDirty = false;
          if (d.playing !== undefined && state.playing !== Boolean(d.playing)) { state.playing = Boolean(d.playing); podDirty = true; }
          if (d.adBreak !== undefined && state.adBreak !== Boolean(d.adBreak)) { state.adBreak = Boolean(d.adBreak); podDirty = true; }
          if (d.adSkipping !== undefined && state.adSkipping !== Boolean(d.adSkipping)) { state.adSkipping = Boolean(d.adSkipping); podDirty = true; }
          if (d.adSkipNotice !== undefined && state.adSkipNotice !== String(d.adSkipNotice || '')) { state.adSkipNotice = String(d.adSkipNotice || ''); podDirty = true; }
          if (d.bilingualOrder !== undefined) {
            const nextOrder = normalizeBilingualOrder(d.bilingualOrder);
            if (state.bilingualOrder !== nextOrder) { state.bilingualOrder = nextOrder; podDirty = true; }
          }
          if (d.showVocabPanel !== undefined && state.showVocabPanel !== Boolean(d.showVocabPanel)) { state.showVocabPanel = Boolean(d.showVocabPanel); podDirty = true; }
          if (d.vocabPanelPosition !== undefined) {
            const nextPos = normalizeVocabPos(d.vocabPanelPosition);
            if (state.vocabPanelPosition !== nextPos) { state.vocabPanelPosition = nextPos; podDirty = true; }
          }
          if (d.vocabFilterLabel !== undefined && state.vocabFilterLabel !== String(d.vocabFilterLabel || '')) { state.vocabFilterLabel = String(d.vocabFilterLabel || ''); podDirty = true; }
          if (podDirty && state.channel === 'podcast') {
            syncPodTimer();
            renderPodcastFrame(true);
          }
        }
      } catch {}
      pollState();
    });
  } catch {}
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    let novelResizeTimer = 0;
    window.addEventListener('resize', () => {
      if (state.channel !== 'novel' || !state.novelData || shouldUseCanvas('novel')) return;
      if (novelResizeTimer) return;
      novelResizeTimer = (typeof requestAnimationFrame === 'function')
        ? requestAnimationFrame(() => { novelResizeTimer = 0; fitNovelCard(); })
        : setTimeout(() => { novelResizeTimer = 0; fitNovelCard(); }, 16);
    });
  }
})();
