/* app.js — UI wiring: settings panel, preview, download, live mode, desktop
 * companion. Editorial workbench UI. IIFE -> `App`. */
(function () {
  'use strict';

  function companionCsrfHeaders(extra) {
    const h = Object.assign({}, extra || {});
    try {
      const tok = window.Store && window.Store.csrfToken && window.Store.csrfToken();
      if (tok) h['X-CSRF-Token'] = tok;
    } catch {}
    return h;
  }

  const SIZES = {
    'desktop-1920x1080': { w: 1920, h: 1080, label: '电脑 · 1920×1080' },
    'desktop-2560x1440': { w: 2560, h: 1440, label: '电脑 · 2560×1440 (2K)' },
    'desktop-3840x2160': { w: 3840, h: 2160, label: '电脑 · 3840×2160 (4K)' },
    'custom': { w: 1920, h: 1080, label: '自定义尺寸' },
  };

  const THEMES = {
    cream:  { name: '奶油', bg: '#fff6ea', bg2: '#ffe9d0', ink: '#4a3b2e', sub: '#a68e75', accent: '#ff9d5c', accentSoft: '#ffe0c2', line: 'rgba(74,59,46,0.10)', patternInk: '#eec9a3', blob: true },
    mint:   { name: '薄荷', bg: '#effcf4', bg2: '#dcf6e6', ink: '#1f4536', sub: '#74a08c', accent: '#41c189', accentSoft: '#cdf0de', line: 'rgba(31,69,54,0.10)', patternInk: '#abe3c6', blob: true },
    sky:    { name: '天空', bg: '#eef7fe', bg2: '#dcedfc', ink: '#1e3a52', sub: '#7490a8', accent: '#4f9fe0', accentSoft: '#cfe7fa', line: 'rgba(30,58,82,0.10)', patternInk: '#b0d6f0', blob: true },
    sakura: { name: '樱花', bg: '#fff1f5', bg2: '#fde3ea', ink: '#57222f', sub: '#ae7d8b', accent: '#f1789b', accentSoft: '#fad3de', line: 'rgba(87,34,47,0.10)', patternInk: '#f3b6c7', blob: true },
    liquid: { name: '玻璃', bg: '#f8fbff', bg2: '#dce7f0', ink: '#223242', sub: '#6a7f92', accent: '#7299b8', accentSoft: '#dbe8f2', line: 'rgba(53,79,101,0.12)', patternInk: '#bfd2e0', blob: false, liquid: true },
    pearl:  { name: '珍珠', bg: '#ffffff', bg2: '#f1f1f4', ink: '#2b2b30', sub: '#9a9aa2', accent: '#8e8e93', accentSoft: '#ececf0', line: 'rgba(43,43,48,0.10)', patternInk: '#d6d6db', blob: false, liquid: true },
    night:  { name: '夜空', bg: '#151a2e', bg2: '#1f2745', ink: '#eef1f8', sub: '#8b95b3', accent: '#7aa2f7', accentSoft: '#2a3358', line: 'rgba(238,241,248,0.14)', patternInk: '#3a4670', blob: true },
    forest: { name: '森林', bg: '#12211c', bg2: '#1c332a', ink: '#e8f0ea', sub: '#8fae9f', accent: '#5ec99a', accentSoft: '#234534', line: 'rgba(232,240,234,0.12)', patternInk: '#2e5040', blob: true },
    darkliquid: { name: '墨璃', bg: '#0b0e17', bg2: '#131a2c', ink: '#f2f5fc', sub: '#93a0bd', accent: '#7aa2f7', accentSoft: 'rgba(122,162,247,0.16)', line: 'rgba(242,245,252,0.16)', patternInk: '#2c3a5e', blob: false, liquid: true, dark: true },
  };

  const LIBRARIES = [
    { id: 'jlpt_n5', group: 'japanese', cover: 'jade', edition: 'N5', shortName: 'JLPT N5', icon: 'torii', name: '日语 JLPT N5', desc: '入门核心词', file: 'words_jlpt_n5.json', source: 'JLPT N5 分级 · 开放词表整理' },
    { id: 'jlpt_n4', group: 'japanese', cover: 'jade', edition: 'N4', shortName: 'JLPT N4', icon: 'sakura', name: '日语 JLPT N4', desc: '初级进阶词', file: 'words_jlpt_n4.json', source: 'JLPT N4 分级 · 开放词表整理' },
    { id: 'chuzhong', group: 'english', cover: 'slate', edition: 'JUNIOR', icon: 'backpack', name: '初中', desc: '中考核心词', file: 'words_chuzhong.json', source: 'ECDICT 中考核心' },
    { id: 'gaozhong', group: 'english', cover: 'slate', edition: 'SENIOR', icon: 'cap', name: '高中', desc: '高考核心词', file: 'words_gaozhong.json', source: 'ECDICT 高考核心' },
    { id: 'cet4', group: 'english', cover: 'slate', edition: 'CET 4', icon: 'doc', name: '四级', desc: 'CET4 核心词', file: 'words_cet4.json' },
    { id: 'cet6', group: 'english', cover: 'slate', edition: 'CET 6', icon: 'medal', name: '六级', desc: 'CET6 核心词', file: 'words_cet6.json' },
    { id: 'kaoyan', group: 'english', cover: 'slate', edition: 'GRAD', icon: 'flag', name: '考研', desc: '考研核心词', file: 'words_kaoyan.json' },
    { id: 'ielts', group: 'english', cover: 'ochre', edition: 'IELTS', icon: 'globe', name: '雅思', desc: 'IELTS 核心词', file: 'words_ielts.json' },
    { id: 'toefl', group: 'english', cover: 'ochre', edition: 'TOEFL', icon: 'plane', name: '托福', desc: 'TOEFL 核心词', file: 'words_toefl.json' },
    { id: 'gre', group: 'english', cover: 'ochre', edition: 'GRE', icon: 'bulb', name: 'GRE', desc: 'GRE 核心词', file: 'words_gre.json' },
    { id: 'french', group: 'languages', cover: 'plum', edition: 'FR', icon: 'eiffel', name: '法语', desc: '高频核心词', file: 'words_french.json', source: 'CFDICT 中法词典 · OpenSubtitles 词频' },
    { id: 'spanish', group: 'languages', cover: 'plum', edition: 'ES', icon: 'fan', name: '西班牙语', desc: '高频核心词', file: 'words_spanish.json', source: 'X2CNDICT 西汉词典 · OpenSubtitles 词频' },
    { id: 'custom', group: 'custom', cover: 'neutral', edition: 'MY', icon: 'folder', name: '我的词库', desc: '自己导入的词', file: null },
  ];
  const LIBRARY_GROUPS = [
    { id: 'japanese', name: '日语', detail: 'JLPT 分级' },
    { id: 'english', name: '英语', detail: '升学与留学' },
    { id: 'languages', name: '更多语言', detail: '高频词汇' },
    { id: 'custom', name: '我的词库' },
  ];

  const BG_PATTERNS = [
    { id: 'soft', name: '柔光', icon: '◌' },
    { id: 'blobs', name: '光斑', icon: '○' },
    { id: 'dots', name: '圆点', icon: '●' },
    { id: 'grid', name: '方格', icon: '□' },
    { id: 'diag', name: '斜纹', icon: '◹' },
    { id: 'waves', name: '波浪', icon: '∿' },
    { id: 'none', name: '纯色', icon: '■' },
  ];

  let settings = null;
  const UI_THEMES = new Set(['liquid', 'darkliquid']);
  let companionAction = 'start'; // 'start' | 'control' | 'download' | 'remote'
  let liveTimer = null;
  let clockTimer = null;
  let cycleTimer = null;
  let cyclePage = 'words';
  let libCounts = {};
  let bgImageEl = null; // decoded Image for settings.bgImage (dataURL), kept out of the settings object
  let dragHl = null;    // {kind:'words'|'reminders'|'custom', key?} while dragging — render.js draws an outline
  let selectedWordIndex = null;
  let wordCells = [];   // renderer 返回的精确单词格，用于“点词即编辑”
  let activeLibraryBrowser = null;
  let activeLibraryWords = [];
  let moduleEditing = false;
  let themeTransitionTimer = null;
  let themeTransition = null;
  let queuedUITheme = null;
  const themeSideEffects = { settings: false, liveDesktop: false, companion: false };
  const MODULE_DEFAULTS = {
    left: ['module-library'],
    right: ['module-srs', 'module-plan'],
    top: [
      'top-item-refresh', 'top-item-wallpaper', 'top-item-download', 'top-item-live',
      'wallpaper-palette', 'wallpaper-pattern', 'popover-canvas',
      'popover-reminders', 'popover-custom', 'popover-automation',
    ],
  };

  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));

  /* 弹窗统一走这里关闭：先播一小段落回动画再 hidden，避免"啪一下消失"。
     动画结束时机用 animationend + 兜底定时器，双保险都不会卡住 hidden。 */
  const modalFocusReturn = new WeakMap();
  function rememberModalTrigger(el) {
    if (!el) return;
    const active = document.activeElement;
    if (active && active !== document.body && !el.contains(active)) {
      modalFocusReturn.set(el, active);
    }
  }
  function restoreModalFocus(el) {
    const prev = el && modalFocusReturn.get(el);
    if (prev && prev.isConnected && typeof prev.focus === 'function') {
      try { prev.focus({ preventScroll: true }); } catch {}
    }
    if (el) modalFocusReturn.delete(el);
  }
  function closeModal(el) {
    if (!el || el.hidden) return;
    if (el.classList.contains('modal-closing')) return;
    const card = el.querySelector('.modal-card');
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      el.classList.remove('modal-closing');
      el.hidden = true;
      restoreModalFocus(el);
    };
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const duration = reduced || !card || !el.getAnimations ? 0 : 200;
    if (!duration) { finish(); return; }
    el.classList.add('modal-closing');
    const timer = setTimeout(finish, duration + 40);
    if (card) card.addEventListener('animationend', () => { clearTimeout(timer); finish(); }, { once: true });
  }

  function loadSettings() {
    settings = window.Store.getSettings();
    if (!Object.hasOwn(THEMES, settings.theme)) settings.theme = 'cream';
    settings.uiTheme = UI_THEMES.has(settings.uiTheme) ? settings.uiTheme : 'liquid';
    document.documentElement.dataset.uiTheme = settings.uiTheme;
    // 初中/高中词书已恢复为独立 ECDICT 词库,无需再映射到 JLPT。
  }
  function saveSettings() { window.Store.saveSettings(settings); }

  /* ---------- settings -> UI ---------- */
  function applySettingsToUI() {
    applyUITheme(settings.uiTheme, false);
    $('#sel-size').value = settings.size;
    $('#sel-order').value = settings.order;
    $('#inp-count').value = settings.wordsPerGroup;
    $('#inp-rotate-min').value = settings.rotateMinutes;
    $('#inp-cycle-sec').value = settings.cycleSeconds;
    $('#inp-anti-ms').value = settings.antiTouchMs;
    $('#chk-daily').checked = settings.autoRefreshDaily;
    $('#chk-rotate').checked = settings.rotateEnabled;
    $('#chk-cycle').checked = settings.cycleEnabled;
    $('#chk-phonetic').checked = settings.showPhonetic;
    $('#chk-reminders').checked = settings.showReminders;
    if ($('#chk-srs')) $('#chk-srs').checked = settings.srsEnabled !== false;
    $('#chk-antitouch').checked = settings.antiTouch;
    $('#chk-custom').checked = settings.custom.enabled;
    $('#inp-custom-title').value = settings.custom.title;
    $('#inp-custom-footer').value = settings.custom.footer;
    settings.custom.pos = settings.custom.pos || {};
    // typography
    $('#rng-fontscale').value = settings.fontScale;
    $('#inp-fontscale').value = Math.round(settings.fontScale * 100);
    $('#sel-weight').value = settings.fontWeight;
    $('#sel-fontstyle').value = settings.fontStyle || 'hei';
    $('#rng-spacing').value = settings.letterSpacing;
    $('#rng-lineheight').value = settings.lineHeight;
    updateTypoLabels();
    renderInkPicker();
    applyBgPhotoUI();
    // （位置布局预设已移除，拖拽即可）
    $('#custom-size-row').hidden = settings.size !== 'custom';
    if (settings.size === 'custom') { $('#inp-cw').value = settings.customW || 1920; $('#inp-ch').value = settings.customH || 1080; }
    renderLibraryCards();
    renderThemeSwatches();
    renderPatternPicker();
    syncDependentUI();
  }

  function pauseMidThemeTimers() {
    if (liveDesktopPushTimer) {
      clearTimeout(liveDesktopPushTimer);
      liveDesktopPushTimer = 0;
      themeSideEffects.liveDesktop = true;
    }
    if (petContextTimer) {
      clearTimeout(petContextTimer);
      petContextTimer = null;
      themeSideEffects.companion = true;
    }
  }

  function flushDeferredThemeSideEffects() {
    const needSettings = themeSideEffects.settings;
    const needLive = themeSideEffects.liveDesktop;
    const needCompanion = themeSideEffects.companion;
    themeSideEffects.settings = false;
    themeSideEffects.liveDesktop = false;
    themeSideEffects.companion = false;
    if (needSettings && settings) {
      saveSettings();
    }
    if (needLive && lastSel) {
      scheduleUnifiedLiveDesktop(lastSel, false);
    }
    if (needCompanion) {
      syncCompanionLearningContext();
    }
  }
  window.addEventListener('pagehide', () => {
    flushDeferredThemeSideEffects();
    flushDeferredSrsUI();
    if (window.Store && typeof window.Store.flush === 'function') {
      window.Store.flush().catch(() => {});
    }
  }, { capture: true });

  function applyUITheme(theme, persist, options) {
    const deferSideEffects = Boolean(options && options.deferSideEffects);
    const next = UI_THEMES.has(theme) ? theme : 'liquid';
    const root = document.documentElement;
    settings.uiTheme = next;
    let painted = null;
    if (root.dataset.uiTheme !== next && !root.classList.contains('theme-snapshot')) {
      clearTimeout(themeTransitionTimer);
      root.classList.add('theme-switching');
      themeTransitionTimer = setTimeout(() => root.classList.remove('theme-switching'), 230);
    }
    root.dataset.uiTheme = next;
    $$('.ui-theme-option').forEach(button => {
      const active = button.dataset.uiTheme === next;
      button.classList.toggle('on', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    if (persist) {
      // Liquid is a whole-page visual mode. Enter it with the matching clean
      // wallpaper palette so the proof does not remain a dark/starry island.
      // 暗夜同理:联动「墨璃」壁纸配色,浅色记忆的壁纸不会留在暗夜界面上反差刺眼。
      const pairedWallpaper = next === 'liquid' ? 'pearl' : next === 'darkliquid' ? 'darkliquid' : null;
      if (pairedWallpaper && settings.theme !== pairedWallpaper) {
        settings.theme = pairedWallpaper;
      }
      if (next === 'liquid' || next === 'darkliquid') {
        settings.bgPattern = 'none';
        syncThemeSwatchesState();
        syncPatternPickerState();
      }
      if (deferSideEffects) {
        try { localStorage.setItem('wp:uiTheme', JSON.stringify(next)); } catch {}
        themeSideEffects.settings = true;
        themeSideEffects.liveDesktop = true;
        themeSideEffects.companion = true;
      } else {
        themeSideEffects.settings = false;
        themeSideEffects.liveDesktop = false;
        themeSideEffects.companion = false;
        saveSettings();
      }
      if (lastSel) {
        const page = (lastPaint && lastPaint.page) || 'words';
        paintSelection(lastSel, page, '#preview-canvas', false, { skipLivePush: deferSideEffects });
        if (liveActive) paintLive(page || cyclePage);
      } else {
        painted = refresh(false);
      }
      if (!deferSideEffects) {
        // 界面主题同时驱动桌面小词灵；伴侣未运行时保持静默降级。
        syncCompanionLearningContext();
      }
    }
    document.dispatchEvent(new CustomEvent('wordpaper:ui-theme-change', { detail: { theme: next } }));
    return painted || Promise.resolve();
  }

  // One composed dissolve includes gradients, glass and the newly painted canvas.
  // Keep only the latest click during a capture; never replay a queue of themes.
  function switchUITheme(theme) {
    queuedUITheme = UI_THEMES.has(theme) ? theme : 'liquid';
    if (themeTransition) {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) themeTransition.skipTransition();
      return;
    }
    const next = queuedUITheme;
    queuedUITheme = null;
    const root = document.documentElement;
    if (root.dataset.uiTheme === next) {
      flushDeferredThemeSideEffects();
      return;
    }
    const settle = () => {
      flushDeferredThemeSideEffects();
      document.dispatchEvent(new CustomEvent('wordpaper:ui-theme-settled'));
    };
    if (!document.startViewTransition || document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      applyUITheme(next, true).then(settle);
      return;
    }
    clearTimeout(themeTransitionTimer);
    pauseMidThemeTimers();
    root.classList.remove('theme-switching');
    root.classList.add('theme-snapshot');
    try {
      themeTransition = document.startViewTransition(() => {
        if (lastSel) {
          applyUITheme(next, true, { deferSideEffects: true });
          return undefined;
        }
        return applyUITheme(next, true, { deferSideEffects: true });
      });
    } catch {
      root.classList.remove('theme-snapshot');
      applyUITheme(next, true).then(settle);
      return;
    }
    const transition = themeTransition;
    const finish = () => {
      if (themeTransition !== transition) return;
      themeTransition = null;
      root.classList.remove('theme-snapshot');
      if (queuedUITheme && queuedUITheme !== root.dataset.uiTheme) switchUITheme(queuedUITheme);
      else { queuedUITheme = null; settle(); }
    };
    // Launch the in-memory live desktop wallpaper update immediately once WebKit
    // finishes snapshot capture (~30ms) so the desktop cross-fades in parallel with
    // the main window; disk-heavy saveSettings() and pet-sync.php wait until finished.
    transition.ready.then(() => {
      if (themeTransition !== transition) return;
      if (themeSideEffects.liveDesktop) {
        themeSideEffects.liveDesktop = false;
        if (lastSel) scheduleUnifiedLiveDesktop(lastSel, true);
      }
    }, () => {});
    transition.finished.then(finish, finish);
  }

  function bindInterfaceMotion() {
    const picker = $('#ui-theme-picker');
    let frame = 0;
    const positionPill = () => {
      cancelAnimationFrame(frame);
      const measure = () => {
        const active = picker.querySelector('.ui-theme-option.on');
        if (!active) return;
        picker.style.setProperty('--pill-x', active.offsetLeft + 'px');
        picker.style.setProperty('--pill-y', active.offsetTop + 'px');
        picker.style.setProperty('--pill-width', active.offsetWidth + 'px');
        picker.style.setProperty('--pill-height', active.offsetHeight + 'px');
        picker.classList.add('has-theme-pill');
        requestAnimationFrame(() => picker.classList.add('theme-pill-ready'));
      };
      // Rendering is paused inside the native update callback; awaiting rAF
      // there deadlocks capture until the browser's timeout skips the effect.
      if (document.documentElement.classList.contains('theme-snapshot')) measure();
      else frame = requestAnimationFrame(measure);
    };
    positionPill();
    document.addEventListener('wordpaper:ui-theme-change', positionPill);
    if ('ResizeObserver' in window) new ResizeObserver(positionPill).observe(picker);
    else window.addEventListener('resize', positionPill, { passive: true });

    // Visible by default. Lower cards get one entrance when scrolled into view.
    if (!('IntersectionObserver' in window)) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        if (!reduced.matches) entry.target.classList.add('motion-enter');
        observer.unobserve(entry.target);
      });
    }, { threshold: 0.08 });
    $$('.panel-col > .card').forEach(card => observer.observe(card));
  }

  /* 内容真正换掉时（换一组 / 换词库 / 换配色），旧画面留一张快照淡出，新画面从下方浮上来。
   * 拖拽、滑块等高频重绘不走这里。 */
  let previewSwapPending = false;
  function requestPreviewSwap() { previewSwapPending = true; }
  function startPreviewSwap(disp) {
    previewSwapPending = false;
    const stage = $('#preview-stage');
    if (!stage || !disp.width || !disp.clientWidth || dragHl
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const ghost = document.createElement('canvas');
    ghost.className = 'preview-ghost';
    ghost.width = Math.round(disp.clientWidth * ratio);
    ghost.height = Math.round(disp.clientHeight * ratio);
    ghost.getContext('2d').drawImage(disp, 0, 0, ghost.width, ghost.height);
    Object.assign(ghost.style, {
      left: disp.offsetLeft + 'px', top: disp.offsetTop + 'px',
      width: disp.clientWidth + 'px', height: disp.clientHeight + 'px',
      borderRadius: getComputedStyle(disp).borderRadius,
    });
    stage.querySelectorAll('.preview-ghost').forEach(old => old.remove());
    stage.appendChild(ghost);
    return () => {
      disp.classList.remove('preview-swap-in');
      void disp.offsetWidth;
      disp.classList.add('preview-swap-in');
      ghost.classList.add('out');
      const done = () => ghost.remove();
      ghost.addEventListener('animationend', done, { once: true });
      setTimeout(done, 900);
    };
  }

  function playOnce(el, className) {
    if (!el) return;
    el.classList.remove(className);
    void el.offsetWidth;
    el.classList.add(className);
    el.addEventListener('animationend', () => el.classList.remove(className), { once: true });
  }

  /* Liquid Glass lightweight motion layer.
   * Pure CSS handles hover sheen, specular borders, and spring press feedback
   * on the compositor thread — zero SVG backdrop-filter displacement readbacks,
   * zero pointerover getBoundingClientRect thrashing, and zero pointerup
   * getComputedStyle reflows. */
  function bindLiquidGlassMotion() {
    const hudSrs = $('#hud-srs-pill');
    if (hudSrs) hudSrs.addEventListener('click', openMemoryNotebook);
    const hudPlan = $('#hud-plan-pill');
    if (hudPlan) hudPlan.addEventListener('click', () => {
      const card = $('#module-plan');
      if (!card) return;
      card.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'nearest' });
      playOnce(card, 'card-focus-pulse');
    });
  }

  function updateTypoLabels() {
    const fs = $('#inp-fontscale'); if (fs) fs.value = Math.round(settings.fontScale * 100);
    $('#spacing-val').textContent = settings.letterSpacing + 'px';
    $('#lineheight-val').textContent = Math.round(settings.lineHeight * 100) + '%';
    const cv = $('#count-val'); if (cv) cv.textContent = settings.wordsPerGroup + ' 词';
  }

  function syncDependentUI() {
    $('#rotate-min-row').style.display = settings.rotateEnabled ? '' : 'none';
    $('#cycle-sec-row').style.display = settings.cycleEnabled ? '' : 'none';
    $('#anti-ms-row').style.display = settings.antiTouch ? '' : 'none';
    $('#custom-fields').style.display = settings.custom.enabled ? '' : 'none';
    const customDot = $('#topbar-custom-dot');
    if (customDot) customDot.hidden = !settings.custom.enabled;
    const autoDot = $('#topbar-auto-dot');
    if (autoDot) autoDot.hidden = !(settings.rotateEnabled || settings.cycleEnabled);
    const photoDot = $('#topbar-photo-dot');
    if (photoDot) photoDot.hidden = !settings.bgImage;
  }

  function bindControls() {
    const menu = $('#workspace-tools-toggle');
    const topbar = menu.closest('.topbar');
    const panel = $('#workspace-settings-panel');
    const narrowHeader = window.matchMedia('(max-width: 840px)');
    function setToolsExpanded(expanded) {
      panel.hidden = !expanded;
      menu.setAttribute('aria-expanded', String(expanded));
      menu.setAttribute('aria-controls', Store.isGuest() ? 'workspace-tools' : (narrowHeader.matches ? 'workspace-settings-panel workspace-tools' : 'workspace-settings-panel'));
      topbar.classList.toggle('compact-tools', narrowHeader.matches && !expanded);
    }
    setToolsExpanded(false);
    narrowHeader.addEventListener('change', () => setToolsExpanded(false));
    menu.addEventListener('click', () => setToolsExpanded(menu.getAttribute('aria-expanded') !== 'true'));
    panel.addEventListener('click', event => {
      if (event.target.closest('button, a')) setToolsExpanded(false);
    });
    for (const dialog of [$('#model-dialog'), $('#speech-dialog')]) {
      dialog.addEventListener('close', () => menu.focus({ preventScroll: true }));
    }
    document.addEventListener('pointerdown', event => {
      if (!panel.hidden && !topbar.contains(event.target)) setToolsExpanded(false);
    });
    topbar.addEventListener('focusout', event => {
      if (!panel.hidden && event.relatedTarget && !topbar.contains(event.relatedTarget)) setToolsExpanded(false);
    });
    topbar.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !panel.hidden) {
        setToolsExpanded(false);
        menu.focus();
      }
    });
    const topPopovers = [
      $('#wallpaper-palette'),
      $('#wallpaper-pattern'),
      $('#popover-canvas'),
      $('#popover-reminders'),
      $('#popover-custom'),
      $('#popover-automation'),
    ].filter(Boolean);
    topPopovers.forEach(disclosure => {
      disclosure.addEventListener('toggle', () => {
        if (!disclosure.open) return;
        topPopovers.forEach(other => { if (other !== disclosure) other.open = false; });
        if (!panel.hidden) setToolsExpanded(false);
      });
      disclosure.addEventListener('keydown', event => {
        if (event.key === 'Escape' && disclosure.open) {
          disclosure.open = false;
          disclosure.querySelector('summary').focus({ preventScroll: true });
        }
      });
    });
    document.addEventListener('pointerdown', event => {
      topPopovers.forEach(disclosure => {
        if (disclosure.open && !disclosure.contains(event.target)) disclosure.open = false;
      });
    });
    $$('.ui-theme-option').forEach(button => button.addEventListener('click', () => {
      switchUITheme(button.dataset.uiTheme);
    }));
    // Native snapshots suppress hit-testing of captured DOM (including the
    // picker) and retarget pointer clicks to <html>. Preserve this one visible
    // selector's input while dissolving; normal/keyboard clicks use its buttons.
    document.addEventListener('click', event => {
      if (!themeTransition || event.target !== document.documentElement || !event.detail) return;
      const button = $$('.ui-theme-option').find(option => {
        const r = option.getBoundingClientRect();
        return event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
      });
      if (button) { button.focus({ preventScroll: true }); switchUITheme(button.dataset.uiTheme); }
    });
    $('#sel-size').addEventListener('change', e => { settings.size = e.target.value; $('#custom-size-row').hidden = settings.size !== 'custom'; commit(); });
    $('#inp-cw').addEventListener('change', e => { settings.customW = clampInt(e.target.value, 100, 8000, 1920); commit(); });
    $('#inp-ch').addEventListener('change', e => { settings.customH = clampInt(e.target.value, 100, 8000, 1080); commit(); });
    $('#sel-order').addEventListener('change', e => { settings.order = e.target.value; commit(); });
    $('#inp-count').addEventListener('input', e => {
      if (e.target.value === '') return;
      settings.wordsPerGroup = normalizeWordCount(e.target.value);
      e.target.value = settings.wordsPerGroup;
      updateTypoLabels(); commit(true); syncCompanionLearningContext();
    });
    $('#inp-count').addEventListener('change', e => {
      if (e.target.value !== '') return;
      e.target.value = settings.wordsPerGroup;
    });
    $('#chk-daily').addEventListener('change', e => { settings.autoRefreshDaily = e.target.checked; commit(); });
    $('#chk-rotate').addEventListener('change', e => { settings.rotateEnabled = e.target.checked; syncDependentUI(); commit(); });
    $('#inp-rotate-min').addEventListener('change', e => { settings.rotateMinutes = clampInt(e.target.value, 1, 720, 30); commit(); });
    $('#chk-cycle').addEventListener('change', e => { settings.cycleEnabled = e.target.checked; syncDependentUI(); commit(); });
    $('#inp-cycle-sec').addEventListener('change', e => { settings.cycleSeconds = clampInt(e.target.value, 5, 3600, 120); commit(); });
    $('#chk-phonetic').addEventListener('change', e => { settings.showPhonetic = e.target.checked; commit(); });
    $('#chk-reminders').addEventListener('change', e => { settings.showReminders = e.target.checked; commit(); syncCompanionLearningContext(); });
    $('#chk-antitouch').addEventListener('change', e => { settings.antiTouch = e.target.checked; syncDependentUI(); commit(); });
    $('#inp-anti-ms').addEventListener('change', e => { settings.antiTouchMs = clampInt(e.target.value, 300, 5000, 1200); commit(); });
    $('#chk-custom').addEventListener('change', e => { settings.custom.enabled = e.target.checked; syncDependentUI(); commit(); });
    // 记忆复习 (SRS)
    const chkSrs = $('#chk-srs');
    if (chkSrs) chkSrs.addEventListener('change', e => {
      settings.srsEnabled = e.target.checked;
      updateSrsUI(); commit();
      if (e.target.checked) syncPetMemoryEvents();
    });
    const memoryBtn = $('#btn-open-memory');
    if (memoryBtn) memoryBtn.addEventListener('click', openMemoryNotebook);
    const petMemoryBtn = $('#btn-pet-memory');
    if (petMemoryBtn) petMemoryBtn.addEventListener('click', openMemoryNotebook);
    const noticeBtn = $('#btn-enable-srs-notice');
    if (noticeBtn) noticeBtn.addEventListener('click', enableSrsNotifications);
    $('#inp-custom-title').addEventListener('input', e => { settings.custom.title = e.target.value; commit(true); });
    $('#inp-custom-footer').addEventListener('input', e => { settings.custom.footer = e.target.value; commit(true); });

    // typography
    const setFontScale = value => {
      settings.fontScale = clampNumber(value, 0.7, 1.7, 1);
      $('#rng-fontscale').value = settings.fontScale;
      updateTypoLabels(); commit(true);
    };
    $('#rng-fontscale').addEventListener('input', e => setFontScale(Number(e.target.value)));
    $('#inp-fontscale').addEventListener('input', e => {
      if (e.target.value !== '') setFontScale(Number(e.target.value) / 100);
    });
    $('#inp-fontscale').addEventListener('change', e => {
      if (e.target.value === '') e.target.value = Math.round(settings.fontScale * 100);
    });
    $('#sel-weight').addEventListener('change', e => { settings.fontWeight = Number(e.target.value); commit(); });
    $('#sel-fontstyle').addEventListener('change', e => { settings.fontStyle = e.target.value; commit(); });
    $('#rng-spacing').addEventListener('input', e => { settings.letterSpacing = Number(e.target.value); updateTypoLabels(); commit(true); });
    $('#rng-lineheight').addEventListener('input', e => { settings.lineHeight = Number(e.target.value); updateTypoLabels(); commit(true); });

    // （位置布局预设已移除，拖拽即可）

    const refreshTop = $('#btn-refresh'); if (refreshTop) refreshTop.addEventListener('click', async () => {
      if (window.MediaChannels && window.MediaChannels.getActiveChannel() === 'novel') {
        requestPreviewSwap();
        await window.MediaChannels.turnNovelPage(1);
        return;
      }
      requestPreviewSwap(); await refresh(true); toast('已换一组新单词');
    });
    const downloadTop = $('#btn-download'); if (downloadTop) downloadTop.addEventListener('click', downloadPNG);
    const liveBtn = $('#btn-live'); if (liveBtn) liveBtn.addEventListener('click', enterLive);
    $('#btn-exit-live').addEventListener('click', exitLive);
    const wallpaperTop = $('#btn-set-wallpaper'); if (wallpaperTop && !Store.isGuest()) wallpaperTop.addEventListener('click', setDesktopWallpaper);
    // preview meta-bar duplicates (快速出壁纸，滚到中部也能直接操作)
    const r2 = $('#btn-refresh2'); if (r2) r2.addEventListener('click', async () => {
      playOnce(r2, 'is-spinning');
      requestPreviewSwap();
      await refresh(true);
      toast('已换一组新单词');
    });
    const d2 = $('#btn-download2'); if (d2) d2.addEventListener('click', downloadPNG);
    const w2 = $('#btn-set-wallpaper2'); if (w2 && !Store.isGuest()) w2.addEventListener('click', setDesktopWallpaper);
    // import modal (button-triggered popup)
    const modal = $('#import-modal');
    const openImport = $('#btn-open-import');
    if (openImport && modal) openImport.addEventListener('click', () => { modal.hidden = false; });
    const closeImport = $('#btn-close-import');
    if (closeImport && modal) closeImport.addEventListener('click', () => closeModal(modal));
    if (modal) modal.addEventListener('click', e => { if (e.target === modal) closeModal(modal); });
    const libraryModal = $('#library-modal');
    const closeLibrary = $('#btn-close-library');
    if (closeLibrary && libraryModal) closeLibrary.addEventListener('click', closeLibraryBrowser);
    if (libraryModal) libraryModal.addEventListener('click', e => { if (e.target === libraryModal) closeLibraryBrowser(); });
    const memoryModal = $('#memory-modal');
    const closeMemory = $('#btn-close-memory');
    if (closeMemory) closeMemory.addEventListener('click', closeMemoryNotebook);
    if (memoryModal) memoryModal.addEventListener('click', e => { if (e.target === memoryModal) closeMemoryNotebook(); });
    const librarySearch = $('#library-search');
    if (librarySearch) librarySearch.addEventListener('input', scheduleLibrarySearch);
    const markVisibleKnown = $('#btn-mark-visible-known');
    if (markVisibleKnown) markVisibleKnown.addEventListener('click', markVisibleWordsKnown);
    const clearKnown = $('#btn-clear-known');
    if (clearKnown) clearKnown.addEventListener('click', clearLibraryScreening);
    const browseSelected = $('#btn-browse-selected-library');
    if (browseSelected) browseSelected.addEventListener('click', () => {
      const lib = LIBRARIES.find(item => item.id === settings.library);
      if (lib) openLibraryBrowser(lib);
    });
    const extraOverlays = ['#dl-modal', '#media-picker-modal', '#media-vocab-modal', '#pet-studio-modal', '#novel-notes-modal'];
    const overlayObserver = typeof MutationObserver === 'function' ? new MutationObserver(records => {
      for (const rec of records) {
        if (rec.target && !rec.target.hidden) rememberModalTrigger(rec.target);
      }
    }) : null;
    [modal, libraryModal, memoryModal, ...extraOverlays.map(sel => $(sel))].filter(Boolean).forEach(ov => {
      if (overlayObserver) overlayObserver.observe(ov, { attributes: true, attributeFilter: ['hidden'] });
    });
    const petStudioModal = $('#pet-studio-modal');
    if (petStudioModal) petStudioModal.addEventListener('click', e => { if (e.target === petStudioModal) closeModal(petStudioModal); });
    const novelNotesModal = $('#novel-notes-modal');
    if (novelNotesModal) novelNotesModal.addEventListener('click', e => { if (e.target === novelNotesModal) closeModal(novelNotesModal); });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (modal && !modal.hidden) closeModal(modal);
      if (libraryModal && !libraryModal.hidden) closeLibraryBrowser();
      if (memoryModal && !memoryModal.hidden) closeMemoryNotebook();
      const dlM = $('#dl-modal'); if (dlM && !dlM.hidden) closeDlModal();
      const mpM = $('#media-picker-modal'); if (mpM && !mpM.hidden) closeModal(mpM);
      const mvM = $('#media-vocab-modal'); if (mvM && !mvM.hidden) closeModal(mvM);
      if (petStudioModal && !petStudioModal.hidden) closeModal(petStudioModal);
    });
    const libFilter = $('#library-filter');
    if (libFilter) libFilter.addEventListener('input', renderLibraryCards);
    if (!Store.isGuest()) bindCompanionControls();

    bindImport();
    bindReminders();
    bindBgPhoto();
    bindWordInspector();
    bindDrag();
    bindStageResize();
  }

  function bindCompanionControls() {
    const companionBtn = $('#btn-companion');
    if (companionBtn) companionBtn.addEventListener('click', handleCompanionAction);
    // 换词特效下拉:选中即存 localStorage 并触发 pet-sync,下次换词生效。
    const petFx = $('#sel-pet-transition');
    if (petFx) {
      petFx.value = settings.petTransition || 'dissolve-pop';
      petFx.addEventListener('change', () => {
        settings.petTransition = petFx.value;
        saveSettings();
        syncCompanionLearningContext();
        toast('换词特效：' + petFx.options[petFx.selectedIndex].text);
      });
    }
    $('#sel-pet-mode')?.addEventListener('change', event => {
      mutatePetWindow('pet-mode.php?mode=' + encodeURIComponent(event.target.value));
    });
    // 壁纸/预览同步总闸:默认开。关掉后壁纸/预览回退各自独立随机,不再跟随小词灵。
    const petSyncToggle = $('#chk-pet-sync');
    if (petSyncToggle) {
      petSyncToggle.checked = settings.petWallpaperSync !== false;
      petSyncToggle.addEventListener('change', () => {
        settings.petWallpaperSync = petSyncToggle.checked;
        saveSettings();
        if (!petSyncToggle.checked) petSyncedSel = null;   // 关掉立即脱离小词灵词
        syncCompanionLearningContext();   // 推给 companion（决定壁纸词源）
        if (petSyncToggle.checked) syncPetCurrent();      // 打开立即对齐一次
        else refresh(false);                              // 关闭后按本地逻辑重绘
        toast(petSyncToggle.checked ? '已开启：壁纸/预览跟随小词灵' : '已关闭：壁纸/预览独立随机');
      });
    }
    const companionTop = $('#btn-companion-top');
    if (companionTop) companionTop.addEventListener('click', enableCompanion);
    const petBtn = $('#btn-pet-toggle');
    if (petBtn) petBtn.addEventListener('click', togglePet);
    const dl = $('#btn-companion-dl');
    if (dl) dl.addEventListener('click', e => { e.preventDefault(); downloadCompanion(); });
    const dlClose = $('#btn-close-dl');
    if (dlClose) dlClose.addEventListener('click', closeDlModal);
    const dlModal = $('#dl-modal');
    if (dlModal) dlModal.addEventListener('click', e => { if (e.target === dlModal) closeDlModal(); });
    const petDock = $('#btn-pet-dock');
    // 入口始终留在 8770 工作台；根据本机状态分发为启动、召唤/隐藏或下载。
    if (petDock) petDock.addEventListener('click', handleCompanionAction);

    syncCompanionButton();
    const checkPet = () => { if (!document.hidden && (companionUp || companionAction === 'start')) syncCompanionButton(true); };
    window.addEventListener('focus', checkPet);
    document.addEventListener('visibilitychange', checkPet);
    setInterval(checkPet, 5000);
  }

  /* ---------- ordered module layout (sidebars + topbar tools) ---------- */
  function moduleColumns() {
    return {
      left: $('.panel-left .panel-col'),
      right: $('.panel-right .panel-col'),
      top: $('#topbar-wallpaper-actions'),
    };
  }
  function normalizeModuleLayout(saved) {
    const validSide = new Set(MODULE_DEFAULTS.left.concat(MODULE_DEFAULTS.right));
    const validTop = new Set(MODULE_DEFAULTS.top);
    const result = { left: [], right: [], top: [] };
    const usedSide = new Set(), usedTop = new Set();
    ['left', 'right'].forEach(side => {
      (saved && Array.isArray(saved[side]) ? saved[side] : []).forEach(id => {
        if (validSide.has(id) && !usedSide.has(id)) { result[side].push(id); usedSide.add(id); }
      });
    });
    ['left', 'right'].forEach(side => MODULE_DEFAULTS[side].forEach(id => {
      if (!usedSide.has(id)) { result[side].push(id); usedSide.add(id); }
    }));
    (saved && Array.isArray(saved.top) ? saved.top : []).forEach(id => {
      if (validTop.has(id) && !usedTop.has(id)) { result.top.push(id); usedTop.add(id); }
    });
    MODULE_DEFAULTS.top.forEach(id => {
      if (!usedTop.has(id)) { result.top.push(id); usedTop.add(id); }
    });
    return result;
  }
  function syncEmptySidebars() {
    const wb = $('#workspace-view');
    const cols = moduleColumns();
    if (!wb || !cols.left || !cols.right) return;
    const countVisible = col => Array.from(col.querySelectorAll(':scope > .module-card'))
      .filter(el => el.id !== 'module-typography' && !el.hidden && !el.classList.contains('module-hidden')).length;
    const leftEmpty = countVisible(cols.left) === 0;
    const rightEmpty = countVisible(cols.right) === 0;
    const changed = wb.classList.toggle('left-empty', leftEmpty) !== leftEmpty
      || wb.classList.toggle('right-empty', rightEmpty) !== rightEmpty;
    wb.classList.toggle('left-empty', leftEmpty);
    wb.classList.toggle('right-empty', rightEmpty);
    if (lastPaint) requestAnimationFrame(() => repaintPreview());
    return changed;
  }
  function applyModuleLayout(saved) {
    const columns = moduleColumns(), layout = normalizeModuleLayout(saved);
    ['left', 'right', 'top'].forEach(zone => layout[zone].forEach(id => {
      const node = document.getElementById(id);
      if (node && columns[zone]) columns[zone].appendChild(node);
    }));
    syncEmptySidebars();
  }
  function saveModuleLayout() {
    const columns = moduleColumns(), layout = { left: [], right: [], top: [] };
    ['left', 'right'].forEach(side => {
      if (!columns[side]) return;
      layout[side] = Array.from(columns[side].querySelectorAll(':scope > .module-card')).map(card => card.id);
    });
    if (columns.top) {
      layout.top = Array.from(columns.top.querySelectorAll(':scope > .topbar-item')).map(item => item.id);
    }
    window.Store.write('moduleLayout', layout);
  }

  /* ---------- 隐藏 / 恢复模块（侧栏 + 顶栏统一支持删除与添加） ----------
   * 整理模式下每张侧栏卡和每个顶栏工具右上角有「✕」可移除，
   * 被移除的项目收进左栏顶部的恢复托盘，点「+」即可添加回来。隐藏不影响其设置。 */
  function moduleTitle(card) {
    if (!card) return '';
    if (card.dataset && card.dataset.moduleLabel) return card.dataset.moduleLabel;
    const head = card.querySelector('h2, summary');
    if (!head) return card.id.replace(/^module-/, '');
    const clone = head.cloneNode(true);
    clone.querySelectorAll('.h-emoji, .module-grip, .module-hide-btn, .topbar-hide-btn, button, select, input').forEach(n => n.remove());
    return (clone.textContent || '').replace(/\s+/g, ' ').trim() || card.id.replace(/^module-/, '');
  }
  function readHiddenModules() {
    const v = window.Store.read('hiddenModules', []);
    return Array.isArray(v) ? v.filter(id => document.getElementById(id)) : [];
  }
  function refreshModuleTray() {
    const tray = $('#module-tray'), list = $('#module-tray-list');
    if (!tray || !list) return;
    const hidden = readHiddenModules();
    list.innerHTML = '';
    hidden.forEach(id => {
      const card = document.getElementById(id); if (!card) return;
      const chip = document.createElement('span');
      chip.className = 'module-tray-item';
      const label = document.createElement('span'); label.textContent = moduleTitle(card);
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'restore'; btn.textContent = '+';
      btn.title = `添加「${moduleTitle(card)}」`; btn.setAttribute('aria-label', `添加 ${moduleTitle(card)}`);
      btn.addEventListener('click', () => restoreModule(id));
      chip.appendChild(label); chip.appendChild(btn);
      list.appendChild(chip);
    });
    tray.hidden = !(moduleEditing && hidden.length);
  }
  function applyHiddenModules() {
    const hidden = new Set(readHiddenModules());
    $$('.module-card, .topbar-item').forEach(el => el.classList.toggle('module-hidden', hidden.has(el.id)));
    refreshModuleTray();
    syncEmptySidebars();
  }
  function hideModule(id) {
    const card = document.getElementById(id); if (!card) return;
    if (card.tagName === 'DETAILS') card.open = false;
    const hidden = readHiddenModules();
    if (!hidden.includes(id)) hidden.push(id);
    window.Store.write('hiddenModules', hidden);
    applyHiddenModules();
    toast(`已移除「${moduleTitle(card)}」，整理模式下点左侧托盘的 + 可重新添加`);
  }
  function restoreModule(id) {
    window.Store.write('hiddenModules', readHiddenModules().filter(x => x !== id));
    applyHiddenModules();
    const card = document.getElementById(id);
    if (card) toast(`已添加「${moduleTitle(card)}」`);
  }
  function toggleModuleEditing(force) {
    moduleEditing = force == null ? !moduleEditing : !!force;
    document.body.classList.toggle('layout-editing', moduleEditing);
    if (moduleEditing) $$('.topbar-popover[open]').forEach(d => { d.open = false; });
    const edit = $('#btn-layout-edit'), reset = $('#btn-layout-reset');
    if (edit) edit.innerHTML = moduleEditing ? '<svg class="ic duotone" aria-hidden="true"><use href="#u-check"/></svg>' : '<svg class="ic duotone" aria-hidden="true"><use href="#u-layout"/></svg>';
    if (reset) reset.hidden = !moduleEditing;
    if (!moduleEditing) saveModuleLayout();
    refreshModuleTray();
    syncEmptySidebars();
  }
  function moduleColumnAt(clientX, clientY) {
    return document.elementsFromPoint(clientX, clientY)
      .map(node => node.closest && node.closest('.panel-col'))
      .find(Boolean) || null;
  }
  /* ---------- 平滑拖拽整理模块 ----------
   * 旧实现把被拖的卡每次 mousemove 都真实插回 DOM,还对每张卡 getBoundingClientRect ——
   * 整列不停 reflow,卡片也只是 teleport 不跟手,所以很卡。改成「浮动拖拽」:
   * 被拖卡片 position:fixed 跟指针走(transform 合成,不触发 reflow);原位置留虚线占位块;
   * 其它卡用 FLIP 平滑让位;坐标每帧 rAF 只算一次。 */
  let moduleDrag = null;   // {card, ph, grabDX, grabDY, origL, origT, x, y, raf, isTouch}
  function visibleColumnCards(col) {
    return Array.from(col.querySelectorAll(':scope > .module-card'))
      .filter(c => c !== (moduleDrag && moduleDrag.card) && !c.classList.contains('module-hidden'));
  }
  function stepModuleFloatDrag() {
    moduleDrag.raf = 0;
    const d = moduleDrag; if (!d) return;
    d.card.style.transform = `translate(${d.x - d.grabDX - d.origL}px, ${d.y - d.grabDY - d.origT}px)`;
    const col = moduleColumnAt(d.x, d.y);
    $$('.panel-col').forEach(c => c.classList.toggle('layout-drop-target', c === col));
    if (!col) return;
    let before = null;
    for (const c of visibleColumnCards(col)) {
      const r = c.getBoundingClientRect();
      if (d.y < r.top + r.height / 2) { before = c; break; }
    }
    const already = (before && d.ph.nextSibling === before) || (!before && d.ph.parentNode === col && !d.ph.nextSibling);
    if (d.ph.parentNode === col && already) return;   // 占位块已在目标位,不动,避免多余 reflow
    flipMovePlaceholder(col, before);
  }
  function flipMovePlaceholder(col, before) {
    const d = moduleDrag; if (!d) return;
    const movers = $$('.panel-col .module-card').filter(c => c !== d.card && !c.classList.contains('module-hidden'));
    const first = new Map(movers.map(c => [c, c.getBoundingClientRect().top]));
    if (before) col.insertBefore(d.ph, before); else col.appendChild(d.ph);
    movers.forEach(c => {
      const dy = first.get(c) - c.getBoundingClientRect().top;
      if (!dy) return;
      c.style.transition = 'none';
      c.style.transform = `translateY(${dy}px)`;
      requestAnimationFrame(() => { c.style.transition = 'transform .18s cubic-bezier(.2,.75,.25,1)'; c.style.transform = ''; });
    });
  }
  function dropModuleFloatDrag() {
    const d = moduleDrag; if (!d) return;
    if (d.ph.parentNode) d.ph.parentNode.insertBefore(d.card, d.ph);
    d.ph.remove();
    d.card.classList.remove('module-drag-float');
    d.card.style.width = ''; d.card.style.left = ''; d.card.style.top = ''; d.card.style.transform = '';
    $$('.panel-col').forEach(c => c.classList.remove('layout-drop-target'));
    $$('.panel-col .module-card').forEach(c => { c.style.transition = ''; c.style.transform = ''; });
    moduleDrag = null;
    saveModuleLayout();
    syncEmptySidebars();
  }
  function startModuleFloatDrag(card, event, isTouch) {
    const pt = isTouch ? event.touches[0] : event;
    const rect = card.getBoundingClientRect();
    const ph = document.createElement('div');
    ph.className = 'module-placeholder';
    ph.style.height = rect.height + 'px';
    card.parentNode.insertBefore(ph, card);
    card.classList.add('module-drag-float');
    card.style.width = rect.width + 'px';
    card.style.left = rect.left + 'px';
    card.style.top = rect.top + 'px';
    moduleDrag = { card, ph, grabDX: pt.clientX - rect.left, grabDY: pt.clientY - rect.top, origL: rect.left, origT: rect.top, x: pt.clientX, y: pt.clientY, raf: 0, isTouch };
    card.style.transform = 'translate(0px, 0px)';
    const move = e => {
      const p = isTouch ? e.touches[0] : e;
      if (!p) return;
      if (isTouch) e.preventDefault();
      moduleDrag.x = p.clientX; moduleDrag.y = p.clientY;
      if (!moduleDrag.raf) moduleDrag.raf = requestAnimationFrame(stepModuleFloatDrag);
    };
    const end = () => {
      document.removeEventListener(isTouch ? 'touchmove' : 'mousemove', move);
      if (moduleDrag && moduleDrag.raf) { cancelAnimationFrame(moduleDrag.raf); moduleDrag.raf = 0; }
      dropModuleFloatDrag();
    };
    document.addEventListener(isTouch ? 'touchmove' : 'mousemove', move, { passive: false });
    document.addEventListener(isTouch ? 'touchend' : 'mouseup', end, { once: true });
    if (isTouch) document.addEventListener('touchcancel', end, { once: true });
  }
  /* ---------- 顶栏工具平滑水平拖拽重排 ---------- */
  let topbarDrag = null;
  function visibleTopbarItems(bar) {
    return Array.from(bar.querySelectorAll(':scope > .topbar-item'))
      .filter(el => el !== (topbarDrag && topbarDrag.item) && !el.classList.contains('module-hidden') && el.offsetParent !== null);
  }
  function stepTopbarDrag() {
    topbarDrag.raf = 0;
    const d = topbarDrag; if (!d) return;
    d.item.style.transform = `translate(${d.x - d.grabDX - d.origL}px, ${d.y - d.grabDY - d.origT}px)`;
    let before = null;
    for (const el of visibleTopbarItems(d.bar)) {
      const r = el.getBoundingClientRect();
      if (d.x < r.left + r.width / 2) { before = el; break; }
    }
    const already = (before && d.ph.nextSibling === before) || (!before && d.ph.parentNode === d.bar && !d.ph.nextSibling);
    if (d.ph.parentNode === d.bar && already) return;
    const movers = visibleTopbarItems(d.bar);
    const first = new Map(movers.map(el => [el, el.getBoundingClientRect().left]));
    if (before) d.bar.insertBefore(d.ph, before); else d.bar.appendChild(d.ph);
    movers.forEach(el => {
      const dx = first.get(el) - el.getBoundingClientRect().left;
      if (!dx) return;
      el.style.transition = 'none';
      el.style.transform = `translateX(${dx}px)`;
      requestAnimationFrame(() => { el.style.transition = 'transform .18s cubic-bezier(.2,.75,.25,1)'; el.style.transform = ''; });
    });
  }
  function dropTopbarDrag() {
    const d = topbarDrag; if (!d) return;
    if (d.ph.parentNode) d.ph.parentNode.insertBefore(d.item, d.ph);
    d.ph.remove();
    d.item.classList.remove('topbar-drag-float');
    d.item.style.width = ''; d.item.style.left = ''; d.item.style.top = ''; d.item.style.transform = '';
    visibleTopbarItems(d.bar).forEach(el => { el.style.transition = ''; el.style.transform = ''; });
    topbarDrag = null;
    saveModuleLayout();
  }
  function startTopbarDrag(item, event, isTouch) {
    const bar = $('#topbar-wallpaper-actions');
    if (!bar) return;
    const pt = isTouch ? event.touches[0] : event;
    const rect = item.getBoundingClientRect();
    const ph = document.createElement('span');
    ph.className = 'topbar-placeholder';
    ph.style.width = rect.width + 'px';
    ph.style.height = rect.height + 'px';
    bar.insertBefore(ph, item);
    item.classList.add('topbar-drag-float');
    item.style.width = rect.width + 'px';
    item.style.left = rect.left + 'px';
    item.style.top = rect.top + 'px';
    topbarDrag = { bar, item, ph, grabDX: pt.clientX - rect.left, grabDY: pt.clientY - rect.top, origL: rect.left, origT: rect.top, x: pt.clientX, y: pt.clientY, raf: 0 };
    item.style.transform = 'translate(0px, 0px)';
    const move = e => {
      const p = isTouch ? e.touches[0] : e;
      if (!p) return;
      if (isTouch) e.preventDefault();
      topbarDrag.x = p.clientX; topbarDrag.y = p.clientY;
      if (!topbarDrag.raf) topbarDrag.raf = requestAnimationFrame(stepTopbarDrag);
    };
    const end = () => {
      document.removeEventListener(isTouch ? 'touchmove' : 'mousemove', move);
      if (topbarDrag && topbarDrag.raf) { cancelAnimationFrame(topbarDrag.raf); topbarDrag.raf = 0; }
      dropTopbarDrag();
    };
    document.addEventListener(isTouch ? 'touchmove' : 'mousemove', move, { passive: false });
    document.addEventListener(isTouch ? 'touchend' : 'mouseup', end, { once: true });
    if (isTouch) document.addEventListener('touchcancel', end, { once: true });
  }
  function initModuleLayout() {
    applyModuleLayout(window.Store.read('moduleLayout', null));
    $$('.module-card').forEach(card => {
      if (card.id === 'module-typography') return;
      const hide = document.createElement('button');
      hide.type = 'button'; hide.className = 'module-hide-btn'; hide.textContent = '✕';
      hide.title = '移除此模块(整理模式下可从左侧托盘添加回来)'; hide.setAttribute('aria-label', `移除 ${moduleTitle(card)}`);
      hide.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); hideModule(card.id); });
      const summary = card.tagName === 'DETAILS' ? card.querySelector('summary') : null;
      if (summary) summary.appendChild(hide); else card.appendChild(hide);
    });
    $$('.topbar-item').forEach(item => {
      const hide = document.createElement('button');
      hide.type = 'button'; hide.className = 'topbar-hide-btn'; hide.textContent = '✕';
      hide.title = `从顶栏移除「${moduleTitle(item)}」`; hide.setAttribute('aria-label', `移除 ${moduleTitle(item)}`);
      hide.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); hideModule(item.id); });
      const host = item.tagName === 'DETAILS' ? item.querySelector(':scope > summary') : item;
      if (host) host.appendChild(hide);
      // 整理模式下拦截普通点击，改为拖拽排列或点击 ✕ 删除
      item.addEventListener('click', e => {
        if (!moduleEditing || e.target.closest('.topbar-hide-btn')) return;
        e.preventDefault(); e.stopPropagation();
      }, true);
      const beginTopDrag = (event, isTouch) => {
        if (!moduleEditing || event.target.closest('.topbar-hide-btn') || (!isTouch && event.button !== 0)) return;
        event.preventDefault(); event.stopPropagation();
        startTopbarDrag(item, event, isTouch);
      };
      item.addEventListener('mousedown', e => beginTopDrag(e, false));
      item.addEventListener('touchstart', e => beginTopDrag(e, true), { passive: false });
    });
    applyHiddenModules();
    const movable = new Set(MODULE_DEFAULTS.left.concat(MODULE_DEFAULTS.right));
    $$('.module-card').filter(card => movable.has(card.id)).forEach(card => {
      const grip = document.createElement('button');
      grip.type = 'button'; grip.className = 'module-grip'; grip.title = '按住拖动整理此模块'; grip.setAttribute('aria-label', '按住拖动整理模块'); grip.textContent = '⠿';
      const beginDrag = (event, isTouch) => {
        if (!moduleEditing || (!isTouch && event.button !== 0)) return;
        event.preventDefault(); event.stopPropagation();
        startModuleFloatDrag(card, event, isTouch);
      };
      grip.addEventListener('mousedown', event => beginDrag(event, false));
      grip.addEventListener('touchstart', event => beginDrag(event, true), { passive: false });
      const summary = card.tagName === 'DETAILS' ? card.querySelector('summary') : null;
      if (summary) {
        grip.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
        summary.appendChild(grip);
      } else card.appendChild(grip);
    });
    const edit = $('#btn-layout-edit'), reset = $('#btn-layout-reset');
    if (edit) edit.addEventListener('click', () => toggleModuleEditing());
    if (reset) reset.addEventListener('click', () => {
      window.Store.write('hiddenModules', []);
      applyHiddenModules();
      applyModuleLayout(MODULE_DEFAULTS);
      saveModuleLayout();
      toast('已恢复默认布局与全部模块');
    });
  }

  function clampInt(v, min, max, dflt) { const n = parseInt(v, 10); return isNaN(n) ? dflt : Math.max(min, Math.min(max, n)); }
  function clampNumber(v, min, max, dflt) { const n = Number(v); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : dflt; }
  // 多词采用双列时，偶数能保证每行两张卡、左右列完全均分。
  function normalizeWordCount(v) {
    const count = clampInt(v, 1, 36, 6);
    return count >= 8 && count % 2 ? count - 1 : count;
  }

  let commitTimer = null;
  let lightPaintRaf = 0;
  function commit(light) {
    if (light) {
      if (!lightPaintRaf) {
        lightPaintRaf = requestAnimationFrame(() => {
          lightPaintRaf = 0;
          repaintPreview();
        });
      }
      clearTimeout(commitTimer);
      commitTimer = setTimeout(() => { saveSettings(); refresh(false); syncCompanionLearningContext(); }, 180);
    } else {
      saveSettings();
      refresh(false);
      syncCompanionLearningContext();
    }
  }

  /* ---------- library cards ---------- */
  let justPickedLib = null;
  const openLibraryGroups = new Set();
  const foldedSearchGroups = new Set();
  let lastLibraryQuery = '';
  function libraryCountText(lib) {
    const count = lib.id === 'custom' ? window.Store.getCustomWords().length : libCounts[lib.id];
    return typeof count === 'number' ? count.toLocaleString() + ' 词' : (count === '?' ? '词数暂不可用' : '加载中…');
  }

  // The same cover identifies a book in the catalog, selection and word browser.
  function libraryCoverHTML(lib) {
    return `<span class="lib-cover" data-cover="${lib.cover}" aria-hidden="true">
      <img class="wp-book-ic" src="assets/icons/book-${lib.icon}.png" alt="" loading="lazy"><span class="lib-edition">${lib.edition}</span>
      <span class="lib-check"><svg class="ic"><use href="#i-check"/></svg></span>
    </span>`;
  }

  function renderLibraryCards() {
    const box = $('#library-cards');
    const focused = box.contains(document.activeElement) ? document.activeElement.dataset : {};
    box.innerHTML = '';
    const selected = LIBRARIES.find(lib => lib.id === settings.library) || LIBRARIES[0];
    const selectedLabel = $('#selected-library-label');
    if (selectedLabel && selected) selectedLabel.textContent = selected.name;
    $('#selected-library-cover').innerHTML = libraryCoverHTML(selected);
    $('#selected-library-count').textContent = libraryCountText(selected);
    $('#btn-browse-selected-library').setAttribute('aria-label', '浏览并初筛：' + selected.name);
    // Search across titles, descriptions, source names and book editions.
    const query = ($('#library-filter') && $('#library-filter').value || '').trim().toLowerCase();
    if (query !== lastLibraryQuery) {
      foldedSearchGroups.clear();
      lastLibraryQuery = query;
    }
    const visible = LIBRARIES.filter(lib => {
      if (!query) return true;
      const group = LIBRARY_GROUPS.find(item => item.id === lib.group);
      const hay = `${lib.name} ${lib.desc} ${lib.source || ''} ${lib.id} ${lib.edition} ${group.name} ${group.detail || ''}`.toLowerCase();
      return query.split(/\s+/).every(term => hay.includes(term));
    });
    if (!visible.length) {
      box.innerHTML = '<div class="lib-empty">没有匹配「' + escapeHTML(query) + '」的词书；试试别的关键词。</div>';
      return;
    }
    LIBRARY_GROUPS.forEach(group => {
      const books = visible.filter(lib => lib.group === group.id);
      if (!books.length) return;
      const section = document.createElement('div');
      section.className = 'lib-group';
      section.dataset.group = group.id;
      section.setAttribute('role', 'group');
      section.setAttribute('aria-label', group.name);
      const grid = document.createElement('div');
      grid.className = 'lib-group-grid';
      if (group.detail) {
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'lib-group-heading';
        toggle.dataset.groupToggle = group.id;
        grid.id = 'library-group-' + group.id;
        grid.hidden = query ? foldedSearchGroups.has(group.id) : !openLibraryGroups.has(group.id);
        toggle.setAttribute('aria-controls', grid.id);
        toggle.setAttribute('aria-expanded', String(!grid.hidden));
        toggle.innerHTML = `<b>${group.name}</b><span>${books.length} 本</span>`;
        toggle.addEventListener('click', () => {
          grid.hidden = !grid.hidden;
          toggle.setAttribute('aria-expanded', String(!grid.hidden));
          if (query) {
            if (grid.hidden) foldedSearchGroups.add(group.id); else foldedSearchGroups.delete(group.id);
          } else if (grid.hidden) openLibraryGroups.delete(group.id);
          else openLibraryGroups.add(group.id);
        });
        section.appendChild(toggle);
      }
      books.forEach(lib => {
        const card = document.createElement('button');
        card.type = 'button';
        const active = lib.id === settings.library;
        card.className = 'lib-card' + (active ? ' on' : '') + (lib.id === justPickedLib ? ' just-picked' : '');
        card.dataset.library = lib.id;
        card.setAttribute('aria-pressed', String(active));
        const countTxt = libraryCountText(lib);
        card.setAttribute('aria-label', `${lib.name}，${lib.desc}，${countTxt}${active ? '，再次点击浏览词条' : ''}`);
        card.title = active ? `${lib.name} · 再次点击浏览词条` : `${lib.name} · ${lib.desc} · ${countTxt}`;
        card.innerHTML = `${libraryCoverHTML(lib)}
          <span class="lib-body"><b>${lib.shortName || lib.name}</b><span class="lib-desc">${lib.desc}</span><span class="lib-count">${countTxt}</span></span>`;
        card.addEventListener('click', () => {
          if (settings.library === lib.id) {
            openLibraryBrowser(lib);
            return;
          }
          justPickedLib = lib.id;
          requestPreviewSwap();
          settings.library = lib.id;
          renderLibraryCards();
          justPickedLib = null;
          syncDependentUI();
          commit();
          window.MediaChannels?.onLibraryChanged?.(settings.library);
          toast('已切换「' + lib.name + '」· 再次点击可浏览词条');
        });
        grid.appendChild(card);
      });
      section.appendChild(grid);
      box.appendChild(section);
    });
    const restore = focused.library ? box.querySelector(`[data-library="${focused.library}"]`)
      : focused.groupToggle && box.querySelector(`[data-group-toggle="${focused.groupToggle}"]`);
    if (restore) restore.focus({ preventScroll: true });
  }

  function loadLibraryCounts() {
    LIBRARIES.filter(l => l.file).forEach(lib => {
      fetch('data/' + lib.file).then(r => r.json()).then(a => {
        libCounts[lib.id] = a.length;
        renderLibraryCards();
      }).catch(() => { libCounts[lib.id] = '?'; renderLibraryCards(); });
    });
  }

  /* ---------- library browsing + first-pass screening ---------- */
  async function openLibraryBrowser(lib) {
    const modal = $('#library-modal');
    if (!modal) return;
    activeLibraryBrowser = lib;
    activeLibraryWords = [];
    $('#library-modal-cover').innerHTML = libraryCoverHTML(lib);
    $('#library-modal-title').textContent = lib.name + ' · 全部词条';
    $('#library-modal-source').textContent = lib.source || lib.desc;
    $('#library-search').value = '';
    $('#library-progress').textContent = '正在加载词书…';
    $('#library-word-list').innerHTML = '';
    modal.hidden = false;
    try {
      activeLibraryWords = await window.Words.loadLibrary(lib.id);
      renderLibraryWordList();
      $('#library-search').focus({ preventScroll: true });
    } catch (e) {
      $('#library-progress').textContent = '词书加载失败';
      $('#library-word-list').textContent = '请检查网络或刷新页面后重试。';
    }
  }

  function closeLibraryBrowser() {
    closeModal($('#library-modal'));
  }

  function visibleLibraryWords() {
    const q = ($('#library-search') && $('#library-search').value || '').trim().toLocaleLowerCase();
    if (!q) return activeLibraryWords;
    return activeLibraryWords.filter(word =>
      [word.word, word.phonetic, word.pos, word.meaning, word.example]
        .filter(Boolean).join(' ').toLocaleLowerCase().includes(q)
    );
  }

  function updateLibraryProgress(known) {
    const remaining = Math.max(0, activeLibraryWords.length - known.size);
    $('#library-progress').textContent = `共 ${activeLibraryWords.length} · 已掌握 ${known.size} · 待学 ${remaining}`;
  }

  function libraryWordItem(word, known) {
    const key = window.Words.wordKey(word);
    const item = document.createElement('article');
    item.className = 'library-word' + (known.has(key) ? ' known' : '');
    const main = document.createElement('div');
    main.className = 'library-word-main';
    const title = document.createElement('b');
    title.textContent = [word.word, word.phonetic].filter(Boolean).join(' ');
    const detail = document.createElement('small');
    detail.textContent = [word.pos, word.meaning].filter(Boolean).join(' · ');
    main.append(title, detail);
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox'; checkbox.checked = known.has(key);
    checkbox.setAttribute('aria-label', `标记 ${word.word} 为已掌握`);
    checkbox.addEventListener('change', () => {
      const next = window.Store.setKnownWord(activeLibraryBrowser.id, key, checkbox.checked);
      item.classList.toggle('known', checkbox.checked);
      updateLibraryProgress(next);
      refresh(false);
      renderLibraryCards();
      syncCompanionLearningContext();
      window.MediaChannels?.onLearningStateChanged?.();
    });
    label.append(checkbox, document.createTextNode('已掌握'));
    item.append(main, label);
    return item;
  }

  /* 一本词书有几千条：首屏同步画出来，其余分帧补齐，搜索时旧的补齐任务直接作废。 */
  let libraryRenderToken = 0;
  function renderLibraryWordList() {
    if (!activeLibraryBrowser) return;
    const token = ++libraryRenderToken;
    const box = $('#library-word-list');
    const visible = visibleLibraryWords();
    const known = window.Store.getKnownWords(activeLibraryBrowser.id);
    updateLibraryProgress(known);
    box.innerHTML = '';
    box.scrollTop = 0;
    if (!visible.length) {
      box.innerHTML = '<p class="empty-library">没有匹配的词条，换个关键词试试。</p>';
      return;
    }
    let index = 0;
    const appendChunk = size => {
      const fragment = document.createDocumentFragment();
      const end = Math.min(visible.length, index + size);
      for (; index < end; index++) fragment.appendChild(libraryWordItem(visible[index], known));
      box.appendChild(fragment);
    };
    appendChunk(150);
    const pump = () => {
      if (token !== libraryRenderToken || index >= visible.length) return;
      appendChunk(400);
      requestAnimationFrame(pump);
    };
    requestAnimationFrame(pump);
  }

  let librarySearchTimer = 0;
  function scheduleLibrarySearch() {
    clearTimeout(librarySearchTimer);
    librarySearchTimer = setTimeout(renderLibraryWordList, 120);
  }

  function markVisibleWordsKnown() {
    if (!activeLibraryBrowser) return;
    const visible = visibleLibraryWords();
    if (!visible.length) return;
    window.Store.setKnownWords(activeLibraryBrowser.id, visible.map(word => window.Words.wordKey(word)), true);
    refresh(false);
    renderLibraryCards();
    renderLibraryWordList();
    syncCompanionLearningContext();
    window.MediaChannels?.onLearningStateChanged?.();
    toast(`已筛除 ${visible.length} 个已掌握词`);
  }

  function clearLibraryScreening() {
    if (!activeLibraryBrowser) return;
    window.Store.clearKnownWords(activeLibraryBrowser.id);
    refresh(false);
    renderLibraryCards();
    renderLibraryWordList();
    syncCompanionLearningContext();
    toast('已恢复该词书的全部词条');
  }

  /* ---------- theme + pattern pickers ---------- */
  function renderThemeSwatches() {
    const box = $('#theme-swatches');
    const palette = $('#wallpaper-palette');
    box.innerHTML = '';
    Object.entries(THEMES).forEach(([key, t]) => {
      const active = key === settings.theme;
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.themeKey = key;
      b.className = 'swatch' + (active ? ' on' : '');
      b.setAttribute('aria-pressed', String(active));
      b.title = t.name;
      b.style.background = t.dark
        ? `linear-gradient(135deg, ${t.bg} 0%, ${t.bg2} 55%, ${t.accent} 165%)`
        : `linear-gradient(135deg, ${t.bg} 0%, ${t.accentSoft} 60%, ${t.accent} 100%)`;
      b.innerHTML = `<span>${t.name}</span>`;
      if (active) {
        $('#palette-sample').style.background = b.style.background;
        $('#palette-name').textContent = t.name;
      }
      b.addEventListener('click', () => {
        if (settings.theme !== key) requestPreviewSwap();
        settings.theme = key;
        // The Liquid wallpaper opens as a clean material. Patterns remain
        // available and can still be deliberately selected afterwards.
        if (key === 'liquid') {
          settings.bgPattern = 'none';
          renderPatternPicker();
        }
        palette.open = false;
        palette.querySelector('summary').focus({ preventScroll: true });
        renderThemeSwatches();
        commit();
      });
      box.appendChild(b);
    });
  }

  function syncThemeSwatchesState() {
    const box = $('#theme-swatches');
    if (!box || !box.children.length) {
      renderThemeSwatches();
      return;
    }
    Array.from(box.children).forEach(b => {
      const key = b.dataset.themeKey;
      const active = key === settings.theme;
      b.classList.toggle('on', active);
      b.setAttribute('aria-pressed', String(active));
      if (active) {
        const t = THEMES[key];
        const sample = $('#palette-sample');
        const nameEl = $('#palette-name');
        if (sample) sample.style.background = b.style.background;
        if (nameEl && t) nameEl.textContent = t.name;
      }
    });
  }

  function renderPatternPicker() {
    const box = $('#pattern-picker');
    const fold = $('#wallpaper-pattern');
    const sample = $('#pattern-sample');
    const label = $('#pattern-name');
    if (!box) return;
    box.innerHTML = '';
    const activePattern = BG_PATTERNS.find(p => p.id === settings.bgPattern) || BG_PATTERNS[BG_PATTERNS.length - 1];
    if (sample) sample.textContent = activePattern.icon;
    if (label) label.textContent = activePattern.name;
    BG_PATTERNS.forEach(p => {
      const active = p.id === settings.bgPattern;
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.patternId = p.id;
      b.className = 'pattern-chip' + (active ? ' on' : '');
      b.setAttribute('aria-pressed', String(active));
      b.innerHTML = `<span class="pattern-chip-ic" aria-hidden="true">${p.icon}</span><span>${p.name}</span>`;
      b.addEventListener('click', () => {
        if (settings.bgPattern !== p.id) requestPreviewSwap();
        settings.bgPattern = p.id;
        if (fold) {
          fold.open = false;
          fold.querySelector('summary')?.focus({ preventScroll: true });
        }
        renderPatternPicker();
        commit();
      });
      box.appendChild(b);
    });
  }

  function syncPatternPickerState() {
    const box = $('#pattern-picker');
    if (!box || !box.children.length) {
      renderPatternPicker();
      return;
    }
    const activePattern = BG_PATTERNS.find(p => p.id === settings.bgPattern) || BG_PATTERNS[BG_PATTERNS.length - 1];
    const sample = $('#pattern-sample');
    const label = $('#pattern-name');
    if (sample) sample.textContent = activePattern.icon;
    if (label) label.textContent = activePattern.name;
    Array.from(box.children).forEach(b => {
      const active = b.dataset.patternId === settings.bgPattern;
      b.classList.toggle('on', active);
      b.setAttribute('aria-pressed', String(active));
    });
  }

  /* ---------- ink (text color) picker ---------- */
  const INK_SWATCHES = ['#4a3b2e', '#1e3a52', '#57222f', '#1f4536', '#2b2b2b', '#5a4a68', '#8a5a2b', '#ffffff'];
  function renderInkPicker() {
    const box = $('#ink-picker');
    if (!box) return;
    box.innerHTML = '';
    // "follow theme" chip
    const auto = document.createElement('button');
    auto.type = 'button';
    auto.className = 'ink-chip auto' + (!settings.inkOverride ? ' on' : '');
    auto.textContent = '跟随主题';
    auto.title = '文字颜色跟随当前主题';
    auto.addEventListener('click', () => { settings.inkOverride = ''; renderInkPicker(); commit(); });
    box.appendChild(auto);
    INK_SWATCHES.forEach(c => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ink-chip sw' + (settings.inkOverride === c ? ' on' : '');
      b.style.background = c;
      b.title = c;
      b.addEventListener('click', () => { settings.inkOverride = c; renderInkPicker(); commit(); });
      box.appendChild(b);
    });
    // free color input
    const wrap = document.createElement('label');
    wrap.className = 'ink-chip custom' + (settings.inkOverride && !INK_SWATCHES.includes(settings.inkOverride) ? ' on' : '');
    wrap.title = '自定义颜色';
    const inp = document.createElement('input');
    inp.type = 'color';
    inp.value = /^#[0-9a-fA-F]{6}$/.test(settings.inkOverride || '') ? settings.inkOverride : '#4a3b2e';
    inp.addEventListener('input', e => { settings.inkOverride = e.target.value; commit(true); });
    inp.addEventListener('change', () => renderInkPicker());
    wrap.appendChild(inp);
    const plus = document.createElement('span'); plus.textContent = '色';
    wrap.appendChild(plus);
    box.appendChild(wrap);
  }

  /* ---------- custom background photo ---------- */
  function bindBgPhoto() {
    const file = $('#file-bgphoto');
    if (!file) return;
    file.addEventListener('change', e => {
      const f = e.target.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => { setBgImage(reader.result); };
      reader.onerror = () => toast('读取照片失败');
      reader.readAsDataURL(f);
      file.value = '';
    });
    $('#btn-bgphoto-clear').addEventListener('click', () => { setBgImage(null); toast('已换回主题背景'); });
  }
  const BG_MAX_EDGE = 2560;
  const BG_JPEG_Q = 0.82;
  function packBgDataUrl(img, dataUrl) {
    const iw = img.naturalWidth || img.width || 0;
    const ih = img.naturalHeight || img.height || 0;
    if (!iw || !ih) return dataUrl;
    if (Math.max(iw, ih) <= BG_MAX_EDGE) return dataUrl;
    try {
      const fit = BG_MAX_EDGE / Math.max(iw, ih);
      const w = Math.max(1, Math.round(iw * fit));
      const h = Math.max(1, Math.round(ih * fit));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', BG_JPEG_Q);
    } catch (e) { return dataUrl; }
  }
  function adoptBgImage(img, dataUrl, announce) {
    const packed = packBgDataUrl(img, dataUrl);
    settings.bgImage = packed;
    settings.bgImagePos = { x: 0, y: 0 };
    settings.bgImageZoom = 1.14;
    const finish = (decoded) => {
      bgImageEl = decoded;
      applyBgPhotoUI();
      commit();
      if (announce) toast('背景照片已应用 · 可向任意方向拖动调整取景');
    };
    if (packed === dataUrl) { finish(img); return; }
    const packedImg = new Image();
    packedImg.onload = () => finish(packedImg);
    packedImg.onerror = () => finish(img);
    packedImg.src = packed;
  }
  function setBgImage(dataUrl) {
    if (!dataUrl) { settings.bgImage = null; bgImageEl = null; settings.bgImagePos = { x: 0, y: 0 }; settings.bgImageZoom = 1.14; applyBgPhotoUI(); commit(); return; }
    const img = new Image();
    img.onload = () => adoptBgImage(img, dataUrl, true);
    img.onerror = () => { bgImageEl = null; toast('这张照片读不出来，换一张 PNG、JPG 或 WebP 试试'); };
    img.src = dataUrl;
  }
  function applyBgPhotoUI() {
    const has = !!settings.bgImage;
    $('#bgphoto-preview').hidden = !has;
    const legend = $('#drag-legend'); if (legend) legend.hidden = !has;
    const photoDot = $('#topbar-photo-dot'); if (photoDot) photoDot.hidden = !has;
    if (has) $('#bgphoto-thumb').src = settings.bgImage;
  }
  // Rehydrate the decoded Image on load (settings.bgImage is a dataURL string).
  function loadBgImage() {
    bgImageEl = null;
    if (!settings.bgImage) return;
    const original = settings.bgImage;
    const img = new Image();
    img.onload = () => {
      const packed = packBgDataUrl(img, original);
      if (!packed || packed === original) { bgImageEl = img; refresh(false); return; }
      settings.bgImage = packed;
      const packedImg = new Image();
      packedImg.onload = () => { bgImageEl = packedImg; applyBgPhotoUI(); saveSettings(); refresh(false); };
      packedImg.onerror = () => { settings.bgImage = original; bgImageEl = img; refresh(false); };
      packedImg.src = packed;
    };
    img.src = original;
  }

  /* ---------- import ---------- */
  function bindImport() {
    const file = $('#file-import');
    file.addEventListener('change', async e => {
      const f = e.target.files[0];
      if (!f) return;
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      const isImage = /\.(png|jpe?g|gif|webp|bmp|heic)$/i.test(f.name) || f.type.startsWith('image/');
      if (isImage) { await importFromImage(f); file.value = ''; return; }
      let words = [];
      try {
        if (ext === 'xlsx' || ext === 'xls') {
          await window.Importer.loadExcelReader();
          words = window.Importer.parseExcel(await f.arrayBuffer());
        } else {
          const text = await f.text();
          words = ext === 'csv' ? window.Importer.parseCSV(text) : window.Importer.parseText(text);
        }
      } catch (err) { toast('解析失败：' + err.message); file.value = ''; return; }
      if (words.length) addImportedWords(words, '文件'); else toast('没识别到单词，换种格式试试');
      file.value = '';
    });

    // dedicated screenshot/photo button (same pipeline, clearer affordance)
    const shot = $('#file-screenshot');
    shot.addEventListener('change', async e => {
      const f = e.target.files[0];
      if (f) await importFromImage(f);
      shot.value = '';
    });

    $('#btn-paste-import').addEventListener('click', () => {
      const words = window.Importer.parseText($('#txt-paste').value);
      if (!words.length) { toast('没识别到单词'); return; }
      addImportedWords(words, '粘贴');
      $('#txt-paste').value = '';
    });

    $('#btn-add-word').addEventListener('click', () => {
      const row = window.Importer.normalizeRow([$('#nw-word').value, $('#nw-phonetic').value, $('#nw-pos').value, $('#nw-meaning').value, $('#nw-example').value]);
      if (!row) { toast('先输入单词'); return; }
      const { merged, added } = window.Importer.merge(window.Store.getCustomWords(), [row]);
      window.Store.saveCustomWords(merged);
      switchToCustom();
      toast(added ? '添加成功 ✓' : '这个词已经在了');
      ['#nw-word', '#nw-phonetic', '#nw-pos', '#nw-meaning', '#nw-example'].forEach(s => { $(s).value = ''; });
      commit();
    });

    $('#btn-clear-custom').addEventListener('click', () => {
      if (!confirm('清空「我的词库」里所有导入的单词？')) return;
      window.Store.saveCustomWords([]);
      renderLibraryCards();
      toast('已清空');
      commit(); syncCompanionLearningContext();
    });

    // ready-made pack downloads (sample CSV templates)
    $$('[data-pack]').forEach(btn => btn.addEventListener('click', () => downloadPack(btn.dataset.pack)));
  }

  async function importFromImage(file) {
    if (Store.isGuest()) { toast('游客可以粘贴单词或导入文本和表格。'); return; }
    toast('正在识别图片里的单词…');
    try {
      const ok = await window.OCR.available();
      if (!ok) { toast('OCR 需要在 Mac 上用桌面伴侣打开本站'); return; }
      const text = await window.OCR.recognize(file);
      const words = window.OCR.textToWords(text);
      if (!words.length) { toast('图片里没认出单词，试试更清晰的截图'); return; }
      addImportedWords(words, '截图');
    } catch (e) {
      toast('识别失败：' + e.message);
    }
  }

  function addImportedWords(words, srcLabel) {
    const { merged, added } = window.Importer.merge(window.Store.getCustomWords(), words);
    window.Store.saveCustomWords(merged);
    switchToCustom();
    toast(`从${srcLabel}导入 ${added} 个单词 ✓（共 ${merged.length}）`);
    commit();
  }

  function switchToCustom() {
    settings.library = 'custom';
    renderLibraryCards();
    syncDependentUI();
    syncCompanionLearningContext();
  }

  /* sample CSV packs for users to download, fill in, and re-import */
  function downloadPack(kind) {
    let csv = 'word,phonetic,pos,meaning,example\n';
    const samples = {
      template: [['abandon', '/əˈbændən/', 'v.', '放弃；抛弃', 'They had to abandon the plan.'], ['eager', '/ˈiːɡə/', 'adj.', '渴望的；热切的', 'She is eager to learn.']],
      ielts: [['coherent', '/kəʊˈhɪərənt/', 'adj.', '连贯的；条理清楚的', 'He gave a coherent answer.'], ['diverse', '/daɪˈvɜːs/', 'adj.', '多种多样的', 'a diverse range of topics']],
    };
    (samples[kind] || samples.template).forEach(r => { csv += r.join(',') + '\n'; });
    const blob = new Blob(['﻿' + csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (kind === 'ielts' ? 'ielts-sample' : 'word-template') + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
    toast('模板已下载，填好后拖回来导入');
  }

  /* ---------- reminders ---------- */
  let editingPresets = false;
  function renderPresetReminders() {
    const presetBox = $('#preset-reminders');
    const editBtn = $('#btn-preset-edit');
    const resetBtn = $('#btn-preset-reset');
    const addRow = $('#preset-add-row');
    const tip = document.querySelector('.preset-tip');
    if (!presetBox) return;
    const presets = window.Reminders.getPresets();
    presetBox.innerHTML = '';
    presetBox.classList.toggle('is-editing', editingPresets);
    if (editBtn) editBtn.textContent = editingPresets ? '完成' : '编辑常用';
    if (resetBtn) resetBtn.hidden = !editingPresets;
    if (addRow) addRow.hidden = !editingPresets;
    if (tip) tip.textContent = editingPresets ? '可直接修改文字/时间或删除' : '点击即加入今日提醒';
    if (!editingPresets) {
      if (!presets.length) {
        presetBox.innerHTML = '<div class="muted">暂无常用提醒，点「编辑常用」添加～</div>';
        return;
      }
      presets.forEach(p => {
        const chip = document.createElement('button');
        chip.type = 'button'; chip.className = 'chip';
        chip.textContent = '+ ' + p.text + (p.time ? ' · ' + p.time : '');
        chip.addEventListener('click', () => { window.Reminders.addPreset(p); renderReminderUI(); refresh(false); syncCompanionLearningContext(); });
        presetBox.appendChild(chip);
      });
      return;
    }
    presets.forEach((p, idx) => {
      const row = document.createElement('div');
      row.className = 'preset-edit-row';
      const txt = document.createElement('input');
      txt.type = 'text'; txt.value = p.text; txt.placeholder = '提醒内容';
      txt.setAttribute('aria-label', `常用提醒 ${idx + 1} 内容`);
      const tm = document.createElement('input');
      tm.type = 'time'; tm.value = p.time || '';
      tm.setAttribute('aria-label', `常用提醒 ${idx + 1} 时间`);
      const saveRow = () => {
        const next = window.Reminders.getPresets();
        if (!next[idx]) return;
        const val = txt.value.trim();
        if (!val) { txt.value = next[idx].text; return; }
        next[idx] = { text: val, time: tm.value || '' };
        settings.reminderPresets = window.Reminders.savePresets(next);
      };
      txt.addEventListener('change', saveRow);
      tm.addEventListener('change', saveRow);
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'rem-del'; del.textContent = '×';
      del.title = '删除此常用项'; del.setAttribute('aria-label', `删除常用提醒 ${p.text}`);
      del.addEventListener('click', () => {
        const next = window.Reminders.getPresets().filter((_, i) => i !== idx);
        settings.reminderPresets = window.Reminders.savePresets(next);
        renderPresetReminders();
      });
      row.append(txt, tm, del);
      presetBox.appendChild(row);
    });
  }
  function bindReminders() {
    $('#btn-add-reminder').addEventListener('click', () => {
      window.Reminders.add($('#inp-reminder').value, $('#inp-reminder-time').value);
      $('#inp-reminder').value = ''; $('#inp-reminder-time').value = '';
      renderReminderUI(); refresh(false); syncCompanionLearningContext();
    });
    $('#btn-clear-done').addEventListener('click', () => { window.Reminders.clearDone(); renderReminderUI(); refresh(false); syncCompanionLearningContext(); });
    const editBtn = $('#btn-preset-edit');
    if (editBtn) editBtn.addEventListener('click', () => {
      editingPresets = !editingPresets;
      renderPresetReminders();
    });
    const resetBtn = $('#btn-preset-reset');
    if (resetBtn) resetBtn.addEventListener('click', () => {
      window.Reminders.resetPresets();
      delete settings.reminderPresets;
      renderPresetReminders();
      toast('已恢复默认常用提醒');
    });
    const addPresetBtn = $('#btn-preset-add');
    const newPresetInput = $('#inp-preset-new');
    const newPresetTime = $('#inp-preset-time');
    const commitNewPreset = () => {
      if (!newPresetInput) return;
      const val = newPresetInput.value.trim();
      if (!val) return;
      const next = window.Reminders.getPresets();
      next.push({ text: val, time: (newPresetTime && newPresetTime.value) || '' });
      settings.reminderPresets = window.Reminders.savePresets(next);
      newPresetInput.value = '';
      if (newPresetTime) newPresetTime.value = '';
      renderPresetReminders();
      toast(`已添加常用提醒「${val}」`);
    };
    if (addPresetBtn) addPresetBtn.addEventListener('click', commitNewPreset);
    if (newPresetInput) newPresetInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); commitNewPreset(); }
    });
    renderPresetReminders();
  }

  let reminderIdsSeen = null;
  let reminderJustToggled = null;
  function renderReminderUI() {
    const list = window.Reminders.list();
    const box = $('#reminder-list');
    const remBadge = $('#topbar-rem-badge');
    if (remBadge) {
      const pendingCount = list.filter(r => !r.done).length;
      remBadge.textContent = String(pendingCount);
      remBadge.hidden = pendingCount === 0;
    }
    const prevIds = reminderIdsSeen;
    const toggled = reminderJustToggled;
    reminderIdsSeen = new Set(list.map(r => r.id));
    reminderJustToggled = null;
    box.innerHTML = '';
    if (!list.length) { box.innerHTML = '<div class="muted">还没有提醒，点上面的常用项加一条吧～</div>'; return; }
    list.forEach(r => {
      const row = document.createElement('div');
      row.className = 'rem-row' + (r.done ? ' done' : '')
        + (prevIds && !prevIds.has(r.id) ? ' rem-enter' : '')
        + (r.id === toggled && r.done ? ' rem-just-done' : '');
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = !!r.done;
      cb.addEventListener('change', () => { reminderJustToggled = r.id; window.Reminders.toggle(r.id); renderReminderUI(); refresh(false); syncCompanionLearningContext(); });
      const label = document.createElement('span');
      label.className = 'rem-text';
      label.textContent = r.text + (r.time ? ' · ' + r.time : '');
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'rem-del'; del.textContent = '×';
      del.addEventListener('click', () => {
        const remove = () => { window.Reminders.remove(r.id); renderReminderUI(); refresh(false); syncCompanionLearningContext(); };
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { remove(); return; }
        del.disabled = true;
        row.style.height = row.offsetHeight + 'px';
        void row.offsetHeight;
        row.classList.add('rem-leave');
        setTimeout(remove, 220);
      });
      row.appendChild(cb); row.appendChild(label); row.appendChild(del);
      box.appendChild(row);
    });
  }

  /* ---------- drag-to-move on preview (free, both axes) ----------
   * Grab the words block, the reminders block, or a custom text block and
   * drag it anywhere. Offsets are stored as fractions of W/H so they survive
   * size changes. Words/reminders use offWords/offReminders (a nudge on top
   * of the chosen anchor); custom text blocks store an absolute pos {x,y}. */
  function bindDrag() {
    const disp = $('#preview-canvas');
    let drag = null; // { kind:'words'|'reminders'|'custom', key?, startX,startY, origX,origY }
    disp.style.touchAction = 'none';
    disp.addEventListener('pointerdown', e => {
      const rect0 = disp.getBoundingClientRect();
      const fx = (e.clientX - rect0.left) / rect0.width;
      const fy = (e.clientY - rect0.top) / rect0.height;
      const wordIndex = hitTestWord(fx, fy);
      if (wordIndex != null && !e.shiftKey) {
        // 壁纸预览只负责选中并调整整组样式；“记住”只在桌面小词灵词卡发生。
        selectWord(wordIndex);
        e.preventDefault();
        return;
      }
      // Shift 是明确的“移动单词组”手势，即使从词卡上按下也继续进入拖动逻辑。
      // 使用照片时，拖动预览空白处调整 cover 裁切位置；按住 Shift 仍可拖动文字/提醒块。
      if (settings.bgImage && bgImageEl && !e.shiftKey) {
        drag = { kind: 'background', startX: fx, startY: fy,
          origX: (settings.bgImagePos && settings.bgImagePos.x) || 0,
          origY: (settings.bgImagePos && settings.bgImagePos.y) || 0 };
        dragHl = { kind: 'background' };
        setDragState('正在移动背景取景');
        disp.setPointerCapture(e.pointerId);
        disp.classList.add('grabbing');
        refresh(false);
        e.preventDefault();
        return;
      }
      const hit = hitTestBlock(fx, fy);
      if (!hit) return;
      dragHl = { kind: hit.kind, key: hit.key };
      setDragState(hit.kind === 'reminders' ? '正在移动提醒' : hit.kind === 'custom' ? '正在移动自定义文字' : '正在移动单词组');
      const { w, h } = getSize();
      applyDisplaySize(disp, { width: w, height: h }, true); // fit the whole wallpaper into view while dragging
      const rect = disp.getBoundingClientRect();
      drag = { kind: hit.kind, key: hit.key, startX: (e.clientX - rect.left) / rect.width, startY: (e.clientY - rect.top) / rect.height, origX: hit.x, origY: hit.y };
      disp.setPointerCapture(e.pointerId);
      disp.classList.add('grabbing');
      repaintPreview();
      e.preventDefault();
    });
    disp.addEventListener('pointermove', e => {
      if (!drag) {
        const rect = disp.getBoundingClientRect();
        const fx = (e.clientX - rect.left) / rect.width, fy = (e.clientY - rect.top) / rect.height;
        const overWord = hitTestWord(fx, fy) != null;
        disp.classList.toggle('drag-photo-ready', !!(settings.bgImage && bgImageEl && !overWord && !e.shiftKey));
        disp.classList.toggle('drag-word-ready', !!e.shiftKey);
        return;
      }
      const rect = disp.getBoundingClientRect();
      const fx = (e.clientX - rect.left) / rect.width;
      const fy = (e.clientY - rect.top) / rect.height;
      const dx = fx - drag.startX, dy = fy - drag.startY;
      if (drag.kind === 'background') {
        settings.bgImagePos = settings.bgImagePos || { x: 0, y: 0 };
        settings.bgImagePos.x = clamp(drag.origX + dx * 2, -1, 1);
        settings.bgImagePos.y = clamp(drag.origY + dy * 2, -1, 1);
      } else if (drag.kind === 'custom') {
        const pos = settings.custom.pos[drag.key] = settings.custom.pos[drag.key] || {};
        pos.x = clamp(drag.origX + dx, 0.02, 0.98);
        pos.y = clamp(drag.origY + dy, 0.02, 0.98);
      } else {
        const off = drag.kind === 'reminders' ? settings.offReminders : settings.offWords;
        off.x = clamp(drag.origX + dx, -0.5, 0.5);
        off.y = clamp(drag.origY + dy, -1.0, 1.0);
      }
      repaintPreview();
    });
    const end = () => {
      if (!drag) return;
      const finishedKind = drag.kind;
      drag = null; dragHl = null;
      setDragState('');
      if (repaintFrame) { cancelAnimationFrame(repaintFrame); repaintFrame = 0; }
      disp.classList.remove('grabbing');
      lastUnifiedLiveSig = '';
      if (lastSel) paintSelection(lastSel, 'words', '#preview-canvas', true);
      else refresh(false);
      saveSettings();
      syncCompanionLearningContext();   // 布局变了,推给伴侣,壁纸重渲时保持这个位置
      toast(finishedKind === 'background' ? '背景取景已调整' : '位置已调整，点「复位布局」可还原');
    };
    disp.addEventListener('pointerup', end);
    disp.addEventListener('pointercancel', end);
  }
  function setDragState(label) {
    const state = $('#drag-state');
    if (!state) return;
    state.hidden = !label;
    state.textContent = label || '';
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function hitTestWord(fx, fy) {
    for (const cell of wordCells) {
      if (fx >= cell.x && fx <= cell.x + cell.w && fy >= cell.y && fy <= cell.y + cell.h) return cell.index;
    }
    return null;
  }

  let wordLabelAnimation;
  function bindWordInspector() {
    const inspector = $('#word-inspector');
    if (!inspector) return;
    window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => wordLabelAnimation?.cancel());
    const set = (key, value) => updateSelectedWordStyle({ [key]: value });
    const syncScale = e => set('scale', Number(e.target.value));
    // input 用于拖动中的实时反馈；change 兜底部分浏览器只在松手时派发的情况。
    $('#sel-word-scale').addEventListener('input', syncScale);
    $('#sel-word-scale').addEventListener('change', syncScale);
    $('#sel-word-scale-number').addEventListener('input', e => {
      if (e.target.value !== '') set('scale', Math.max(.7, Math.min(1.7, Number(e.target.value) / 100)));
    });
    $('#sel-word-weight').addEventListener('change', e => set('weight', Number(e.target.value)));
    $('#sel-word-font').addEventListener('change', e => set('fontStyle', e.target.value));
    $('#sel-word-color').addEventListener('input', e => set('color', e.target.value));
    $('#btn-reset-word-style').addEventListener('click', () => {
      if (selectedWordIndex == null) return;
      settings.fontScale = 1; settings.fontWeight = 700; settings.fontStyle = 'yuan'; settings.inkOverride = '';
      selectWord(selectedWordIndex); saveSettings(); refresh(false); syncCompanionLearningContext();
    });
  }

  function selectWord(index) {
    if (!lastSel || !lastSel.words || !lastSel.words[index]) return;
    selectedWordIndex = index;
    const word = lastSel.words[index];
    const theme = THEMES[settings.theme] || THEMES.cream;
    const inspector = $('#word-inspector'), label = $('#selected-word-label');
    const switching = !inspector.hidden && label.textContent !== word.word;
    inspector.hidden = false;
    syncWordScaleAvailability();
    if (label.textContent !== word.word) label.textContent = word.word;
    if (Store.isGuest()) {
      const add = $('#btn-guest-remember');
      const library = lastSel.library || settings.library;
      add.hidden = !settings.srsEnabled;
      add.disabled = Boolean(Review.getWord(library, word));
      add.textContent = add.disabled ? '已加入记忆本' : '加入记忆本';
      add.onclick = () => {
        const result = Review.rememberWord(library, word);
        if (result?.action === 'learn') {
          recordDailyActivity({ action: 'learn', library, word, at: result.item.learnedAt,
            activityId: 'learn:' + library + ':' + Review.wordKey(word) }, 'guest');
        }
        add.disabled = true;
        add.textContent = '已加入记忆本';
        updateSrsUI();
      };
    }
    if (switching) {
      wordLabelAnimation?.cancel();
      if (label.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        wordLabelAnimation = label.animate(
          [{ opacity: .55, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }],
          { duration: 160, easing: 'ease-out' }
        );
      }
    }
    $('#sel-word-scale').value = settings.fontScale || 1;
    $('#sel-word-scale-number').value = Math.round((settings.fontScale || 1) * 100);
    $('#sel-word-weight').value = settings.fontWeight || 700;
    $('#sel-word-font').value = settings.fontStyle || 'yuan';
    $('#sel-word-color').value = settings.inkOverride || theme.ink;
    refresh(false);
  }

  // 只有 1–5 个词可以自由强调字号；6 词起由渲染器自动适配。
  // 组数变化时也要即时同步，不能等用户再点一次单词。
  function syncWordScaleAvailability() {
    const inspector = $('#word-inspector');
    if (!inspector || inspector.hidden || !lastSel || !lastSel.words) return;
    const canScaleWords = lastSel.words.length < 6;
    $('#word-scale-control').hidden = !canScaleWords;
    $('#multi-word-scale-note').hidden = canScaleWords;
  }

  function updateSelectedWordStyle(patch) {
    if (selectedWordIndex == null) return;
    // 多词模式采用固定的自动字号；即使有旧滑条事件在队列中，也不能覆盖它。
    if (patch.scale != null && lastSel && lastSel.words && lastSel.words.length >= 6) delete patch.scale;
    if (!Object.keys(patch).length) return;
    if (patch.scale != null) settings.fontScale = patch.scale;
    if (patch.weight != null) settings.fontWeight = patch.weight;
    if (patch.fontStyle != null) settings.fontStyle = patch.fontStyle;
    if (patch.color != null) settings.inkOverride = patch.color;
    if (patch.scale != null) {
      $('#sel-word-scale').value = patch.scale;
      $('#sel-word-scale-number').value = Math.round(patch.scale * 100);
      $('#rng-fontscale').value = patch.scale;
      $('#inp-fontscale').value = Math.round(patch.scale * 100);
    }
    if (patch.weight != null) $('#sel-weight').value = patch.weight;
    if (patch.fontStyle != null) $('#sel-fontstyle').value = patch.fontStyle;
    // 直接编辑画布时不等待侧栏的 200ms 防抖，拖动滑条每一步都立刻重画。
    saveSettings(); refresh(false); syncCompanionLearningContext();
  }

  /* Which block (if any) is under the pointer? Returns its kind + current
   * fractional origin so the drag can compute a delta. Mirrors the
   * renderer's band math so the grab feels accurate. */
  function hitTestBlock(fx, fy) {
    // custom text blocks win (they're small and on top)
    if (settings.custom && settings.custom.enabled) {
      const defs = [['title', 0.06], ['footer', 0.9]];
      for (const [key, defY] of defs) {
        const text = settings.custom[key];
        if (!text) continue;
        const pos = (settings.custom.pos && settings.custom.pos[key]) || {};
        const cx = (pos.x != null ? pos.x : 0.5);
        const cy = (pos.y != null ? pos.y : defY);
        if (Math.abs(fx - cx) < 0.16 && Math.abs(fy - cy) < 0.045) return { kind: 'custom', key, x: cx, y: cy };
      }
    }
    const split = remindersSplitY();
    if (fy >= split && window.Reminders.list().length && settings.showReminders) {
      return { kind: 'reminders', x: settings.offReminders.x || 0, y: settings.offReminders.y || 0 };
    }
    return { kind: 'words', x: settings.offWords.x || 0, y: settings.offWords.y || 0 };
  }
  /* Roughly where the reminders block starts (fraction of H), matching the
   * renderer's anchor + nudge so the words/reminders grab split is sensible. */
  function remindersSplitY() {
    const a = settings.anchorReminders || 'bottom';
    const base = a === 'top' ? 0.0 : a === 'center' ? 0.5 : 0.78;
    return clamp(base + (settings.offReminders.y || 0) - 0.06, 0, 1);
  }

  /* ---------- rendering ---------- */
  function getSize() {
    if (settings.size === 'custom') return { w: settings.customW || 1920, h: settings.customH || 1080 };
    const s = SIZES[settings.size] || SIZES['desktop-1920x1080'];
    return { w: s.w, h: s.h };
  }

  async function refresh(manual, page) {
    let sel;
    let pushedByAppShuffle = false;
    if (manual && petSyncActive() && companionReachable()) {
      // 「换一组」= 推动小词灵翻页并由本页完整 Canvas 推送桌面壁纸，保留全部照片/纹理/配色/排版设置。
      const advanced = await drivePetNextPage();
      if (advanced) {
        sel = petSelectionFromSync(advanced);
        pushedByAppShuffle = Boolean(sel);
      }
      if (!sel) sel = await window.Engine.reshuffle(settings); // 翻页失败兜底
    } else if (!manual && petSyncActive() && petSyncedSel && petSyncedSel.library === settings.library) {
      sel = petSyncedSel;   // 同步开启且已拉到小词灵当前页：预览以小词灵为准
    } else {
      sel = manual ? await window.Engine.reshuffle(settings) : await window.Engine.current(settings);
    }
    sel.words = mixReviews(sel);
    paintSelection(sel, page || 'words', '#preview-canvas');
    if (liveActive) paintLive(page || cyclePage);
    updateMeta(sel);
    if (Store.isGuest() && selectedWordIndex != null && (lastSel?.library !== sel.library ||
        Review.wordKey(lastSel?.words[selectedWordIndex]) !== Review.wordKey(sel.words[selectedWordIndex]))) {
      selectedWordIndex = null;
      $('#word-inspector').hidden = true;
    }
    lastSel = sel;
    syncWordScaleAvailability();
    updateSrsUI();
    if (pushedByAppShuffle) pushCurrentCanvasWallpaper();
  }

  /* 小词灵同步状态：petSyncedSel 缓存最近一次拉到的小词灵当前页选择。 */
  let petSyncedSel = null;   // {dateStr, words, library, rotated:false}
  let companionUp = false;   // status.json 探测结果（syncCompanionButton 维护）

  function petSyncActive() { return !Store.isGuest() && !!(settings && settings.petWallpaperSync !== false); }
  function companionReachable() { return companionUp; }

  // 用同步来的小词灵词构造一个 selection（与 Engine.current 返回结构一致）。
  function petSelectionFromSync(words) {
    if (!Array.isArray(words) || !words.length) return null;
    const today = window.Words.dateKey(new Date());
    return { dateStr: today, words, library: settings.library, rotated: false };
  }

  // 让「换一组」推动小词灵翻到下一页；skipWallpaper=1 避免伴侣用简化 SVG 覆盖网页调好的完整壁纸。
  async function drivePetNextPage() {
    if (!petCurrentSupported) return null;   // 旧伴侣无当前页端点，直接走本地兜底
    try {
      const r = await fetch('pet-page.php?dir=1&skipWallpaper=1', { method: 'POST', headers: companionCsrfHeaders() });
      if (!r.ok) return null;
      const j = await r.json();
      if (!j || j.ok === false) return null;
      // 翻页后小词灵当前页词经 /pet-current.json 取回（keys 是命中 key 非词对象）。
      const cur = await fetch('pet-current.json', { cache: 'no-store' });
      if (cur.status === 404) { petCurrentSupported = false; return null; }
      if (!cur.ok) return null;
      const data = await cur.json();
      if (data && Array.isArray(data.words) && data.library === settings.library) {
        recordPetSyncCursor(data);
        return data.words;
      }
      return null;
    } catch (e) { return null; }
  }

  /* 正式检测只在记忆本进行；普通壁纸始终展示新词，避免提前泄露到期词的中文答案。 */
  function mixReviews(sel) {
    return sel.words || [];
  }

  /* Scale the preview to fill the stage width normally; while dragging, shrink
   * it to fit the viewport so the WHOLE wallpaper stays visible as the block
   * moves anywhere on a tall canvas. */
  let stageResizeRaf = 0;
  function bindStageResize() {
    const stage = $('#preview-stage');
    if (!stage) return;
    let lastW = 0, lastH = 0;
    const scheduleRepaint = () => {
      const w = stage.clientWidth, h = stage.clientHeight;
      if (Math.abs(w - lastW) < 4 && Math.abs(h - lastH) < 4) return;
      lastW = w; lastH = h;
      if (!lastPaint || stageResizeRaf) return;
      stageResizeRaf = requestAnimationFrame(() => {
        stageResizeRaf = 0;
        repaintPreview();
      });
    };
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(scheduleRepaint).observe(stage);
    window.addEventListener('resize', scheduleRepaint);
  }
  function applyDisplaySize(disp, size, fitToScreen) {
    const stage = $('#preview-stage');
    const padX = 20;
    const padY = 20;
    let s = Math.min(1, Math.max(0.14, (stage.clientWidth - padX) / size.width));
    const inspector = $('#word-inspector');
    const inspectorH = inspector && !inspector.hidden ? inspector.offsetHeight + 14 : 0;
    const stageAvailH = stage.clientHeight > 180
      ? stage.clientHeight - padY - inspectorH
      : window.innerHeight - (fitToScreen ? 150 : 195) - ($('#pet-dock') && !$('#pet-dock').hidden ? $('#pet-dock').offsetHeight + 10 : 0);
    if (stageAvailH > 120) s = Math.min(s, Math.max(0.14, stageAvailH / size.height));
    // 尺寸没变就不写样式：拖动时逐帧重画，写一次样式就会让下一帧的读取强制重排。
    const cssW = Math.round(size.width * s) + 'px', cssH = Math.round(size.height * s) + 'px';
    if (disp.style.width !== cssW) disp.style.width = cssW;
    if (disp.style.height !== cssH) disp.style.height = cssH;
    return s;
  }

  function renderOptions(sel, page, extraSettings) {
    const { w, h } = getSize();
    const mediaState = (!page || page === 'words') && window.MediaChannels ? window.MediaChannels.getWallpaperState() : null;
    return {
      width: w, height: h, layout: settings.layout,
      page: mediaState ? mediaState.page : page,
      novel: mediaState && mediaState.novel ? mediaState.novel : undefined,
      podcast: mediaState && mediaState.podcast ? mediaState.podcast : undefined,
      theme: THEMES[settings.theme] || THEMES.cream,
      words: sel.words, reminders: window.Reminders.list(), dateStr: sel.dateStr,
      settings: Object.assign({}, settings, { bgImage: bgImageEl }, extraSettings),
      minutesUntil: t => window.Reminders.minutesUntil(t),
    };
  }

  /* 预览只按屏幕上实际显示的像素去画（壁纸原尺寸是它的 3–10 倍）；
   * 下载 / 设为桌面时再用 exportCanvas() 按原尺寸画一张不带选中框的。 */
  let liveDesktopPushTimer = 0;
  let lastUnifiedLiveSig = '';
  let liveCanvasUploading = false;
  let liveCanvasQueued = false;
  let liveCanvasQueuedFast = false;
  let lastDragLivePushAt = 0;

  function currentLiveThemeHeaderPayload(canvas) {
    const themeKey = (settings && settings.theme) || 'liquid';
    const t = THEMES[themeKey] || THEMES.cream || {};
    const hasBgImage = Boolean(settings && settings.bgImage && bgImageEl);
    let photoBg = null;
    if (hasBgImage && canvas && canvas.width > 0 && canvas.height > 0) {
      try {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const sampleAvg = (y) => {
            const xs = [Math.floor(canvas.width * 0.2), Math.floor(canvas.width * 0.5), Math.floor(canvas.width * 0.8)];
            let r = 0, g = 0, b = 0;
            for (const x of xs) {
              const d = ctx.getImageData(Math.max(0, Math.min(canvas.width - 1, x)), y, 1, 1).data;
              r += d[0]; g += d[1]; b += d[2];
            }
            return `rgb(${Math.round(r / 3)}, ${Math.round(g / 3)}, ${Math.round(b / 3)})`;
          };
          photoBg = {
            top: sampleAvg(1),
            bottom: sampleAvg(Math.max(0, canvas.height - 2)),
          };
        }
      } catch {}
    }
    const activeCh = (window.MediaChannels && window.MediaChannels.getActiveChannel && window.MediaChannels.getActiveChannel()) || 'words';
    return {
      channel: activeCh === 'novel' ? 'novel' : 'words',
      bgPattern: (settings && settings.bgPattern) || 'none',
      hasBgImage,
      photoBg,
      theme: {
        key: themeKey,
        name: t.name || '',
        bg: t.bg || '',
        bg2: t.bg2 || t.bg || '',
        ink: t.ink || '',
        sub: t.sub || '',
        accent: t.accent || '',
        accentSoft: t.accentSoft || '',
        line: t.line || '',
        patternInk: t.patternInk || '',
        dark: Boolean(t.dark),
        liquid: Boolean(t.liquid),
      },
    };
  }

  function pushLiveCanvasBinary(fastDrag = false) {
    if (liveCanvasUploading) {
      liveCanvasQueued = true;
      liveCanvasQueuedFast = Boolean(fastDrag && liveCanvasQueuedFast);
      return;
    }
    const maxW = fastDrag ? 1440 : 2560;
    const canvas = exportCanvas(maxW);
    if (!canvas) return;
    let encodedThemeHeader = '';
    try {
      encodedThemeHeader = encodeURIComponent(JSON.stringify(currentLiveThemeHeaderPayload(canvas)));
    } catch {}
    liveCanvasUploading = true;
    liveCanvasQueued = false;
    liveCanvasQueuedFast = false;
    canvas.toBlob(async (blob) => {
      releaseCanvasMemory(canvas);
      try {
        if (!blob) return;
        const headers = { 'Content-Type': blob.type || 'image/jpeg' };
        if (encodedThemeHeader) headers['X-WordPaper-Theme'] = encodedThemeHeader;
        try {
          const tok = window.Store && window.Store.csrfToken && window.Store.csrfToken();
          if (tok) headers['X-CSRF-Token'] = tok;
        } catch {}
        const res = await fetch('desktop-live-canvas.php', { method: 'POST', headers, body: blob });
        await res.text();
      } catch {}
      finally {
        liveCanvasUploading = false;
        if (liveCanvasQueued) pushLiveCanvasBinary(liveCanvasQueuedFast);
      }
    }, 'image/jpeg', fastDrag ? 0.86 : 0.92);
  }

  function scheduleUnifiedLiveDesktop(sel, immediate = false) {
    if (!sel || !companionUp || window.Store?.isGuest?.()) return;
    const ch = (window.MediaChannels && window.MediaChannels.getActiveChannel && window.MediaChannels.getActiveChannel()) || 'words';
    if (ch === 'podcast') {
      if (window.MediaChannels && window.MediaChannels.syncLiveTheme) window.MediaChannels.syncLiveTheme();
      return;
    }
    const isDragging = Boolean(dragHl);
    const runPush = () => {
      if (!companionUp || window.Store?.isGuest?.()) return;
      const activeCh = (window.MediaChannels && window.MediaChannels.getActiveChannel && window.MediaChannels.getActiveChannel()) || 'words';
      if (activeCh === 'podcast') {
        if (window.MediaChannels && window.MediaChannels.syncLiveTheme) window.MediaChannels.syncLiveTheme();
        return;
      }
      const theme = THEMES[(settings && settings.theme) || 'liquid'] || THEMES.liquid;
      const lib = LIBRARIES.find(l => l.id === (settings && settings.library));
      const vocabLibraryLabel = (lib && (lib.shortName || lib.name)) || '词书';
      const ow = (settings && settings.offWords) || { x: 0, y: 0 };
      const payload = {
        active: true,
        channel: activeCh,
        desktopWallpaper: true,
        patrickMode: false,
        theme,
        bgPattern: (settings && settings.bgPattern) || 'soft',
        bgImage: (settings && settings.bgImage) || '',
        fontScale: Number(settings && settings.fontScale) || 1,
        layoutOffsetX: Math.round(((Number(ow.x) || 0) * 60) * 10) / 10,
        layoutOffsetY: Math.round(((Number(ow.y) || 0) * 50) * 10) / 10,
        vocabLibraryLabel,
      };
      const trState = (window.MediaChannels && window.MediaChannels.getTranslateStatus && window.MediaChannels.getTranslateStatus()) || null;
      if (trState) {
        payload.translating = Boolean(trState.active);
        payload.translateStatus = trState.active ? String(trState.status || '') : '';
      }
      if (activeCh === 'novel') {
        const ms = window.MediaChannels && window.MediaChannels.getWallpaperState && window.MediaChannels.getWallpaperState();
        if (!ms || ms.page !== 'novel' || !ms.novel) return;
        payload.novelData = ms.novel;
      } else {
        const rems = (window.Reminders && window.Reminders.list ? window.Reminders.list() : [])
          .filter(r => r && !r.done && r.text)
          .map(r => ({ text: r.text, time: r.time || '' }));
        payload.wordsData = {
          libraryName: (lib && lib.name) || vocabLibraryLabel,
          subtitle: `${sel.dateStr || ''} · 本组 ${(sel.words || []).length} 个词`,
          dateLabel: sel.dateStr || '',
          words: (sel.words || []).map(w => ({
            word: w.word || '',
            phonetic: w.phonetic || '',
            pos: w.pos || '',
            meaning: w.meaning || '',
            example: (settings && settings.showExample === false) ? '' : (w.example || ''),
          })),
          reminders: rems,
          customText: (settings && settings.custom && settings.custom.enabled && settings.custom.title) || '',
        };
      }
      // Track ALL real position/drag/typography/background keys so EVERY drag or style edit syncs immediately!
      const sig = JSON.stringify([
        payload.channel, payload.theme.name, payload.bgPattern, (payload.bgImage || '').length,
        settings && settings.layout, settings && settings.size, settings && settings.wordsPerGroup,
        settings && settings.fontScale, settings && settings.fontWeight, settings && settings.fontStyle,
        settings && settings.letterSpacing, settings && settings.lineHeight, settings && settings.inkOverride,
        settings && settings.offWords, settings && settings.offReminders,
        settings && settings.anchorWords, settings && settings.anchorReminders,
        settings && settings.custom,
        settings && settings.bgImagePos, settings && settings.bgImageZoom,
        settings && settings.showExample, settings && settings.showPhonetic,
        settings && settings.showMeaning, settings && settings.showReminders,
        payload.novelData, payload.wordsData, payload.translating, payload.translateStatus,
      ]);
      if (!immediate && sig === lastUnifiedLiveSig) return;
      lastUnifiedLiveSig = sig;
      const headers = { 'Content-Type': 'application/json' };
      try {
        const tok = window.Store && window.Store.csrfToken && window.Store.csrfToken();
        if (tok) headers['X-CSRF-Token'] = tok;
      } catch {}
      fetch('desktop-live-podcast.php', { method: 'POST', headers, body: JSON.stringify(payload) })
        .then(r => r.text())
        .catch(() => {});
      pushLiveCanvasBinary(isDragging);
    };

    clearTimeout(liveDesktopPushTimer);
    if (immediate) {
      runPush();
      return;
    }
    if (isDragging) {
      const now = Date.now();
      const wait = Math.max(0, 90 - (now - lastDragLivePushAt));
      if (wait === 0) {
        lastDragLivePushAt = now;
        runPush();
      } else {
        liveDesktopPushTimer = setTimeout(() => {
          lastDragLivePushAt = Date.now();
          runPush();
        }, wait);
      }
      return;
    }
    liveDesktopPushTimer = setTimeout(runPush, 35);
  }

  let lastPaint = null;
  function paintSelection(sel, page, canvasSel, immediateLive = false, options = null) {
    const opts = renderOptions(sel, page, { hl: dragHl, selectedWordIndex });
    const disp = $(canvasSel);
    const playSwap = canvasSel === '#preview-canvas' && previewSwapPending ? startPreviewSwap(disp) : null;
    const cssScale = applyDisplaySize(disp, opts, !!dragHl);
    const scale = Math.min(1, cssScale * Math.min(2, window.devicePixelRatio || 1));
    const bw = Math.max(1, Math.round(opts.width * scale));
    const bh = Math.max(1, Math.round(opts.height * scale));
    if (disp.width !== bw || disp.height !== bh) { disp.width = bw; disp.height = bh; }
    disp.dataset.wallpaperW = opts.width;
    disp.dataset.wallpaperH = opts.height;
    const ctx = disp.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, bw, bh);
    window.Render.draw(ctx, Object.assign(opts, { scale: bw / opts.width }));
    wordCells = opts.settings.wordCells || [];
    lastPaint = { sel, page };
    if (canvasSel === '#preview-canvas' && !(options && options.skipLivePush)) {
      scheduleUnifiedLiveDesktop(sel, immediateLive);
    }
    if (playSwap) playSwap();
  }

  function exportCanvas(maxWidth) {
    if (!lastPaint) return null;
    const opts = renderOptions(lastPaint.sel, lastPaint.page, { hl: null, selectedWordIndex: null });
    if (maxWidth > 0 && opts.width > maxWidth) {
      opts.scale = maxWidth / opts.width;
    }
    return window.Render.render(opts);
  }

  /* 只重画当前这组词（拖动、滑块）：不重新选词，也不刷新面板，一帧最多一次。 */
  let repaintFrame = 0;
  function repaintPreview() {
    if (repaintFrame) return;
    repaintFrame = requestAnimationFrame(() => {
      repaintFrame = 0;
      if (lastSel) paintSelection(lastSel, 'words', '#preview-canvas');
      else refresh(false);
    });
  }

  function updateMeta(sel) {
    const { w, h } = getSize();
    const mediaState = window.MediaChannels && window.MediaChannels.getWallpaperState();
    if (mediaState && mediaState.metaLabel) {
      $('#meta').textContent = `${mediaState.metaLabel} · ${w}×${h}`;
      return;
    }
    const lib = LIBRARIES.find(l => l.id === sel.library);
    const libLabel = lib ? lib.name.replace(/\s.*/, '') : sel.library;
    $('#meta').textContent = `${sel.dateStr} · ${libLabel} · ${sel.words.length} 个词 · ${w}×${h}`;
  }

  /* ---------- 记忆复习 (SRS) ---------- */
  let lastSel = null;          // 最近渲染的选择（点词记住 / 整组确认都要拿当前词）
  let srsTimer = null;         // 倒计时 / 到期闹钟 ticker
  const srsDueKeysByLibrary = Object.create(null); // 每个词库分别记录已提醒的到期词
  let petMemorySyncing = false;

  function fmtCountdown(ms) {
    if (ms <= 0) return '到点了';
    const m = Math.floor(ms / 60000);
    if (m < 1) return '<1 分钟';
    if (m < 60) return m + ' 分钟后';
    const h = Math.floor(m / 60), rm = m % 60;
    if (h < 24) return rm ? `${h} 小时 ${rm} 分后` : `${h} 小时后`;
    const d = Math.floor(h / 24), rh = h % 24;
    return rh ? `${d} 天 ${rh} 小时后` : `${d} 天后`;
  }

  function reviewTime(at) {
    return new Date(at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  }
  function overdueText(item) {
    const info = window.SrsPolicy.status(item);
    if (!info || (!info.handled && !info.warning)) return '';
    if (info.handled) return info.demoted
      ? `逾期已从第 ${info.fromStage + 1} 轮降至第 ${info.toStage + 1} 轮 · 现在可复习`
      : '首轮已超出宽限期 · 保持第 1 轮，请尽快复习';
    if (!info.fromStage) return `首轮逾期 · 宽限期还剩 ${SrsPolicy.duration(info.remaining)}，不会再降级`;
    return `还剩 ${SrsPolicy.duration(info.remaining)}降至第 ${info.toStage + 1} 轮（${reviewTime(info.deadline)}）`;
  }
  const reviewNoticesSeen = new Set();
  function renderOverdueStatus() {
    const box = $('#srs-overdue'); if (!box) return;
    const rows = [], now = Date.now();
    for (const [library, bucket] of Object.entries(Store.getReview())) {
      for (const [key, item] of Object.entries(bucket?.words || {})) {
        const info = SrsPolicy.status(item, now);
        if (!info || (!info.warning && !info.handled)) continue;
        rows.push({ library, key, item, info });
      }
    }
    rows.sort((a, b) => Number(a.info.handled) - Number(b.info.handled) || a.info.deadline - b.info.deadline);
    box.hidden = !rows.length;
    const list = box.querySelector('.srs-overdue-list');
    list.replaceChildren();
    if (rows.length) {
      box.querySelector('summary').textContent = `逾期提醒 · ${rows.length} 个词`;
      rows.slice(0, 3).forEach(({ library, item }) => {
        const button = document.createElement('button'); button.type = 'button';
        const label = document.createElement('b'); label.textContent = item.word?.word || '单词';
        const note = document.createElement('span'); note.textContent = overdueText(item);
        button.append(label, note); button.addEventListener('click', () => {
          if (settings.library !== library) { settings.library = library; renderLibraryCards(); syncDependentUI(); commit(); }
          $('#memory-search-input').value = item.word.word;
          $('#memory-search-clear').hidden = false; openMemoryNotebook();
        }); list.appendChild(button);
      });
    }
    const fresh = rows.filter(({ library, key, info }) => {
      const phase = info.handled ? 'handled' : info.urgent ? 'urgent' : 'due';
      const id = JSON.stringify([Store.currentUser()?.id || 'local', library, key, info.due, phase]);
      if (reviewNoticesSeen.has(id)) return false;
      reviewNoticesSeen.add(id); return true;
    });
    if (settings.srsEnabled && fresh.length) {
      const first = fresh[0];
      const message = `${first.item.word.word}：${overdueText(first.item)}${fresh.length > 1 ? `；另有 ${fresh.length - 1} 个词需要复习` : ''}`;
      toast(message);
      if (!companionUp && 'Notification' in window && Notification.permission === 'granted') new Notification('WordPaper · 逾期复习提醒', { body: message });
    }
  }
  let overdueSyncing = false;
  function hasPendingOverdue(review, now) {
    for (const bucket of Object.values(review || {})) {
      if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
      for (const group of Object.values(bucket.groups || {})) {
        if (!Array.isArray(group?.words)) continue;
        for (const word of group.words) {
          if (!word || !word.word) continue;
          const key = String(word.word) + '|' + String(word.meaning || '');
          if (!bucket.words || !bucket.words[key]) return true;
        }
      }
      for (const item of Object.values(bucket.words || {})) {
        const info = SrsPolicy.status(item, now);
        if (info && !info.handled && info.expired) return true;
      }
    }
    return false;
  }
  async function syncOverdueReviews() {
    if (overdueSyncing) return;
    if (Date.now() - lastNotebookAnswerAt < 8000) return;
    const now = Date.now();
    const current = Store.getReview();
    if (!hasPendingOverdue(current, now)) return;
    const all = JSON.parse(JSON.stringify(current));
    if (!SrsPolicy.apply(all, now).length) return;
    overdueSyncing = true;
    try {
      if (Store.currentUser()) { if (!await Store.refreshKey('review')) return; }
      else Store.saveReview(all);
      if (Date.now() - lastNotebookAnswerAt < 8000) return;
      updateSrsUI();
      const modal = $('#memory-modal');
      if (modal && !modal.hidden) renderMemoryNotebook(true);
    } finally { overdueSyncing = false; }
  }
  function updateNotebookCardTime(card, item, now) {
    const schedule = card.querySelector('.memory-schedule'), overdue = card.querySelector('.memory-overdue');
    if (schedule) schedule.textContent = item.due ? `下次复习：${reviewTime(item.due)}${item.due <= now ? ' · 现在可复习' : ''}` : '全部周期完成 · 暂无后续排期';
    if (overdue) { overdue.textContent = overdueText(item); overdue.hidden = !overdue.textContent; }
  }
  function updateNotebookTimes() {
    const modal = $('#memory-modal');
    if (!modal || modal.hidden) return;
    const words = Store.getReview()[settings.library]?.words;
    if (!words) return;
    const now = Date.now();
    const list = $('#memory-notebook-list');
    if (!list) return;
    list.querySelectorAll('.memory-entry[data-review-key]').forEach(card => {
      const item = words[card.dataset.reviewKey];
      if (!item) return;
      updateNotebookCardTime(card, item, now);
    });
  }

  function updateSrsUI() {
    const card = $('.srs-card'); if (!card || !window.Review) return;
    const enabled = !!settings.srsEnabled;
    const openBtn = $('#btn-open-memory'); if (openBtn) openBtn.disabled = false;
    if (Store.isGuest()) $('#btn-guest-remember').hidden = !enabled || selectedWordIndex == null;
    const petOpenBtn = $('#btn-pet-memory'); if (petOpenBtn) petOpenBtn.disabled = false;
    const st = window.Review.stats(settings.library);
    const firstHint = $('#first-review-hint');
    if (firstHint) firstHint.hidden = !enabled || st.total > 0;
    $('#srs-status').innerHTML = enabled
      ? `共学 <b>${st.total}</b> 词 · 还在记 <b>${st.pending}</b> 词 · 已经记住 <b>${st.done}</b> 词${st.failures ? ` · 遗忘 <b>${st.failures}</b> 次` : ''}`
      : '已关闭记忆轮换';
    renderSrsRecords(enabled);
    const cd = $('#srs-countdown');
    const petBadge = $('#pet-memory-badge');
    renderPlanModule();
    renderOverdueStatus(); updateNotebookTimes();
    const hudSrsVal = $('#hud-srs-val');
    const hudSrsPill = $('#hud-srs-pill');
    if (!enabled) {
      cd.hidden = true;
      if (petBadge) petBadge.hidden = true;
      if (hudSrsVal) hudSrsVal.textContent = '关';
      if (hudSrsPill) hudSrsPill.classList.remove('has-due');
      window.MediaChannels?.onLearningStateChanged?.();
      return 0;
    }
    const due = window.Review.dueWords(settings.library);
    if (hudSrsVal) hudSrsVal.textContent = String(due.length);
    if (hudSrsPill) hudSrsPill.classList.toggle('has-due', due.length > 0);
    if (petBadge) {
      petBadge.textContent = String(due.length);
      petBadge.hidden = !due.length;
      petBadge.setAttribute('aria-label', `${due.length} 个词到期`);
    }
    const previousDue = srsDueKeysByLibrary[settings.library] || new Set();
    const currentDue = new Set(due.map(item => window.Review.wordKey(item.word)));
    const newlyDue = due.filter(item => !previousDue.has(window.Review.wordKey(item.word))).length;
    srsDueKeysByLibrary[settings.library] = currentDue;
    const soonest = window.Review.soonestDue(settings.library);
    if (due.length) {
      cd.hidden = false; cd.classList.add('due');
      $('#srs-cd-time').textContent = `${due.length} 个词到点，打开记忆本复习`;

    } else {
      if (soonest) {
        cd.hidden = false; cd.classList.remove('due');
        $('#srs-cd-time').textContent = fmtCountdown(soonest - Date.now());
      } else {
        cd.hidden = true;
      }
    }
    window.MediaChannels?.onLearningStateChanged?.();
    return newlyDue;
  }

  function renderSrsRecords(enabled) {
    const box = $('#srs-records'); if (!box || !window.Review) return;
    box.innerHTML = '';
    if (!enabled) return;
    const records = window.Review.recentWords(settings.library, 4);
    if (!records.length) return;
    records.forEach(item => {
      const row = document.createElement('div'); row.className = 'srs-record';
      const word = document.createElement('b'); word.textContent = item.word.word;
      const stage = document.createElement('em'); stage.textContent = item.stage >= window.Review.INTERVALS_MIN.length ? '已巩固' : `第 ${item.stage + 1} 轮${item.failCount ? ` · 遗忘 ${item.failCount}` : ''}`;
      const due = document.createElement('span'); due.textContent = item.due ? fmtCountdown(item.due - Date.now()) : '完成';
      row.append(word, stage, due); box.appendChild(row);
    });
  }

  let lastNotebookAnswerAt = 0;
  let srsUiDebounceTimer = 0;
  let srsUiPending = false;
  let notebookRemoteRenderTimer = 0;

  function flushDeferredSrsUI() {
    if (srsUiDebounceTimer) {
      clearTimeout(srsUiDebounceTimer);
      srsUiDebounceTimer = 0;
    }
    if (!srsUiPending) return;
    srsUiPending = false;
    updateSrsUI();
  }

  function scheduleDeferredSrsUI(delay) {
    const modal = $('#memory-modal');
    if (!modal || modal.hidden || modal.classList.contains('modal-closing')) {
      srsUiPending = false;
      if (srsUiDebounceTimer) { clearTimeout(srsUiDebounceTimer); srsUiDebounceTimer = 0; }
      updateSrsUI();
      return;
    }
    srsUiPending = true;
    if (srsUiDebounceTimer) clearTimeout(srsUiDebounceTimer);
    srsUiDebounceTimer = setTimeout(() => {
      srsUiDebounceTimer = 0;
      if (!srsUiPending) return;
      srsUiPending = false;
      updateSrsUI();
    }, delay == null ? 600 : delay);
  }

  function scheduleNotebookRemoteRender() {
    const modal = $('#memory-modal');
    if (!modal || modal.hidden || modal.classList.contains('modal-closing')) return;
    const elapsed = Date.now() - lastNotebookAnswerAt;
    if (elapsed >= 1500) {
      if (notebookRemoteRenderTimer) { clearTimeout(notebookRemoteRenderTimer); notebookRemoteRenderTimer = 0; }
      renderMemoryNotebook(true);
      return;
    }
    if (notebookRemoteRenderTimer) clearTimeout(notebookRemoteRenderTimer);
    notebookRemoteRenderTimer = setTimeout(() => {
      notebookRemoteRenderTimer = 0;
      const m = $('#memory-modal');
      if (!m || m.hidden || m.classList.contains('modal-closing')) return;
      renderMemoryNotebook(true);
    }, Math.max(200, 1500 - elapsed));
  }

  function openMemoryNotebook() {
    if (!window.Review) return;
    const modal = $('#memory-modal');
    if (!settings.srsEnabled) {
      settings.srsEnabled = true;
      const toggle = $('#chk-srs'); if (toggle) toggle.checked = true;
      saveSettings(); updateSrsUI(); syncPetMemoryEvents();
      toast('已开启艾宾浩斯记忆复习');
    }
    if (!modal) return;
    renderMemoryNotebook();
    modal.hidden = false;
    // Non-blocking remote refresh: local cache renders immediately (<10ms);
    // remote changes reconcile silently via wordpaper:state-applied.
    if (window.Store && window.Store.currentUser && window.Store.currentUser()) {
      window.Store.refreshKey('review').catch(() => {});
    }
  }
  function closeMemoryNotebook() {
    if (notebookRemoteRenderTimer) {
      clearTimeout(notebookRemoteRenderTimer);
      notebookRemoteRenderTimer = 0;
    }
    if (notebookState.observer) {
      notebookState.observer.disconnect();
      notebookState.observer = null;
    }
    if (notebookState.wheelCarryRaf) {
      cancelAnimationFrame(notebookState.wheelCarryRaf);
      notebookState.wheelCarryRaf = 0;
    }
    flushDeferredSrsUI();
    if (window.Store && window.Store.currentUser && window.Store.currentUser()) {
      window.Store.flush().catch(() => {});
    }
    closeModal($('#memory-modal'));
  }

  function openRequestedMemoryNotebook() {
    const url = new URL(window.location.href);
    if (url.searchParams.get('openMemory') !== '1') return;
    url.searchParams.delete('openMemory');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    openMemoryNotebook();
  }
  /* 每日目标衡量练习投入；SRS 只负责安排长期复习。 */
  const PLAN_METRICS = { total: '学习总次数', recite: '单词背诵次数', sentence: '造句次数' };
  function todayKey() { return window.LearningActivity.dayKey(); }
  function readPlan() { return window.LearningActivity.plan(window.Store.read('dailyPlan', {})); }
  function writePlan(plan) { window.Store.write('dailyPlan', plan); }
  function planCounts(day) {
    return window.LearningActivity.totals(window.Store.read('learningActivity', {}), day, readPlan().learnedByDay[day]);
  }
  function recordDailyActivity(event, stream) {
    const plan = readPlan();
    // Old first-pass totals have already been credited. Snapshot replay must
    // not credit them again; new companions stamp their durable activity ID.
    if (event.action === 'learn' && !event.activityId && Number(event.at) <= plan.activityStartedAt) return;
    const previous = window.Store.read('learningActivity', {});
    const next = window.LearningActivity.record(previous, event, stream);
    if (JSON.stringify(previous) !== JSON.stringify(next)) window.Store.write('learningActivity', next);
    if (event.canceled) {
      const day = window.LearningActivity.dayKey(event.at), receipt = plan.checkins[day];
      if (receipt?.metric && planCounts(day)[receipt.metric] < receipt.target) {
        delete plan.checkins[day]; writePlan(plan);
      }
    }
  }

  function renderPlanModule() {
    const dailyInput = $('#inp-plan-daily'), metricInput = $('#sel-plan-metric');
    if (!dailyInput || !metricInput || !window.Store) return;
    if (!dailyInput.dataset.bound) {
      dailyInput.dataset.bound = '1';
      dailyInput.addEventListener('input', () => { dailyInput.dataset.editing = '1'; });
      dailyInput.addEventListener('blur', () => { delete dailyInput.dataset.editing; renderPlanModule(); });
      const saveGoal = event => {
        const plan = readPlan();
        if (event.target === dailyInput) {
          plan.dailyGoal = window.LearningActivity.plan({ dailyGoal: dailyInput.value }).dailyGoal;
          delete dailyInput.dataset.editing;
        } else plan.metric = metricInput.value;
        writePlan(plan); renderPlanModule();
        toast(`每天${PLAN_METRICS[plan.metric]}目标：${plan.dailyGoal} 次`);
      };
      dailyInput.addEventListener('change', saveGoal);
      metricInput.addEventListener('change', saveGoal);
      $('#btn-plan-checkin').addEventListener('click', () => {
        const plan = readPlan(), day = todayKey(), count = planCounts(day)[plan.metric];
        if (plan.checkins[day] || count < plan.dailyGoal) return;
        plan.checkins[day] = { metric: plan.metric, target: plan.dailyGoal, count };
        writePlan(plan); renderPlanModule(); $('#plan-records').open = true; celebratePlanHit();
      });
    }
    const plan = readPlan(), day = todayKey(), counts = planCounts(day);
    if (!dailyInput.dataset.editing) dailyInput.value = plan.dailyGoal;
    metricInput.value = plan.metric;
    for (const metric of Object.keys(PLAN_METRICS)) {
      $('#plan-count-' + metric).textContent = counts[metric];
      $('#plan-count-' + metric).closest('.plan-metric').classList.toggle('selected', metric === plan.metric);
    }
    const count = counts[plan.metric], reached = count >= plan.dailyGoal;
    const pct = Math.min(100, Math.round(count / plan.dailyGoal * 100));
    const fill = $('#plan-bar-fill');
    fill.style.width = pct + '%'; fill.classList.toggle('done', reached);
    const bar = fill.parentElement;
    bar.setAttribute('aria-valuenow', Math.min(count, plan.dailyGoal));
    bar.setAttribute('aria-valuemax', plan.dailyGoal);
    bar.setAttribute('aria-valuetext', `${PLAN_METRICS[plan.metric]} ${count} / ${plan.dailyGoal} 次`);
    $('#plan-progress-text').textContent = `${count}/${plan.dailyGoal} 次`;
    const hudPlanVal = $('#hud-plan-val');
    const hudPlanPill = $('#hud-plan-pill');
    if (hudPlanVal) hudPlanVal.textContent = `${count}/${plan.dailyGoal}`;
    if (hudPlanPill) hudPlanPill.classList.toggle('reached', reached);
    $('#plan-rule').textContent = plan.metric === 'total'
      ? '背诵 1 次 + 造句 1 次 = 2 次学习。各词库合计，同一个词反复练习也计入。'
      : plan.metric === 'recite'
        ? '首轮学习、桌面抽查、记忆本复习，每作答一次计一次；答错、模糊也计入。'
        : '每完成一次造句批改计一次，不要求满分；修改后再次完成批改也计入。';
    let streak = 0;
    const cursor = new Date();
    if (!plan.checkins[day]) cursor.setDate(cursor.getDate() - 1);
    while (plan.checkins[window.LearningActivity.dayKey(cursor)]) { streak++; cursor.setDate(cursor.getDate() - 1); }
    $('#plan-streak').textContent = `${streak} 天`;
    const checkin = $('#btn-plan-checkin'), done = Boolean(plan.checkins[day]);
    checkin.disabled = done || !reached;
    checkin.textContent = done ? '今日已打卡 ✓' : reached ? '今日目标达成，打卡 ✓' : `还差 ${plan.dailyGoal - count} 次${plan.metric === 'sentence' ? '造句' : plan.metric === 'recite' ? '背诵' : '学习'}`;
    const receipt = plan.checkins[day], note = $('#plan-checkin-note');
    note.hidden = !receipt?.metric || (receipt.metric === plan.metric && receipt.target === plan.dailyGoal);
    note.textContent = note.hidden ? '' : `今天已按「${PLAN_METRICS[receipt.metric]} ${receipt.target} 次」打卡，调整目标后可继续练习。`;
    const history = $('#plan-history');
    history.innerHTML = '';
    for (let i = 13; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const k = window.LearningActivity.dayKey(d), daily = planCounts(k);
      const cell = document.createElement('span');
      cell.className = 'ph-day' + (plan.checkins[k] ? ' hit' : '') + (i === 0 ? ' today' : '');
      cell.title = k + (plan.checkins[k] ? ' · 已打卡' : '') + ` · 背诵 ${daily.recite} 次 · 造句 ${daily.sentence} 次`;
      cell.setAttribute('aria-label', cell.title); cell.textContent = d.getDate();
      history.appendChild(cell);
    }
    renderDailyWordRecords();
  }
  function renderDailyWordRecords() {
    const input = $('#plan-record-date'), box = $('#plan-word-records');
    if (!input || !box) return;
    const today = todayKey();
    if (!input.value || (input.dataset.followToday === '1' && input.value !== today)) { input.value = today; input.dataset.followToday = '1'; }
    input.max = today;
    if (!input.dataset.bound) { input.dataset.bound = '1'; input.addEventListener('change', () => { input.dataset.followToday = input.value === todayKey() ? '1' : '0'; renderDailyWordRecords(); }); }
    const rows = LearningActivity.wordsForDay(Store.read('learningActivity', {}), input.value);
    $('#plan-record-count').textContent = `${rows.length} 词`;
    box.innerHTML = '';
    if (!rows.length) { box.textContent = '这一天还没有逐词记录。本版起每次学习会自动保存单词与排期，旧版合计仍保留。'; return; }
    const review = Store.getReview();
    rows.forEach(row => {
      const div = document.createElement('div'); div.className = 'plan-word-record';
      const word = document.createElement('b'); word.textContent = row.word.word;
      const counts = document.createElement('span');
      const lib = LIBRARIES.find(lib => lib.id === row.library);
      counts.textContent = `${lib?.name || row.library} · 背诵 ${row.recite} 次 · 造句 ${row.sentence} 次`;
      const time = document.createElement('small'); time.textContent = `最后练习：${reviewTime(row.lastAt)}`;
      const item = review[row.library]?.words?.[Review.wordKey(row.word)];
      const next = document.createElement('span');
      const due = item ? item.due : row.nextDue;
      next.textContent = due ? `下次复习：${reviewTime(due)}${due <= Date.now() ? ' · 现在可复习' : ''}`
        : due === null ? '全部周期完成 · 暂无后续排期' : '尚无复习排期（仅造句不会推进复习周期）';
      div.append(word, counts, time, next);
      if (item && overdueText(item)) { const note = document.createElement('small'); note.textContent = overdueText(item); div.appendChild(note); }
      box.appendChild(div);
    });
  }

  /* 达标庆祝:派大星开心跳 + 撒花特效 + 音效(经伴侣)。 */
  function celebratePlanHit() {
    if (Store.isGuest()) { toast('今日目标达成！'); return; }
    toast('今日目标达成！派大星为你欢呼～');
    try { fetch('pet-celebrate.php', { method: 'POST', headers: companionCsrfHeaders() }); } catch (e) {}
  }

  /* 导入背单词进度:读文件 → 先 dryRun 看统计,再真正落库。
   * 与现有进度**合并**(stage 高者胜、due 取更早、计数取大、事件去重),
   * 不会覆盖或删除你现有的记录。 */
  function bindProgressImport() {
    const input = $('#file-import-progress');
    const status = $('#memory-import-status');
    if (Store.isGuest() || !input || input.dataset.bound === '1') return;
    input.dataset.bound = '1';
    const setStatus = (text, warn) => {
      if (!status) return;
      status.textContent = text || '';
      status.classList.toggle('warn', Boolean(warn));
    };
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.value = '';                       // 允许重复选同一个文件
      if (!file) return;
      if (file.size > 8 * 1024 * 1024) { setStatus('文件太大了（8MB 以内）', true); return; }
      setStatus('正在读取…');
      let payload;
      try {
        payload = JSON.parse(await file.text());
      } catch (e) {
        setStatus('不是有效的 JSON 文件', true);
        return;
      }
      const csrf = () => { try { return window.Store.csrfToken() || ''; } catch { return ''; } };
      const post = (dryRun) => fetch('api/import/progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
        body: JSON.stringify({ payload, dryRun }),
      }).then(async r => ({ ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) }));

      try {
        const preview = await post(true);
        if (!preview.ok) { setStatus((preview.data && preview.data.error) || '无法识别这份文件', true); return; }
        if (!preview.data.imported) { setStatus('这份文件里没有可导入的词', true); return; }
        const d = preview.data;
        const msg = `将合并 ${d.imported} 个词（新增 ${d.added} · 升级 ${d.upgraded} · 合并 ${d.merged}）`;
        if (!window.confirm(msg + '。\n\n不会删除你现有的记录，确定导入吗？')) { setStatus('已取消'); return; }
        setStatus('正在导入…');
        const done = await post(false);
        if (!done.ok) { setStatus((done.data && done.data.error) || '导入失败', true); return; }
        const r2 = done.data;
        setStatus(`已导入 ${r2.imported} 个词（新增 ${r2.added} · 升级 ${r2.upgraded} · 合并 ${r2.merged}）`);
        // 让页面拿到服务端新状态并重绘
        try { await window.Store.init(); } catch (e) {}
        renderMemoryNotebook();
        updateSrsUI();
      } catch (e) {
        setStatus('导入失败：' + (e.message || '网络错误'), true);
      }
    });
  }

  /* 记忆本搜索:按词或释义过滤;实时输入、清空按钮。 */
  function bindMemorySearch() {
    const input = $('#memory-search-input'), clear = $('#memory-search-clear');
    if (!input || input.dataset.bound === '1') return;
    input.dataset.bound = '1';
    let timer = null;
    input.addEventListener('input', () => {
      if (clear) clear.hidden = !input.value;
      clearTimeout(timer);
      timer = setTimeout(renderMemoryNotebook, 120);   // 轻微防抖
    });
    if (clear) clear.addEventListener('click', () => { input.value = ''; clear.hidden = true; renderMemoryNotebook(); input.focus(); });
  }

  function renderNotebookSummary() {
    const st = window.Review.stats(settings.library);
    $('#memory-summary').innerHTML =
      `<span class="memory-pill memory-pill-due">到点该复习 <b>${st.due}</b></span>` +
      `<span class="memory-pill">还在记 <b>${st.pending}</b></span>` +
      `<span class="memory-pill">已经记住 <b>${st.done}</b></span>` +
      `<span class="memory-pill memory-pill-forgot">遗忘 <b>${st.failures}</b> 次</span>`;
  }

  const NOTEBOOK_CHUNK_SIZE = 48;
  const notebookState = {
    items: [],
    rendered: 0,
    renderedCards: 0,
    totalCards: 0,
    now: 0,
    footer: null,
    observer: null,
    wheelCarryRaf: 0,
  };

  function notebookCardVersion(item) {
    return `${item.word.word}\0${item.word.meaning || ''}\0${item.word.pos || ''}\0${item.stage}\0${item.due ?? ''}\0${item.manualMastered ? 1 : 0}\0${item.reviewCount || 0}\0${item.petQuiz?.count || 0}\0${item.lastUndo?.activityId || ''}\0${item.lastUndo?.at || ''}`;
  }
  function buildNotebookCard(item, masteredFlag, now) {
    const ROUNDS = window.Review.INTERVALS_MIN.length;
    /* 卡片来源标注:🐾=派大星考过(patrickQuiz 事件 / markPetQuiz);🆕=新词(还没作答过)。 */
    const petTag = item.petQuiz && item.petQuiz.count ? '<span class="memory-tag pet">派大星考过' + (item.petQuiz.count > 1 ? '×' + item.petQuiz.count : '') + '</span>' : '';
    const newTag = !item.manualMastered && (Number(item.reviewCount) || 0) === 0 ? '<span class="memory-tag new">新词</span>' : '';

    const dueNow = !!(item.due && item.due <= now);
    const card = document.createElement('article');
    card.dataset.reviewKey = window.Review.wordKey(item.word);
    card.reviewVersion = notebookCardVersion(item);
    card.className = 'memory-entry' + (dueNow && !masteredFlag ? ' due' : '') + (masteredFlag ? ' mastered' : '');
    const meta = masteredFlag
      ? (item.manualMastered ? '已手动标熟 · 不再安排复习' : `已经记住 · 复习了 ${item.reviewCount || 0} 次`)
      : dueNow
        ? `到点了 · 先回想再作答（第 ${item.stage + 1}/${ROUNDS} 轮）`
        : `还在记 · 第 ${item.stage + 1}/${ROUNDS} 轮 · ${fmtCountdown(item.due - now)}后考你`;
    const meaningClass = masteredFlag ? 'memory-meaning' : 'memory-meaning locked';
    const meaningText = masteredFlag ? escapeHTML((item.word.pos ? item.word.pos + ' ' : '') + (item.word.meaning || '')) : '中文释义已遮盖';
    const actionsHTML = (dueNow && !masteredFlag)
      ? '<div class="memory-actions">'
        + '<button type="button" class="memory-answer forgot">不会</button>'
        + '<button type="button" class="memory-answer fuzzy">模糊</button>'
        + '<button type="button" class="memory-answer remembered">背过了</button>'
        + '</div>'
      : '';
    const scheduleText = item.due ? `下次复习：${reviewTime(item.due)}${item.due <= now ? ' · 现在可复习' : ''}` : '全部周期完成 · 暂无后续排期';
    const overdueMsg = overdueText(item);
    card.innerHTML = `<b>${escapeHTML(item.word.word)}</b>`
      + `<span class="memory-tags">${petTag}${newTag}</span>`
      + `<span class="memory-meta">${meta}</span>`
      + `<span class="${meaningClass}" aria-label="${masteredFlag ? '已记住，显示释义' : '作答后显示中文释义'}">${meaningText}</span>`
      + actionsHTML
      + `<span class="memory-schedule">${escapeHTML(scheduleText)}</span>`
      + `<span class="memory-overdue"${overdueMsg ? '' : ' hidden'}>${escapeHTML(overdueMsg)}</span>`;
    return card;
  }

  function renderNotebookDescriptor(desc, now, existing, isDue) {
    if (desc.kind === 'head') {
      const head = document.createElement('div');
      head.className = 'memory-section-head' + (desc.masteredFlag ? ' mastered' : '');
      head.innerHTML = `<span class="memory-section-title">${desc.title}</span><span class="memory-section-count">${desc.count} 词</span><span class="memory-section-hint">${desc.hint}</span>`;
      return head;
    }
    if (desc.kind === 'empty') {
      const note = document.createElement('div');
      note.className = 'memory-empty memory-section-empty';
      note.textContent = desc.text;
      return note;
    }
    const card = existing ? existing.get(desc.key) : null;
    const keep = card && card.reviewVersion === notebookCardVersion(desc.item)
      && (card.classList.contains('answered') || card.classList.contains('due') === (isDue(desc.item) && !desc.masteredFlag));
    return keep ? card : buildNotebookCard(desc.item, desc.masteredFlag, now);
  }

  function clearNotebookState() {
    notebookState.items = [];
    notebookState.rendered = 0;
    notebookState.renderedCards = 0;
    notebookState.totalCards = 0;
    if (notebookState.observer) {
      notebookState.observer.disconnect();
      notebookState.observer = null;
    }
    if (notebookState.footer) {
      notebookState.footer.remove();
      notebookState.footer = null;
    }
    if (notebookState.wheelCarryRaf) {
      cancelAnimationFrame(notebookState.wheelCarryRaf);
      notebookState.wheelCarryRaf = 0;
    }
  }

  function updateNotebookFooter(list) {
    const remaining = Math.max(0, notebookState.totalCards - notebookState.renderedCards);
    if (!remaining || notebookState.rendered >= notebookState.items.length) {
      if (notebookState.observer) {
        notebookState.observer.disconnect();
        notebookState.observer = null;
      }
      if (notebookState.footer) {
        notebookState.footer.remove();
        notebookState.footer = null;
      }
      return;
    }
    if (!notebookState.footer) {
      const footer = document.createElement('div');
      footer.className = 'memory-load-more';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip memory-load-more-btn';
      footer.appendChild(btn);
      notebookState.footer = footer;
    }
    const btn = notebookState.footer.querySelector('.memory-load-more-btn');
    if (btn) btn.textContent = `显示剩余 ${remaining} 词`;
    if (notebookState.footer.parentNode !== list || list.lastElementChild !== notebookState.footer) {
      list.appendChild(notebookState.footer);
    }
    if (!notebookState.observer && typeof IntersectionObserver === 'function') {
      notebookState.observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) appendNotebookChunks(1);
      }, { root: list, rootMargin: '400px 0px', threshold: 0 });
      notebookState.observer.observe(notebookState.footer);
    }
  }

  function appendNotebookChunks(chunkCount) {
    const list = $('#memory-notebook-list');
    if (!list || notebookState.rendered >= notebookState.items.length) return 0;
    const targetCards = notebookState.renderedCards + Math.max(1, chunkCount || 1) * NOTEBOOK_CHUNK_SIZE;
    const frag = document.createDocumentFragment();
    const now = notebookState.now || Date.now();
    const isDue = item => !!(item.due && item.due <= now);
    let added = 0;
    while (notebookState.rendered < notebookState.items.length) {
      const desc = notebookState.items[notebookState.rendered];
      const hasMoreCards = notebookState.renderedCards < notebookState.totalCards;
      if (notebookState.renderedCards >= targetCards && hasMoreCards && (desc.kind === 'card' || desc.kind === 'head')) break;
      frag.appendChild(renderNotebookDescriptor(desc, now, null, isDue));
      notebookState.rendered++;
      if (desc.kind === 'card') {
        notebookState.renderedCards++;
        added++;
      }
    }
    if (frag.childNodes.length) {
      if (notebookState.footer && notebookState.footer.parentNode === list) {
        list.insertBefore(frag, notebookState.footer);
      } else {
        list.appendChild(frag);
      }
    }
    updateNotebookFooter(list);
    return added;
  }

  function bindMemoryNotebookList() {
    const list = $('#memory-notebook-list');
    if (!list || list.dataset.bound === '1') return;
    list.dataset.bound = '1';
    list.addEventListener('click', event => {
      const moreBtn = event.target.closest('.memory-load-more-btn');
      if (moreBtn && list.contains(moreBtn)) {
        const remaining = Math.max(0, notebookState.totalCards - notebookState.renderedCards);
        const chunks = Math.max(1, Math.ceil(Math.min(remaining, 500) / NOTEBOOK_CHUNK_SIZE));
        appendNotebookChunks(chunks);
        return;
      }
      const answerBtn = event.target.closest('.memory-answer');
      if (answerBtn && list.contains(answerBtn)) {
        const card = answerBtn.closest('.memory-entry');
        const grade = answerBtn.classList.contains('forgot') ? 'forgot'
          : answerBtn.classList.contains('fuzzy') ? 'fuzzy'
          : 'remembered';
        answerNotebookWord(card, grade);
        return;
      }
      const undoBtn = event.target.closest('.memory-undo');
      if (undoBtn && list.contains(undoBtn)) {
        const card = undoBtn.closest('.memory-entry');
        undoNotebookWord(card);
      }
    });
    list.addEventListener('scroll', () => {
      if (notebookState.rendered >= notebookState.items.length) return;
      if (list.scrollHeight - list.clientHeight - list.scrollTop < 420) {
        appendNotebookChunks(1);
      }
    }, { passive: true });
    list.addEventListener('wheel', event => {
      if (event.deltaY < 0) {
        if (notebookState.wheelCarryRaf) {
          cancelAnimationFrame(notebookState.wheelCarryRaf);
          notebookState.wheelCarryRaf = 0;
        }
        return;
      }
      if (event.deltaY <= 0 || notebookState.rendered >= notebookState.items.length) return;
      const rem = list.scrollHeight - list.clientHeight - list.scrollTop;
      const overshoot = event.deltaY - rem;
      if (overshoot <= 0) return;
      const cols = window.innerWidth <= 620 ? 1 : 2;
      const estChunkHeight = Math.max(500, (NOTEBOOK_CHUNK_SIZE / cols) * 150);
      const chunksNeeded = Math.max(1, Math.ceil(overshoot / estChunkHeight));
      const startTop = list.scrollTop;
      const targetTop = startTop + event.deltaY;
      appendNotebookChunks(chunksNeeded);
      if (notebookState.wheelCarryRaf) cancelAnimationFrame(notebookState.wheelCarryRaf);
      notebookState.wheelCarryRaf = requestAnimationFrame(() => {
        notebookState.wheelCarryRaf = 0;
        const maxTop = Math.max(0, list.scrollHeight - list.clientHeight);
        const desired = Math.min(maxTop, targetTop);
        if (list.scrollTop < desired - 2) list.scrollTop = desired;
      });
    }, { passive: true });
  }

  function renderMemoryNotebook(preserve) {
    const list = $('#memory-notebook-list');
    if (!list || !window.Review) return;
    bindProgressImport();
    bindMemorySearch();
    bindMemoryNotebookList();
    const active = window.Review.activeWords(settings.library);
    const mastered = window.Review.masteredWords(settings.library);
    const now = Date.now();
    const isDue = (item) => !!(item.due && item.due <= now);
    renderNotebookSummary();

    const empty = message => {
      clearNotebookState();
      const note = document.createElement('div');
      note.className = 'memory-empty';
      note.textContent = message;
      list.replaceChildren(note);
    };
    if (!active.length && !mastered.length) {
      const hint = Store.isGuest() ? '点选壁纸预览中的单词，然后点「加入记忆本」。' : '在小程序或桌面小词灵标记首次学习后，这里会显示单词和下次复习时间。';
      empty('还没有记忆记录。' + hint);
      return;
    }

    const existing = new Map();
    const existingCards = [];
    const answeredKeys = new Set();
    const focused = document.activeElement;
    let anchor = null, anchorTop = 0;
    if (preserve === true) {
      for (const card of list.querySelectorAll('.memory-entry')) {
        const key = card.dataset.reviewKey;
        if (key) {
          existing.set(key, card);
          if (card.classList.contains('answered')) answeredKeys.add(key);
        }
        existingCards.push(card);
      }
      // Binary search for the first visible card when scrolled (O(log N) layout reads instead of O(N)).
      if (list.scrollTop > 0 && existingCards.length) {
        const listTop = list.getBoundingClientRect().top;
        let lo = 0, hi = existingCards.length - 1, found = -1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (existingCards[mid].getBoundingClientRect().bottom > listTop) {
            found = mid;
            hi = mid - 1;
          } else {
            lo = mid + 1;
          }
        }
        if (found >= 0) {
          anchor = existingCards[found];
          anchorTop = anchor.getBoundingClientRect().top;
        }
      }
    }

    const q = String(($('#memory-search-input') || {}).value || '').trim().toLowerCase();
    const hit = (item) => !q
      || String(item.word.word || '').toLowerCase().includes(q)
      || String(item.word.meaning || '').toLowerCase().includes(q);
    const activeFiltered = active.filter(hit);
    let masteredFiltered = mastered.filter(hit);
    // Keep cards answered during this open session visible in place during background syncs
    // (even if they graduated on round 8 or moved to a future due time) so revealed meaning & undo stay intact.
    if (preserve === true && answeredKeys.size) {
      const keptInActive = [];
      const stillMastered = [];
      for (const item of masteredFiltered) {
        if (answeredKeys.has(window.Review.wordKey(item.word))) keptInActive.push(item);
        else stillMastered.push(item);
      }
      if (keptInActive.length) {
        activeFiltered.push(...keptInActive);
        masteredFiltered = stillMastered;
      }
    }
    const sortDue = (item) => {
      if (preserve === true && answeredKeys.size) {
        const key = window.Review.wordKey(item.word);
        if (answeredKeys.has(key) && item.lastUndo?.snapshot?.due) return item.lastUndo.snapshot.due;
      }
      return item.due;
    };
    const sortIsDue = (item) => {
      const d = sortDue(item);
      return !!(d && d <= now);
    };
    const sortedActive = activeFiltered.slice().sort((a, b) => (sortIsDue(b) - sortIsDue(a)) || ((sortDue(a) || Infinity) - (sortDue(b) || Infinity)));
    const sortedMastered = masteredFiltered.slice().sort((a, b) => ((b.lastSeenAt || b.learnedAt || 0) - (a.lastSeenAt || a.learnedAt || 0)));
    if (q && !sortedActive.length && !sortedMastered.length) {
      empty(`没有找到「${q}」相关的词`);
      return;
    }

    const descriptors = [];
    let totalCards = 0;
    const pushSection = (title, hint, items, masteredFlag, emptyNote) => {
      descriptors.push({ kind: 'head', title, hint, count: items.length, masteredFlag });
      if (!items.length) {
        descriptors.push({ kind: 'empty', text: emptyNote });
        return;
      }
      for (const item of items) {
        descriptors.push({ kind: 'card', item, key: window.Review.wordKey(item.word), masteredFlag });
        totalCards++;
      }
    };
    pushSection('还在记', '到点的排在最前面，答「背过了」进入下一轮；跑满 8 轮就毕业', sortedActive, false, '没有还在记的词 —— 全都记住了');
    pushSection('已经记住', '跑满全部 8 轮复习，以后不用再管', sortedMastered, true, '还没有已经记住的词 —— 跑满 8 轮复习的词会自动进到这里。');

    if (notebookState.observer) {
      notebookState.observer.disconnect();
      notebookState.observer = null;
    }
    notebookState.items = descriptors;
    notebookState.totalCards = totalCards;
    notebookState.now = now;

    if (preserve !== true) {
      notebookState.rendered = 0;
      notebookState.renderedCards = 0;
      if (notebookState.footer) { notebookState.footer.remove(); notebookState.footer = null; }
      const frag = document.createDocumentFragment();
      while (notebookState.rendered < descriptors.length) {
        const desc = descriptors[notebookState.rendered];
        const hasMoreCards = notebookState.renderedCards < totalCards;
        if (notebookState.renderedCards >= NOTEBOOK_CHUNK_SIZE && hasMoreCards && (desc.kind === 'card' || desc.kind === 'head')) break;
        frag.appendChild(renderNotebookDescriptor(desc, now, null, isDue));
        notebookState.rendered++;
        if (desc.kind === 'card') notebookState.renderedCards++;
      }
      list.replaceChildren(frag);
      list.scrollTop = 0;
      updateNotebookFooter(list);
      return;
    }

    // Preserve mode: keep at least the currently rendered window + anchor card attached.
    let targetCards = Math.max(NOTEBOOK_CHUNK_SIZE, existingCards.length);
    if (anchor?.dataset?.reviewKey) {
      const anchorKey = anchor.dataset.reviewKey;
      let cardOrdinal = 0;
      for (const desc of descriptors) {
        if (desc.kind !== 'card') continue;
        if (desc.key === anchorKey) {
          targetCards = Math.max(targetCards, cardOrdinal + 2);
          break;
        }
        cardOrdinal++;
      }
    }
    const rows = [];
    let idx = 0, renderedCards = 0;
    while (idx < descriptors.length) {
      const desc = descriptors[idx];
      const hasMoreCards = renderedCards < totalCards;
      if (renderedCards >= targetCards && hasMoreCards && (desc.kind === 'card' || desc.kind === 'head')) break;
      rows.push(renderNotebookDescriptor(desc, now, existing, isDue));
      idx++;
      if (desc.kind === 'card') renderedCards++;
    }
    notebookState.rendered = idx;
    notebookState.renderedCards = renderedCards;

    // Keep unchanged cards attached, including their revealed meaning and undo control.
    const remaining = Math.max(0, totalCards - renderedCards);
    if (remaining && idx < descriptors.length) {
      if (!notebookState.footer) {
        const footer = document.createElement('div');
        footer.className = 'memory-load-more';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chip memory-load-more-btn';
        footer.appendChild(btn);
        notebookState.footer = footer;
      }
      const btn = notebookState.footer.querySelector('.memory-load-more-btn');
      if (btn) btn.textContent = `显示剩余 ${remaining} 词`;
      rows.push(notebookState.footer);
    } else if (notebookState.footer) {
      notebookState.footer = null;
    }
    const keep = new Set(rows);
    for (const child of Array.from(list.children)) if (!keep.has(child)) child.remove();
    const newAboveAnchor = [];
    const anchorRowIdx = anchor ? rows.indexOf(anchor) : -1;
    rows.forEach((node, i) => {
      if (anchorRowIdx > 0 && i < anchorRowIdx && node.classList?.contains('memory-entry') && !existing.has(node.dataset.reviewKey)) {
        node.style.contentVisibility = 'visible';
        newAboveAnchor.push(node);
      }
      const next = list.children[i];
      if (node !== next) list.insertBefore(node, next || null);
    });
    updateNotebookFooter(list);
    if (focused && list.contains(focused) && document.activeElement !== focused) focused.focus({ preventScroll: true });
    if (anchor?.isConnected) list.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
    if (newAboveAnchor.length) {
      requestAnimationFrame(() => {
        for (const node of newAboveAnchor) node.style.contentVisibility = '';
      });
    }
  }

  function answerNotebookWord(card, grade) {
    if (!card || !card.isConnected || card.dataset.answered === '1') return;
    const key = card.dataset.reviewKey;
    const item = key ? Store.getReview()[settings.library]?.words?.[key] : null;
    if (!item || !item.word) { toast('这张词卡还没到复习时间'); renderMemoryNotebook(); return; }
    card.dataset.answered = '1';
    card.dataset.answerGrade = grade;
    lastNotebookAnswerAt = Date.now();
    // getRandomValues also works on the supported plain-HTTP LAN origin.
    const activityId = 'notebook:' + Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
    const result = window.Review.reviewWord(settings.library, item.word, grade, { activityId });
    if (!result || result.action === 'missing' || result.action === 'early') {
      delete card.dataset.answered;
      delete card.dataset.answerGrade;
      toast('这张词卡还没到复习时间');
      renderMemoryNotebook();
      return;
    }
    if (result.item?.lastUndo?.activityId === activityId) recordDailyActivity({ action: 'review', activityId, at: result.item.lastUndo.at,
      library: settings.library, word: item.word, nextDue: result.item.due });
    card.reviewVersion = notebookCardVersion(result.item);
    const meaning = card.querySelector('.memory-meaning');
    if (meaning) {
      meaning.classList.remove('locked');
      meaning.removeAttribute('aria-label');
      meaning.textContent = (item.word.pos ? item.word.pos + ' ' : '') + (item.word.meaning || '');
    }
    const restoreFocus = card.contains(document.activeElement) && !card.closest('[hidden], .modal-closing');
    card.classList.remove('due'); card.classList.add('answered', grade === 'forgot' ? 'forgotten' : grade);
    const actions = card.querySelector('.memory-actions'); if (actions) actions.remove();
    const meta = card.querySelector('.memory-meta');
    if (meta) {
      meta.textContent =
        result.action === 'mastered' ? '全部周期完成 · 已真正记住' :
        result.action === 'fuzzy' ? '有点模糊 · 不进不退，稍后再考一次' :
        result.action === 'forgot' ? '已记录不会 · 20 分钟后重新开始' :
        '本轮通过 · 已安排下一周期';
    }
    updateNotebookCardTime(card, result.item, Date.now());
    const resultTag = document.createElement('span'); resultTag.className = 'memory-result';
    resultTag.textContent = result.action === 'fuzzy' ? '≈ 模糊' : (result.action === 'forgot' ? '↺ 不会' : '✓ 背过了');
    card.appendChild(resultTag);
    // 防误触:作答后可撤销,恢复到点击前状态（由 #memory-notebook-list 事件委托处理）。
    const undoBtn = document.createElement('button'); undoBtn.type = 'button'; undoBtn.className = 'memory-undo'; undoBtn.textContent = '撤销';
    card.appendChild(undoBtn);
    if (restoreFocus) undoBtn.focus({ preventScroll: true });
    const gradeMsg = {
      remembered: `${item.word.word}：背过了，进入下一轮`,
      fuzzy: `${item.word.word}：模糊，稍后再考一次（不进不退）`,
      forgot: `${item.word.word}：不会，20 分钟后重新开始`,
    };
    toast(gradeMsg[grade] || gradeMsg.remembered);
    renderNotebookSummary();
    scheduleDeferredSrsUI(600);
    // 作答后的中文一直保留，直到用户关闭或重新打开记忆本；不再定时遮回去。
  }
  function undoNotebookWord(card) {
    if (!card || !card.isConnected || card.dataset.answered !== '1') return;
    const key = card.dataset.reviewKey;
    const grade = card.dataset.answerGrade || 'remembered';
    const item = key ? Store.getReview()[settings.library]?.words?.[key] : null;
    const previous = item?.lastUndo;
    const result = item ? window.Review.undoReview(settings.library, item.word) : null;
    if (!result || result.action !== 'undo') {
      toast('该词排期已更新，没有可撤销的操作');
      renderMemoryNotebook();
      scheduleDeferredSrsUI(0);
      return;
    }
    lastNotebookAnswerAt = Date.now();
    if (previous?.activityId) recordDailyActivity({ action: 'review', activityId: previous.activityId, at: previous.at, canceled: true });
    toast(`${item.word.word}：已撤销，恢复到作答前`);
    const restoreFocus = card.contains(document.activeElement) && !card.closest('[hidden], .modal-closing');
    const restored = buildNotebookCard(result.item, result.item.stage >= window.Review.INTERVALS_MIN.length, Date.now());
    card.replaceWith(restored);
    if (restoreFocus) restored.querySelector('.memory-answer.' + grade)?.focus({ preventScroll: true });
    renderNotebookSummary();
    scheduleDeferredSrsUI(600);
  }

  const HTML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function escapeHTML(value) { return String(value || '').replace(/[&<>"']/g, ch => HTML_ESC[ch]); }


  async function enableSrsNotifications() {
    if (!('Notification' in window)) { toast('当前浏览器不支持系统提醒，会继续使用页面弹提醒'); return; }
    if (Notification.permission === 'granted') { toast('系统复习提醒已开启'); return; }
    if (Notification.permission === 'denied') { toast('系统提醒已被浏览器关闭，请在浏览器网站设置中允许通知'); return; }
    const permission = await Notification.requestPermission();
    toast(permission === 'granted' ? '系统复习提醒已开启 ✓' : '未允许系统提醒，仍会在页面内提醒');
  }

  function startSrsTicker() {
    clearInterval(srsTimer);
    srsTimer = setInterval(async () => {
      await syncOverdueReviews();
      const memoryOpen = $('#memory-modal') && !$('#memory-modal').hidden;
      if (memoryOpen && Date.now() - lastNotebookAnswerAt < 8000) return;
      const newlyDue = updateSrsUI();
      // 每一批新增到期词都重绘一次；不再用同一 tick 内两个必然相等的计数比较。
      // 记忆本开着时跳过重绘(见 syncPetCurrent 的闪屏注),关闭后下一 tick 补上。
      if (newlyDue > 0 && !memoryOpen) refresh(false);
    }, 15000);
    if (Store.isGuest()) return;
    setInterval(syncPetMemoryEvents, 15000);
    setInterval(pushPetQuiz, 45000);   // 派大星抽查推送(内部有条件闸,非到期/非派大星空转)
    setTimeout(pushPetQuiz, 4000);     // 页面打开 4s 后先推一次,不用等第一个 45s tick
    setInterval(syncPetCurrent, 5000);   // 小词灵词代际轮询：点词/翻页后 ≤5s 预览对齐
  }

  /* 派大星抽查:把当前到期词推给伴侣,派大星弹 4 选 1 卡。作答经
   * petMemoryEvents(action:'quiz') 流回来,由 syncPetMemoryEvents 走艾宾浩斯链。
   * 条件闸:srsEnabled + 到期词非空 + 节流 90s(避免多标签页/频繁弹卡打扰)。 */
  let lastQuizPushAt = 0;
  async function pushPetQuiz() {
    if (!settings || !settings.srsEnabled || !window.Review) return;
    if (!petCurrentSupported) return;
    if (Date.now() - lastQuizPushAt < 90000) return;   // 90s 节流,避免连弹与多余拉取
    if (Date.now() - lastNotebookAnswerAt < 8000) return;
    if (window.Store.currentUser() && !await window.Store.refreshKey('review')) return;
    const due = window.Review.dueWords(settings.library);
    if (!due.length) return;
    lastQuizPushAt = Date.now();
    try {
      // 不依赖 companionUp 缓存:页面刚打开时它还是 false,会让抽查永远不触发。
      // 直接 POST,伴侣不在就静默失败(下一次 tick 再试)。
      const r = await fetch('pet-quiz.php', {
        method: 'POST', headers: companionCsrfHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          action: 'offer', library: settings.library,
          words: due.slice(0, 8).map(item => Object.assign({}, item.word, { stage: item.stage, due: item.due })),
        }),
      });
      if (r.status === 404) { petCurrentSupported = false; return; }
      const j = await r.json().catch(() => ({}));
      if (j && j.offered) {
        companionUp = true;
        toast('派大星要抽查你 ' + j.word + '，看桌面～');
      }
    } catch (e) { /* 伴侣未运行时静默跳过 */ }
  }

  function deviceCursorStorageKey(name) {
    const user = window.Store && typeof window.Store.currentUser === 'function' ? window.Store.currentUser() : null;
    const scope = user && user.id != null ? String(user.id) : 'local';
    return `wp:device:${scope}:${name}`;
  }
  function readDeviceCursor(name, fallback) {
    const storageKey = deviceCursorStorageKey(name);
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {}
    // One-time seamless migration fallback from legacy cloud-synced Store cursor.
    try {
      const legacy = window.Store && typeof window.Store.read === 'function' ? window.Store.read(name, fallback) : fallback;
      return legacy == null ? fallback : legacy;
    } catch {
      return fallback;
    }
  }
  function writeDeviceCursor(name, nextValue) {
    const storageKey = deviceCursorStorageKey(name);
    const serialized = JSON.stringify(nextValue);
    try {
      if (window.localStorage.getItem(storageKey) === serialized) return false;
      window.localStorage.setItem(storageKey, serialized);
      return true;
    } catch {
      return false;
    }
  }

  async function syncPetMemoryEvents() {
    if (Store.isGuest() || petMemorySyncing || !window.Review || !settings) return;
    petMemorySyncing = true;
    const storedCursor = readDeviceCursor('petMemoryCursor', {});
    const cursor = storedCursor && typeof storedCursor === 'object' ? storedCursor : { streamId: '', lastId: Number(storedCursor) || 0 };
    try {
      const r = await fetch(`pet-memory-events.json?after=${Number(cursor.lastId) || 0}&stream=${encodeURIComponent(cursor.streamId || '')}`, { cache: 'no-store' });
      if (!r.ok) return;
      const data = await r.json(); const events = Array.isArray(data.events) ? data.events : [];
      const snapshot = data.reset && Array.isArray(data.snapshot) ? data.snapshot : [];
      const user = window.Store.currentUser();
      const localAnswers = snapshot.concat(events).some(event => event.srsApplied && user && Number(event.userId) === user.id);
      if (localAnswers && !await window.Store.refreshKey('review')) return;
      if (events.length && user && !await window.Store.refreshKey('learningActivity')) return;
      let quizApplied = 0;
      let sentences = 0;
      let mastered = 0;
      snapshot.concat(events).forEach(event => {
        if (!event.word || !event.library) return;
        if (event.userId && (!user || Number(event.userId) !== user.id)) return;
        if(event.action==='mastered'){mastered++;return;}
        recordDailyActivity(Object.assign({ action: 'learn' }, event), data.streamId);
        // 造句练习:只统计,不改艾宾浩斯阶段(造句是输出练习,不是回忆测试)。
        if (event.action === 'sentence') { sentences++; return; }
        if (!settings.srsEnabled) return;
        if (event.action === 'quiz') {
          if (event.srsApplied) { quizApplied++; return; }
          // 派大星抽查作答:与记忆本「记住了/还没记住」同一条艾宾浩斯链。
          // 先幂等登记首轮(快照/重放语义),再按作答推进或重置阶段。
          const reg = window.Review.rememberWord(event.library, event.word);
          if (reg && reg.action === 'learn') quizApplied++;   // 新词:只登记,作答才是复习
          // reviewWord 只在到期时可作答;未到期的抽查结果记为首次确认(learn 语义)。
          const result = window.Review.reviewWord(event.library, event.word, !!event.correct);
          if (result.action === 'review' || result.action === 'mastered' || result.action === 'forgot') quizApplied++;
          // 记下「这个词条被派大星考过」——记忆本里要显示 🐾 标注。
          // (伴侣本地 SRS 也写库,但网页这条链是权威展示源,两边都打上不冲突。)
          try { window.Review.markPetQuiz(event.library, event.word, !!event.correct); } catch (e) {}
          return;
        }
        window.Review.rememberWord(event.library, event.word);
      });
      // Keep the SRS cursor while reminders are off, so re-enabling can still
      // consume pending first-pass records. Activity replay is independently
      // deduplicated, and does not produce repeated notifications here.
      if (!settings.srsEnabled) { renderPlanModule(); return; }
      writeDeviceCursor('petMemoryCursor', { streamId: String(data.streamId || ''), lastId: Number(data.lastId) || 0 });
      if (events.length || snapshot.length) {
        updateSrsUI(); if ($('#memory-modal') && !$('#memory-modal').hidden) renderMemoryNotebook(true);
        if (mastered) toast(`已标熟 ${mastered} 个单词，不再安排复习`);
        else if (sentences) toast(`派大星批改了 ${sentences} 个造句`);
        else if (quizApplied) toast(`派大星抽查已记录 ${quizApplied} 个作答`);
        else toast(data.reset ? `已从小词灵恢复 ${snapshot.length} 个首轮记录` : `小词灵已记录 ${events.length} 个首轮词并自动补位`);
      }
    } catch (e) { /* 独立网页或伴侣未运行时静默跳过 */ }
    finally { petMemorySyncing = false; }
  }

  /* 记录小词灵同步游标（epoch+library），仅保存在本机，供轮询比对「小词灵词是否变了」。 */
  function recordPetSyncCursor(data) {
    if (!data) return;
    writeDeviceCursor('petSyncCursor', { epoch: Number(data.wordEpoch) || 0, library: String(data.library || '') });
  }

  /* 轮询小词灵「当前页词 + 代际」。点词/翻页都会 bump epoch；发现 epoch 变化且词库
   * 匹配就把预览对齐成小词灵同批词（freeze 持久化 + 立即重绘），实现「小词灵为准」。 */
  let petCurrentSyncing = false;
  let petCurrentSupported = true;   // 旧版伴侣没有 /pet-current.json：404 一次后停轮询，避免刷 console
  async function syncPetCurrent() {
    if (petCurrentSyncing || !settings || !petSyncActive()) return;
    if (!companionReachable() || !petCurrentSupported) return;
    petCurrentSyncing = true;
    try {
      const r = await fetch('pet-current.json', { cache: 'no-store' });
      if (r.status === 404) { petCurrentSupported = false; return; }   // 旧伴侣：放弃同步轮询
      if (!r.ok) return;
      const data = await r.json();
      if (!data || data.ok === false || !Array.isArray(data.words)) return;
      if (String(data.library || '') !== String(settings.library || '')) return;  // 词库不匹配不套
      const cursor = readDeviceCursor('petSyncCursor', { epoch: -1, library: '' });
      const epoch = Number(data.wordEpoch) || 0;
      const firstSeen = cursor.library !== data.library;
      if (!firstSeen && epoch === (Number(cursor.epoch) || 0)) return;  // 无变化
      recordPetSyncCursor(data);
      petSyncedSel = petSelectionFromSync(data.words);
      if (!petSyncedSel) return;
      window.Engine.freeze(settings.library, petSyncedSel.dateStr, data.words);
      // 记忆本开着时不重绘预览:preview 在 modal 背后,liquid 玻璃叠加下预览每次重绘
      // 都会透过半透明遮罩闪一下(用户报告的「记忆本滚动闪屏」)。关闭后下一次轮询
      // (≤5s)会自然对齐。
      const memoryOpen = $('#memory-modal') && !$('#memory-modal').hidden;
      if (!memoryOpen) {
        await refresh(false);
        if (!firstSeen && (settings.bgImage || settings.inkOverride || settings.custom?.enabled || (settings.bgPattern && settings.bgPattern !== 'none'))) {
          pushCurrentCanvasWallpaper();
        }
      }
    } catch (e) { /* 伴侣未运行时静默跳过 */ }
    finally { petCurrentSyncing = false; }
  }

  let petContextTimer = null;
  let lastSyncedBgImage = undefined;
  function syncCompanionLearningContext() {
    if (Store.isGuest() || !companionUp) return;
    clearTimeout(petContextTimer);
    petContextTimer = setTimeout(async () => {
      if (!settings || Store.isGuest() || !companionUp) return;
      try {
        const bgChanged = settings.bgImage !== lastSyncedBgImage;
        const payload = {
          library: settings.library, wordsPerGroup: settings.wordsPerGroup,
          uiTheme: settings.uiTheme,
          wallpaperTheme: settings.theme,
          bgPattern: settings.bgPattern,
          size: settings.size,
          customW: settings.customW,
          customH: settings.customH,
          showPhonetic: settings.showPhonetic !== false,
          fontStyle: settings.fontStyle || 'yuan',
          fontScale: settings.fontScale || 1,
          fontWeight: settings.fontWeight || 700,
          inkOverride: settings.inkOverride || '',
          custom: settings.custom || { enabled: false, title: '', footer: '', pos: {} },
          bgImagePos: settings.bgImagePos || { x: 0, y: 0 },
          bgImageZoom: settings.bgImageZoom || 1.14,
          hasBgImage: Boolean(settings.bgImage),
          // 版面位置(锚点+分数偏移):小词灵翻页/点词重渲壁纸时保持网页里拖好的布局。
          anchorWords: settings.anchorWords,
          anchorReminders: settings.anchorReminders,
          offWords: settings.offWords,
          offReminders: settings.offReminders,
          petTransition: settings.petTransition || 'dissolve-pop',
          petWallpaperSync: settings.petWallpaperSync !== false,
          showReminders: settings.showReminders === true,
          reminders: window.Reminders.list(),
          webOrigin: window.location.origin,
          knownWords: Array.from(window.Store.getKnownWords(settings.library)),
          customWords: settings.library === 'custom' ? window.Store.getCustomWords() : undefined,
        };
        if (bgChanged) payload.bgImage = settings.bgImage || '';
        const response = await fetch('pet-sync.php', {
          method: 'POST', headers: companionCsrfHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify(payload),
        });
        if (response.ok) lastSyncedBgImage = settings.bgImage;
        await response.json();
      } catch (e) { /* 伴侣未运行时静默跳过 */ }
    }, 180);
  }

  function releaseCanvasMemory(canvas) {
    if (!canvas) return;
    try { canvas.width = 0; canvas.height = 0; } catch {}
  }

  let canvasPushSeq = 0;
  let canvasPushTimer = null;
  function pushCurrentCanvasWallpaper() {
    if (Store.isGuest() || !companionReachable()) return;
    lastUnifiedLiveSig = '';
    if (lastSel) scheduleUnifiedLiveDesktop(lastSel, true);
    clearTimeout(canvasPushTimer);
    canvasPushTimer = setTimeout(async () => {
      const seq = ++canvasPushSeq;
      const canvas = exportCanvas();
      if (!canvas) return;
      try {
        const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
        releaseCanvasMemory(canvas);
        if (!blob || seq !== canvasPushSeq) return;
        const fd = new FormData();
        fd.append('image', blob, 'wallpaper.png');
        await fetch('set-wallpaper.php', { method: 'POST', headers: companionCsrfHeaders(), body: fd });
      } catch {
        releaseCanvasMemory(canvas);
      }
    }, 120);
  }

  function downloadPNG() {
    const canvas = exportCanvas();
    if (!canvas) return;
    const { w, h } = getSize();
    const a = document.createElement('a');
    a.download = `wallpaper-${settings.layout}-${w}x${h}-${window.Words.dateKey(new Date())}.png`;
    a.href = window.Render.toPNG(canvas);
    releaseCanvasMemory(canvas);
    document.body.appendChild(a); a.click(); a.remove();
    toast('PNG 已下载，可以设为壁纸了');
  }

  /* ---------- desktop companion ---------- */
  /* 探测本站背后是否真有能改壁纸的伴侣。静态托管的 SPA 兜底对任何路径都回
     200+HTML,只看状态码会把「设壁纸」误判成功;按 content-type + 字段形状区分:
     - 直接开伴侣站(8771):  {mac, config, pet, hotkey}
     - 主站代理且伴侣在跑:    {companion:true, ...}
     - 主站代理但伴侣没跑:    {companion:false, available:true}
     - 公网/非属主:          {companion:false, mode:'public'}
     - 静态托管:             HTML → 'static'                                   */
  async function probeWallpaperCapability() {
    try {
      const r = await fetch('status.json', { cache: 'no-store' });
      const ct = String(r.headers.get('content-type') || '');
      if (!r.ok || ct.indexOf('application/json') === -1) return 'static';
      const s = await r.json();
      if (s && (s.companion || s.config || s.mac !== undefined)) return 'companion';
      return s && s.mode === 'public' ? 'public' : 'local-no-companion';
    } catch { return 'static'; }
  }

  async function setDesktopWallpaper() {
    const capability = await probeWallpaperCapability();
    if (capability !== 'companion') {
      if (capability === 'local-no-companion') {
        toast('桌面伴侣没在运行:点中央「小词灵」启动它,或用「下载 PNG」手动设置');
      } else {
        toast('网页改不了系统桌面:点「下载 PNG」保存后手动设置;Mac 装桌面伴侣可自动换');
      }
      return;
    }
    const canvas = exportCanvas();
    if (!canvas) return;
    // Immediately sync the live desktop layer too so the visible desktop reflects exact current drag/font/page!
    lastUnifiedLiveSig = '';
    if (lastSel) scheduleUnifiedLiveDesktop(lastSel, true);
    toast('正在把当前壁纸设到桌面…');
    const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
    releaseCanvasMemory(canvas);
    const fd = new FormData();
    fd.append('image', blob, 'wallpaper.png');
    let ok = false;
    try {
      const resp = await fetch('set-wallpaper.php', { method: 'POST', headers: companionCsrfHeaders(), body: fd });
      const body = await resp.json();
      ok = resp.ok && body && body.ok === true;
    } catch { ok = false; }
    toast(ok ? '已设为 Mac 桌面壁纸 ✓' : '设置失败');
  }

  /* ---------- companion download chooser (DMG, GitHub Releases) ---------- */
  async function detectMacArch() {
    // Chrome/Edge 能拿到真实架构;Safari 不支持,返回 null → 推荐通用加速版。
    try {
      if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
        const info = await navigator.userAgentData.getHighEntropyValues(['architecture']);
        if (info.architecture === 'arm') return 'arm64';
        if (info.architecture === 'x86') return 'x64';
      }
    } catch (e) { /* ignore */ }
    return null;
  }
  function openDlModal() {
    const modal = $('#dl-modal'); if (!modal) return;
    modal.hidden = false;
    detectMacArch().then(arch => {
      const opt = $('#dl-' + (arch || 'slim'));
      if (!opt) return;
      opt.classList.add('recommended');
      const badge = opt.querySelector('.dl-badge');
      if (badge) badge.hidden = false;
    });
  }
  function closeDlModal() { closeModal($('#dl-modal')); }
  function downloadCompanion() {
    openDlModal();
  }

  let petStatusSeq = 0, petMutation = false, confirmedPetMode = '';
  function updatePetInputs() {
    const active = companionUp && companionAction === 'control' && !!confirmedPetMode;
    const mode = $('#sel-pet-mode'), fx = $('#sel-pet-transition'), shortcuts = $('#btn-pet-shortcuts'), studio = $('#btn-pet-studio');
    if (mode) {
      mode.disabled = !active || petMutation;
      mode.value = active ? confirmedPetMode : '';
      if (!active) {
        const checking = $('#pet-dock').dataset.state === 'checking';
        mode.options[0].textContent = checking ? '读取中' : (companionAction === 'start' ? '待启动' : '未连接');
      }
    }
    if (fx) fx.closest('label').hidden = !active || confirmedPetMode !== 'card';
    if (shortcuts) shortcuts.hidden = !active || confirmedPetMode !== 'patrick';
    if (studio) studio.hidden = !active || confirmedPetMode !== 'patrick';
    const toggle = $('#btn-pet-toggle');
    if (toggle) toggle.disabled = !active || petMutation;
  }
  function setPetDockState(state, status, label, disabled) {
    const dock = $('#pet-dock');
    const dockBtn = $('#btn-pet-dock');
    const dockStatus = $('#pet-dock-status');
    // 小词灵是工作台能力，不因公网模式或账号归属冲突而从界面消失。
    if (dock) {
      dock.hidden = false;
      dock.dataset.state = state;
    }
    updatePetInputs();
    if (dockStatus) dockStatus.textContent = status;
    if (dockBtn) {
      dockBtn.textContent = label;
      dockBtn.disabled = Boolean(disabled);
      dockBtn.dataset.action = companionAction;
      dockBtn.setAttribute('aria-pressed', state === 'active' ? 'true' : 'false');
    }
  }

  function handleCompanionAction() {
    if (companionAction === 'control') return togglePet();
    if (companionAction === 'download') return downloadCompanion();
    if (companionAction === 'remote') return toast('桌面伴侣只能在这台 Mac 本机启用；在这台 Mac 上打开本站即可');
    return enableCompanion();
  }

  /* 一键启用：告诉本机 server 直接把桌面伴侣拉起来（零下载、零解压、零双击）。
   * 如果页面本身由 companion 提供（说明它已在跑），或 /companion/start 探测到它，
   * 按钮就只显示"运行中"。*/
  async function enableCompanion() {
    const btn = $('#btn-companion');
    const topBtn = $('#btn-companion-top');
    const dockBtn = $('#btn-pet-dock');
    [btn, topBtn, dockBtn].filter(Boolean).forEach(b => { b.disabled = true; });
    try {
      const resp = await fetch('companion/start', { method: 'POST', headers: companionCsrfHeaders() });
      const j = await resp.json();
      if (!j.ok) { toast('启动失败：' + (j.error || '未知错误')); return; }
      if (j.already) toast('桌面伴侣已在运行 ✓');
      else toast('桌面伴侣已启动 ✓ 桌面壁纸已换好，角落的小窗也开了');
      await syncCompanionButton();
    } catch (e) {
      toast('启动失败：' + e.message + '（请用 node server.js 打开本站）');
    } finally {
      [btn, topBtn, dockBtn].filter(Boolean).forEach(b => {
        if (!b.textContent.includes('运行中') && !b.textContent.includes('已开启')) b.disabled = false;
      });
    }
  }

  async function syncCompanionButton(quiet = false) {
    if (petMutation) return;
    const seq = ++petStatusSeq;
    const btn = $('#btn-companion');
    if (!quiet) setPetDockState('checking', '正在检查这台 Mac 上的小词灵…', '检查中…', true);
    try {
      const response = await fetch('status.json', { cache: 'no-store' });
      if (!response.ok) throw new Error('status unavailable');
      const j = await response.json();
      if (seq !== petStatusSeq) return;
      if (j && j.available === false) {
        petOn = false;
        companionUp = false;
        window.MediaChannels?.notifyCompanionState?.(false);
        petSyncedSel = null;
        const isPublic = j.mode === 'public';
        // 公网部署 → 引导下载独立版;本机局域网其它设备(手机等)→ 提示回 Mac 本机打开。
        // 同一台 Mac 上的多个账号都能直接用,不再有「切换账号」。
        companionAction = isPublic ? 'download' : 'remote';
        if (btn) {
          btn.textContent = isPublic ? '下载 Mac 桌面伴侣' : '桌面伴侣仅本机可用';
          btn.disabled = !isPublic;
        }
        setPetDockState(
          'unavailable',
          isPublic
            ? '网页端已保留小词灵入口；下载 Mac 独立版后即可常驻桌面'
            : '小词灵跟着这台 Mac 的桌面走；在这台 Mac 上打开本站即可启用',
          isPublic ? '下载 Mac 版 ↓' : '本机打开即可用',
          !isPublic
        );
        const hint = $('#pet-hint');
        if (hint) hint.textContent = isPublic
          ? '公网服务只同步账号数据；桌面伴侣需安装在自己的 Mac 上。'
          : '同一台 Mac 上的账号都能直接使用小词灵；学习记录仍按账号各自独立保存。';
        return;
      }
      // 伴侣页（8771）给 config；主 server（8770）探测到伴侣后给 companion:true
      const running = !!(j && (j.config || j.companion));
      const wasRunning = companionUp;
      companionUp = running;
      window.MediaChannels?.notifyCompanionState?.(running);
      companionAction = running ? 'control' : 'start';
      if (running) {
        if (btn) { btn.textContent = '桌面伴侣运行中'; btn.disabled = true; }
        const topBtn = $('#btn-companion-top');
        if (topBtn) { topBtn.textContent = '桌面宠物已开启'; topBtn.disabled = true; }
        syncPetControls(j);
        if (!quiet || !wasRunning) { syncCompanionLearningContext(); syncPetCurrent(); }
        if (!wasRunning && lastSel) {
          const triggerInitialLiveSync = () => {
            setTimeout(() => { if (companionUp && lastSel) scheduleUnifiedLiveDesktop(lastSel, false); }, 1600);
          };
          if (document.readyState === 'complete') triggerInitialLiveSync();
          else window.addEventListener('load', triggerInitialLiveSync, { once: true });
        }
      } else {
        petOn = false;
        petSyncedSel = null;
        if (btn) { btn.textContent = '一键启用桌面伴侣'; btn.disabled = false; }
        setPetDockState('ready', '已整合到工作台，点一下把今日单词带到 Mac 桌面', '启动小词灵 ↗', false);
      }
    } catch (_) {
      if (seq !== petStatusSeq) return;
      // 静态托管(无后端)时 status.json 拿到的是 SPA 兜底的 HTML,json() 抛错进这里。
      // 此时桌面上没有可控制的对象,正确动作是引导下载独立 App,而不是"启动"。
      // 本机 8770 的 status.json 始终返回 JSON,不会走到这个分支。
      companionUp = false;
      window.MediaChannels?.notifyCompanionState?.(false);
      petSyncedSel = null;
      companionAction = 'download';
      if (btn) { btn.textContent = '下载 Mac 桌面伴侣'; btn.disabled = false; }
      setPetDockState('unavailable', '这里是网页演示版;下载 Mac 桌面伴侣后,壁纸自动换、小词灵常驻桌面', '下载 Mac 版 ↓', false);
    }
  }

  let petOn = false;
  function syncPetControls(j) {
    const box = $('#pet-controls');
    if (box) box.style.display = 'block';
    petOn = !!j.pet;
    confirmedPetMode = ['card', 'patrick'].includes(j.petMode) ? j.petMode : '';
    companionAction = 'control';
    const name = confirmedPetMode === 'patrick' ? '派大星' : confirmedPetMode === 'card' ? '词卡' : '小词灵';
    const label = (petOn ? '隐藏' : '显示') + name;
    const btn = $('#btn-pet-toggle');
    if (btn) btn.textContent = label;
    setPetDockState(petOn ? 'active' : 'ready', petOn ? name + '已显示在桌面' : name + '已隐藏', label, petMutation);
    const hint = $('#pet-hint');
    if (hint) hint.textContent = confirmedPetMode === 'patrick' ? '点击派大星朗读，右键可打开学习菜单' : '点击词卡完成首轮学习，拖动右下角调整大小';
  }

  async function mutatePetWindow(path) {
    if (petMutation || !companionUp) return;
    petMutation = true;
    ++petStatusSeq;
    updatePetInputs();
    const button = $('#btn-pet-dock');
    if (button) button.disabled = true;
    try {
      const response = await fetch(path, { method: 'POST', headers: companionCsrfHeaders() });
      const state = await response.json();
      if (!response.ok || !state.ok) throw new Error(state.error || '桌面伴侣没有响应');
      syncPetControls(state);
    } catch (error) {
      toast('桌面小词灵操作失败：' + error.message);
    } finally {
      petMutation = false;
      updatePetInputs();
      if (button) button.disabled = false;
      await syncCompanionButton(true);
    }
  }

  function togglePet() { return mutatePetWindow('pet.php?action=' + (petOn ? 'close' : 'open')); }

  /* ---------- live (interactive) mode ---------- */
  let liveActive = false;
  function enterLive() {
    liveActive = true;
    cyclePage = 'words';
    document.body.classList.add('live');
    $('#live-overlay').hidden = false;
    paintLive('words');
    scheduleLiveRefresh();
    startClock();
    setupAntiTouch();
    setupCycle();
    if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  }
  function exitLive() {
    liveActive = false;
    document.body.classList.remove('live');
    const overlay = $('#live-overlay');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const hideNow = () => { overlay.hidden = true; overlay.classList.remove('live-exiting'); };
    if (!reduced && !overlay.hidden) {
      overlay.classList.add('live-exiting');
      setTimeout(hideNow, 290);
    } else hideNow();
    clearTimeout(liveTimer); clearInterval(clockTimer); clearInterval(cycleTimer);
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  }

  function paintLive(page) {
    const live = $('#live-canvas');
    if (!lastPaint) { if (!liveActive) return; }
    const { w, h } = getSize();
    const theme = THEMES[settings.theme] || THEMES.cream;
    window.Engine.current(settings).then(sel => {
      const renderSettings = Object.assign({}, settings, { bgImage: bgImageEl, hl: dragHl });
      const c = window.Render.render({
        width: w, height: h, layout: settings.layout, page, theme,
        words: sel.words, reminders: window.Reminders.list(), settings: renderSettings, dateStr: sel.dateStr,
        minutesUntil: t => window.Reminders.minutesUntil(t),
      });
      live.width = c.width; live.height = c.height;
      live.getContext('2d').drawImage(c, 0, 0);
      const vw = window.innerWidth, vh = window.innerHeight;
      const scale = Math.max(vw / live.width, vh / live.height);
      live.style.width = Math.round(live.width * scale) + 'px';
      live.style.height = Math.round(live.height * scale) + 'px';
      // fade transition
      live.classList.remove('fade'); void live.offsetWidth; live.classList.add('fade');
    });
  }

  function setupCycle() {
    clearInterval(cycleTimer);
    if (!settings.cycleEnabled) return;
    cycleTimer = setInterval(() => {
      cyclePage = cyclePage === 'words' ? 'reminders' : 'words';
      paintLive(cyclePage);
    }, Math.max(5, settings.cycleSeconds) * 1000);
  }

  function scheduleLiveRefresh() {
    clearTimeout(liveTimer);
    if (settings.rotateEnabled) liveTimer = setTimeout(() => { refresh(false); scheduleLiveRefresh(); }, Math.max(1, settings.rotateMinutes) * 60000);
    const now = new Date(); const next = new Date(now);
    next.setHours(24, 0, 5, 0);
    setTimeout(() => { if (liveActive) { refresh(false); scheduleLiveRefresh(); } }, next.getTime() - now.getTime());
  }

  function startClock() {
    clearInterval(clockTimer);
    let lastDay = todayStr();
    clockTimer = setInterval(() => {
      if (!liveActive || cyclePage !== 'words') return;
      const curDay = todayStr();
      const hasTimedReminder = settings.showReminders && window.Reminders && typeof window.Reminders.list === 'function'
        && window.Reminders.list().some(r => r && !r.done && Boolean(r.time));
      if (curDay !== lastDay || hasTimedReminder) {
        lastDay = curDay;
        paintLive('words');
      }
    }, 30000);
  }

  function setupAntiTouch() {
    const overlay = $('#live-overlay');
    const peek = $('#live-peek');
    let pressTimer = null;
    function showPeek() {
      const list = window.Reminders.list().filter(r => !r.done);
      peek.innerHTML = '<div class="peek-title">今日提醒</div>' +
        (list.length ? list.map(r => `<div class="peek-item">· ${escapeHtml(r.text)}${r.time ? ' · ' + r.time : ''}</div>`).join('') : '<div class="peek-item muted">无</div>');
      peek.hidden = false;
      clearTimeout(peek._t);
      peek._t = setTimeout(() => { peek.hidden = true; }, 3500);
    }
    overlay.onpointerdown = e => {
      if (e.target.id === 'btn-exit-live') return;
      if (!settings.antiTouch) { showPeek(); return; }
      showUnlockProgress(true);
      pressTimer = setTimeout(() => { showUnlockProgress(false); showPeek(); }, settings.antiTouchMs);
    };
    overlay.onpointerup = overlay.onpointercancel = overlay.onpointerleave = () => { clearTimeout(pressTimer); showUnlockProgress(false); };
    $('#btn-exit-live').onclick = exitLive;
  }

  function showUnlockProgress(on) {
    const ring = $('#unlock-ring');
    ring.hidden = !on;
    if (on) { ring.classList.remove('anim'); void ring.offsetWidth; ring.style.setProperty('--ms', settings.antiTouchMs + 'ms'); ring.classList.add('anim'); }
  }

  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._t);
    t._t = setTimeout(() => t.classList.remove('show'), 2400);
  }

  /* ---------- 应用内自更新(独立版专属;网页/开发模式静默隐藏) ---------- */
  let updatePolling = null;
  async function bindUpdateUI() {
    const row = $('#update-row');
    const btn = $('#btn-update');
    const status = $('#update-status');
    const badge = $('#btn-update-badge');
    if (!row || !btn || !status) return;
    let check;
    try { check = await (await fetch('/api/update/check', { cache: 'no-store' })).json(); }
    catch { return; }   // 静态托管/无服务端:静默隐藏
    // 只有独立版(local mode + VERSION)支持;网页部署与开发目录不显示按钮。
    if (!check || check.supported !== true) return;
    row.hidden = false;
    const csrf = () => { try { return window.Store.csrfToken() || ''; } catch { return ''; } };
    const render = (label, disabled) => { btn.textContent = label; btn.disabled = !!disabled; };
    const showBadge = () => {
      if (!badge) return;
      badge.hidden = false;
      badge.onclick = () => {
        const open = $('#btn-open-support');
        if (open) open.click();
        setTimeout(() => { row.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 350);
      };
    };
    const refreshLine = () => {
      if (check.available && check.latest) {
        status.textContent = '检测到新版本 v' + check.latest + ' · 数据不受影响';
        render('一键更新到 v' + check.latest, false);
        if (badge) { badge.textContent = '● 新版本 v' + check.latest; showBadge(); }
      } else {
        status.textContent = check.checked === false ? '暂未检查到版本信息，请重试' : '当前已是最新 v' + check.current;
        render('检查新版本', false);
        if (badge) badge.hidden = true;
      }
    };
    refreshLine();
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      // 已经有更新进行中:轮询拿状态
      let st;
      try {
        st = await (await fetch('/api/update/status', { cache: 'no-store' })).json();
      } catch { toast('更新状态获取失败'); return; }
      if (st.applying) { toast('更新进行中:下载校验安装包…'); startPolling(st.target); return; }
      // 无可用版本:强制 server 重新探测(?refresh=1 —— 启动时缓存的可能是旧值)
      if (!check.available) {
        render('检查中…', true);
        try { check = await (await fetch('/api/update/check?refresh=1', { cache: 'no-store' })).json(); } catch {}
        refreshLine();
        if (!check.available) { toast(check.checked === false ? '暂时无法检查更新，请稍后重试' : '已是最新版本'); setTimeout(refreshLine, 100); return; }
      }
      // 触发安装
      try {
        const rsp = await fetch('/api/update/apply', { method: 'POST', headers: { 'X-CSRF-Token': csrf() } });
        const data = await rsp.json().catch(() => ({}));
        if (!rsp.ok) { toast(data.error || '更新启动失败'); return; }
        render('正在更新…', true);
        startPolling(data.target);
      } catch (e) { toast('更新请求失败:网络异常'); }
    });
    function startPolling(target) {
      clearInterval(updatePolling);
      render('正在更新…', true);
      let ticks = 0, reconnects = 0, polling = false;
      const complete = current => {
        if (current !== target) return false;
        clearInterval(updatePolling); updatePolling = null;
        status.textContent = '已更新到 v' + target + ' ✓';
        render('已是最新', true);
        toast('WordPaper 已更新到 v' + target + ',刷新页面');
        setTimeout(() => window.location.reload(), 1200);
        return true;
      };
      updatePolling = setInterval(async () => {
        if (polling) return;
        polling = true;
        ticks++;
        try {
          const response = await fetch('/api/update/status', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
          if (!response.ok) throw new Error('更新状态暂不可用');
          const st = await response.json();
          reconnects = 0;
          if (complete(st.current)) return;
          if (st.applying) {
            const stage = st.progress && st.progress.stage || '';
            const label = stage === 'verify' ? '校验完整性…' : stage === 'mount' ? '正在准备安装…'
              : stage === 'install' ? '正在安装…' : stage === 'restart' ? '正在重新打开 WordPaper…'
              : Math.round(((st.progress && st.progress.fraction) || 0) * 100) + '%';
            status.textContent = '更新到 v' + (st.target || target) + ': ' + label;
          } else if (st.error) {
            clearInterval(updatePolling); updatePolling = null;
            check.available = false;
            status.textContent = '更新未完成，重试时会重新检查版本';
            render('重新检查并重试', false);
            toast('更新失败: ' + st.error);
          } else if (ticks > 360) {   // 6 分钟墙钟:下载停滞/总超时应已被 server 端杀掉;这里是 UI 兜底
            clearInterval(updatePolling); updatePolling = null;
            status.textContent = '更新卡住了,请重启应用后重试,或到 GitHub Releases 手动下载';
            render('重试', false);
          }
        } catch {
          // server 正在重启:请求失败属预期。持续重连(最多 5 分钟),服务回来
          // 且版本号已变成目标版本时自动刷新页面 —— 用户不用手动 F5。
          if (ticks > 360 || ++reconnects > 300) {
            clearInterval(updatePolling); updatePolling = null;
            status.textContent = '更新后服务没有回来,请重新打开 WordPaper';
            render('重试', false);
            return;
          }
          status.textContent = '更新完成,正在重启…';
          try {
            const re = await (await fetch('/api/update/check', { cache: 'no-store', signal: AbortSignal.timeout(8000) })).json();
            if (re) complete(re.current);
          } catch { /* 还没起来,下一秒再试 */ }
        } finally { polling = false; }
      }, 1000);
    }
  }

  function bindPersistenceUI() {
    const status = $('#sync-status');
    const accountName = $('#account-name');
    const legacyButton = $('#btn-import-legacy');
    const conflictButton = $('#btn-sync-conflicts');
    const retry = $('#btn-sync-retry');
    if (retry) retry.onclick = () => {
      if (Store.isGuest() && status.dataset.state === 'error') Store.flush();
      else location.reload();
    };
    let saveStatus = { state: 'saving' };
    const setStatus = detail => {
      if (!status) return;
      if (detail) saveStatus = detail;
      const upstream = window.Store?.upstreamStatus?.();
      const hasConflicts = window.Store?.hasConflicts?.();
      if (conflictButton) conflictButton.hidden = !hasConflicts;
      let state = saveStatus.state;
      if (state === 'conflict' && !hasConflicts) state = 'saved';
      if (state === 'saving' || state === 'saved') {
        if (!window.Store.isGuest() && window.Store?.serviceAvailable?.() === false) state = 'unavailable';
        else if (upstream === 'reauth') state = 'reauth';
        else if (window.Store?.hasMirrorPending?.()) state = 'queued';
        else if (upstream === 'offline') state = 'offline';
        else if (hasConflicts) state = 'conflict';
      }
      status.dataset.state = state;
      status.textContent = state === 'saving' ? '保存中…'
        : state === 'error' ? '未保存'
        : state === 'conflict' ? '有冲突'
        : state === 'reauth' ? '主账号需验证'
        : state === 'offline' ? '主账号离线'
        : state === 'queued' ? '已存本机 · 待同步'
        : state === 'unavailable' ? (Store.isGuest() ? '游客数据暂不可用' : '账号数据暂不可用')
        : state === 'local' ? '本机保存'
        : '已同步';
      if (state === 'reauth') status.title = '当前改动保存在本机。请在账号绑定中重新验证主账号。';
      else if (state === 'offline') status.title = '当前改动保存在本机，连接主账号后会自动同步。';
      else if (state === 'local') status.title = '数据保存在当前浏览器或 App 中。';
      else status.title = saveStatus.message || '';
      if (retry) retry.hidden = state !== 'unavailable' && !(Store.isGuest() && state === 'error');
    };
    if (conflictButton) conflictButton.onclick = async () => {
      const dialog = $('#sync-conflicts-dialog');
      const list = $('#sync-conflict-list');
      const message = $('#sync-conflict-message');
      dialog.showModal();
      message.textContent = '正在读取…';
      list.replaceChildren();
      const labels = {
        settings: '壁纸设置', uiTheme: '界面主题', customWords: '我的词库', reminders: '提醒',
        review: '复习排期', learningActivity: '学习记录', dailyPlan: '学习目标', knownWords: '熟词',
        engine: '今日词组', moduleLayout: '模块布局', hiddenModules: '隐藏模块',
        petMemoryCursor: '小词灵事件游标', petSyncCursor: '小词灵同步游标',
        seeded: '初始化状态', dragHint: '拖拽提示',
      };
      try {
        const copies = await Store.conflictCopies();
        message.textContent = copies.length ? '' : '当前账号没有冲突副本。';
        const remaining = new Set(copies);
        let bulkBar = null;
        if (copies.length > 1) {
          bulkBar = document.createElement('div');
          bulkBar.className = 'sync-conflict-bulk';
          bulkBar.style.cssText = 'display:flex;justify-content:flex-end;margin-bottom:8px;';
          const dismissAll = document.createElement('button');
          dismissAll.type = 'button';
          dismissAll.className = 'btn ghost small';
          dismissAll.textContent = '全部保留当前版本（清空）';
          dismissAll.onclick = async () => {
            const count = list.querySelectorAll('section').length;
            if (!confirm(`保留当前账号的数据并清空全部 ${count} 份冲突副本吗？`)) return;
            dismissAll.disabled = true;
            try {
              if (typeof Store.dismissAllConflicts === 'function') {
                await Store.dismissAllConflicts();
              } else {
                for (const item of Array.from(remaining)) await Store.dismissConflict(item);
              }
              remaining.clear();
              list.replaceChildren();
              dialog.close();
            } catch (error) {
              message.textContent = error.message;
              dismissAll.disabled = false;
            }
          };
          bulkBar.append(dismissAll);
          list.append(bulkBar);
        }
        for (const copy of copies) {
          const row = document.createElement('section');
          const title = document.createElement('h3');
          title.textContent = (labels[copy.namespace] || copy.namespace) + ' · ' + new Date(copy.savedAt || copy.at).toLocaleString();
          row.append(title);
          const download = document.createElement('button');
          download.className = 'btn soft small'; download.textContent = '下载 JSON';
          download.onclick = () => {
            const url = URL.createObjectURL(new Blob([JSON.stringify(copy, null, 2)], { type: 'application/json' }));
            const link = document.createElement('a'); link.href = url; link.download = 'wordpaper-' + copy.namespace + '-conflict.json';
            link.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
          };
          const restore = document.createElement('button');
          restore.className = 'btn soft small'; restore.textContent = '恢复这个版本';
          restore.onclick = async () => {
            if (!confirm('要用这份副本替换当前账号的「' + (labels[copy.namespace] || copy.namespace) + '」吗？')) return;
            restore.disabled = true;
            try {
              if (!await Store.refreshKey(copy.namespace)) throw new Error('无法确认当前版本，请稍后重试');
              Store.write(copy.namespace, copy.value);
              if (!await Store.flush()) throw new Error('恢复时出现新的改动，请再次核对副本');
              await Store.dismissConflict(copy);
              location.reload();
            } catch (error) { message.textContent = error.message; restore.disabled = false; }
          };
          const dismiss = document.createElement('button');
          dismiss.className = 'btn ghost small'; dismiss.textContent = '保留当前版本';
          dismiss.onclick = async () => {
            if (!confirm('保留当前账号的数据并移除这份冲突副本吗？')) return;
            try {
              await Store.dismissConflict(copy);
              remaining.delete(copy);
              row.remove();
              const left = list.querySelectorAll('section').length;
              if (left <= 1 && bulkBar) { bulkBar.remove(); bulkBar = null; }
              if (!left) dialog.close();
            } catch (error) { message.textContent = error.message; }
          };
          row.append(download, restore, dismiss); list.append(row);
        }
      } catch (error) { message.textContent = error.message; }
    };
    window.addEventListener('wordpaper:upstream-status', () => setStatus());
    window.addEventListener('wordpaper:sync-status', event => {
      setStatus(event.detail);
      if (event.detail && event.detail.message) toast(event.detail.message);
    });
    window.addEventListener('wordpaper:storage-warning', event => {
      if (event.detail && event.detail.message) toast(event.detail.message);
    });
    window.addEventListener('wordpaper:legacy-available', () => {
      if (legacyButton) legacyButton.hidden = false;
    });
    if (legacyButton) legacyButton.addEventListener('click', async () => {
      if (!window.confirm('把这个浏览器里检测到的旧版 WordPaper 数据导入当前账号吗？当前账号中的同类数据会被替换。')) return;
      legacyButton.disabled = true;
      const imported = await window.Store.importLegacy();
      if (imported) location.reload();
      else { legacyButton.disabled = false; toast('旧数据尚未导入，请检查同步状态后重试'); }
    });
    const logout = $('#btn-logout');
    if (logout) logout.addEventListener('click', () => window.Store.logout());
    const guestSwitch = $('#btn-switch-guest');
    guestSwitch.addEventListener('click', async () => {
      guestSwitch.disabled = true;
      try {
        clearTimeout(commitTimer);
        clearTimeout(petContextTimer);
        if (!await Store.flush()) throw new Error('账号还有未保存的更改，请保存后再切换。');
        await GuestWorkspace.enter();
        location.replace(GuestWorkspace.url());
      } catch (error) { toast(error.message); guestSwitch.disabled = false; }
    });
    return () => {
      const user = window.Store.currentUser();
      guestSwitch.hidden = !user;
      if (Store.isGuest()) {
        document.documentElement.dataset.workspace = 'guest';
        accountName.textContent = '游客';
        logout.textContent = '返回登录';
        $('#import-types-hint').textContent = '导入文件或粘贴单词，词条会保存在本机的「我的词库」。';
        $('#file-import').accept = '.csv,.txt,.tsv,.xlsx,.xls';
        $('#first-review-hint').textContent = '点选预览中的单词，再点「加入记忆本」开始复习。';
      } else {
        delete document.documentElement.dataset.workspace;
        if (accountName && user) accountName.textContent = user.username;
      }
      const isLocal = window.Store.isLocalMode && Store.isLocalMode();
      setStatus(isLocal ? { state: 'local' } : { state: 'saved' });
    };
  }

  function bindAccountUI() {
    const trigger = $('#btn-account');
    const dialog = $('#account-dialog');
    if (!trigger || !dialog || Store.isLocalMode()) return;
    trigger.hidden = false;
    const status = $('#account-status');
    const cancelGoogle = $('#account-google-cancel');
    $('#account-connect-cloud').addEventListener('click', async event => {
      event.preventDefault();
      if (!await Store.flush()) { say('还有正在保存的改动，请稍后再试。', true); return; }
      location.assign($('#account-connect-cloud').href);
    });
    const say = (message, error = false) => { status.textContent = message; status.dataset.error = String(error); };
    const callbackErrors = {
      identity_in_use: '这个第三方账号已绑定其他 WordPaper 账号。请先在原账号中解除绑定，再回来重试。',
      binding_changed: '绑定状态已变化，或验证时选择了不同账号，请重新尝试。',
      reauth_required: '请先验证当前账号，再管理绑定。',
      oauth_expired: '授权已过期或登录状态已改变，请重新尝试。',
      oauth_cancelled: '已取消授权，原有绑定保持不变。',
      oauth_failed: '授权未完成，原有绑定保持不变，请稍后重试。',
    };
    let busy = false;
    const providerNames = new Map([['google', 'Google'], ['github', 'GitHub']]);
    let googleAttempt = null;
    async function request(url, body) {
      const response = await fetch(url, body === undefined ? { cache: 'no-store' } : {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': Store.csrfToken() },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '操作失败，请重试');
      return data;
    }
    function button(text, parent, action, disabled = false) {
      const el = document.createElement('button');
      el.type = 'button'; el.className = 'btn'; el.textContent = text; el.disabled = disabled;
      el.addEventListener('click', action); parent.appendChild(el);
      return el;
    }
    const miniPanel = $('#mini-account'), miniCode = $('#mini-code');
    const miniRequest = async method => {
      const response = await fetch('/api/account/mini', {method,cache:'no-store',
        headers:{'X-CSRF-Token':Store.csrfToken(),'Content-Type':'application/json'}, ...(method==='POST'?{body:'{}'}:{})});
      const value = await response.json();
      if(!response.ok) throw new Error(value.error || '小程序账号服务不可用');
      return value;
    };
    let codeExpiry;
    function clearMiniCode() {clearTimeout(codeExpiry);miniCode.textContent='';}
    dialog.addEventListener('close',clearMiniCode);
    async function loadMini(mirrored) {
      miniPanel.hidden=true;
      try {
        const {linked} = await miniRequest('GET');
        if(!dialog.open) return;
        miniPanel.hidden=false;
        $('#mini-description').textContent=linked?'已绑定，微信与此账号共享学习记录。':'在小程序「我的」输入配对码，会显示账号供你核对。';
        $('#mini-unlink').hidden=!linked;
        $('#mini-speech').hidden=!mirrored || !Store.canConfigureSpeech();
      } catch {miniPanel.hidden=true;}
    }
    $('#mini-issue').addEventListener('click',async event=>{
      const b=event.currentTarget;b.disabled=true;
      try {
        const result=await miniRequest('POST');
        if(dialog.open){clearMiniCode();miniCode.textContent=result.code+' · 5 分钟内有效';codeExpiry=setTimeout(clearMiniCode,Math.max(0,result.expiresAt-Date.now()));}
      }catch(err){miniCode.textContent=err.message;}finally{b.disabled=false;}
    });
    $('#mini-unlink').addEventListener('click',async()=>{
      if(!confirm('解除此账号与微信小程序的绑定，并取消微信提醒？'))return;
      try{await miniRequest('DELETE');clearMiniCode();await load();}catch(err){miniCode.textContent=err.message;}
    });
    $('#mini-speech').addEventListener('click',async()=>{
      if(!confirm('将此账号在这台 Mac 上保存的 AI 语音接口、音色和密钥发送给已配对的云账号服务，并替换云端语音配置？'))return;
      try{await request('/api/account/mini/speech',{});miniCode.textContent='账号语音已同步。';}catch(err){miniCode.textContent=err.message;}
    });
    async function load() {
      const providers = $('#account-providers');
      const scope = $('#account-scope');
      providers.replaceChildren();
      $('#account-verify').hidden = true;
      const data = await request('/api/account');
      void loadMini(data.managedExternally);
      providers.dataset.managedExternally = String(data.managedExternally === true);
      $('#account-connect-cloud').hidden = !data.managedExternally;
      $('#account-retention').hidden = Boolean(data.managedExternally);
      if (data.managedExternally) {
        $('#account-identity').textContent = '当前使用同步账号';
        scope.textContent = '词库、提醒和学习进度由账号服务器同步。登录方式在账号中心管理。';
        if (window.WordPaperDesktop) {
          const manual = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent = '手动打开地址';
          const address = document.createElement('input');
          address.type = 'url'; address.readOnly = true; address.value = data.accountUrl;
          address.setAttribute('aria-label', '账号中心地址');
          address.addEventListener('focus', () => address.select());
          manual.className = 'account-center-address';
          manual.append(summary, address);
          const launch = button('打开账号中心', providers, async () => {
            launch.disabled = true;
            say('正在打开系统浏览器…');
            try {
              await request('/api/account/open-center', {});
              say('已请求系统浏览器打开账号中心。');
            } catch (error) {
              manual.open = true;
              say(error.message, true);
            } finally { launch.disabled = false; }
          });
          providers.appendChild(manual);
        } else {
          const link = document.createElement('a');
          link.className = 'btn'; link.textContent = '打开账号中心';
          link.href = data.accountUrl; link.target = '_blank'; link.rel = 'noopener noreferrer';
          providers.appendChild(link);
        }
        return;
      }
      const health = await request('/healthz');
      $('#account-connect-cloud').hidden = health.mode !== 'local';
      $('#account-identity').textContent = `当前账号：${data.user.username}${data.hasPassword ? ' · 保留原密码登录' : ''}`;
      scope.textContent = health.mode === 'local'
        ? '在这台 Mac 管理本机账号的登录方式。更换绑定会保留词库、提醒和学习记录。'
        : '管理当前账号的登录方式。更换绑定会保留词库、提醒和学习记录。';
      $('#account-verify').hidden = !data.reauthRequired;
      $('#account-password-form').hidden = !data.hasPassword;
      const verify = $('#account-verify-providers');
      verify.replaceChildren();
      data.providers.forEach(provider => {
        const name = providerNames.get(provider.provider);
        if (!name) return;
        if (provider.provider === 'github' && !provider.enabled && !provider.bound) return;
        if (provider.bound && provider.enabled) {
          button(`用已绑定的 ${name} 验证`, verify, () => act(provider, 'reauth'));
        }
        const row = document.createElement('section'); row.className = 'account-provider';
        row.dataset.provider = provider.provider;
        row.dataset.available = String(provider.enabled);
        const mark = document.createElement('span'); mark.className = 'account-provider-mark';
        mark.setAttribute('aria-hidden', 'true');
        if (provider.provider === 'github') {
          mark.innerHTML = '<svg class="ic" width="20" height="20"><use href="#i-github"/></svg>';
        } else mark.textContent = 'G';
        const copy = document.createElement('div'); copy.className = 'account-provider-copy';
        const heading = document.createElement('div'); heading.className = 'account-provider-heading';
        const title = document.createElement('strong'); title.textContent = name;
        const state = document.createElement('span'); state.className = 'account-provider-state';
        state.dataset.bound = String(provider.bound);
        state.textContent = provider.bound ? '已绑定' : provider.enabled ? '尚未绑定' : '暂未开放';
        heading.append(title, state);
        copy.appendChild(heading);
        const detail = provider.bound ? provider.label
          : provider.localDesktop ? '用于登录这台 Mac 上的账号'
          : provider.enabled ? '' : '完成平台配置后可绑定';
        if (detail) {
          const note = document.createElement('p'); note.textContent = detail;
          copy.appendChild(note);
        }
        const actions = document.createElement('div'); actions.className = 'account-actions';
        const bind = button(provider.bound ? '更换绑定' : `绑定 ${name}`, actions, () => act(provider, provider.bound ? 'replace' : 'link'), !provider.enabled || data.reauthRequired);
        if (!provider.bound) bind.classList.add('account-bind-action');
        if (provider.bound) {
          const unlink = button('解除绑定', actions, () => act(provider, 'unlink'), !provider.canUnlink || data.reauthRequired);
          if (!provider.canUnlink) unlink.title = '这是当前唯一可用的登录方式，请先绑定另一种方式';
        }
        row.append(mark, copy, actions); providers.appendChild(row);
      });
    }
    async function run(action, waitsForBrowser = false) {
      if (busy) return;
      busy = true;
      if (!waitsForBrowser) dialog.setAttribute('aria-busy', 'true');
      dialog.querySelectorAll('button, input').forEach(el => { if (el.id !== 'btn-close-account') el.disabled = true; });
      try { await action(); }
      catch (error) { say(error.message, true); }
      finally {
        busy = false; dialog.removeAttribute('aria-busy');
        $('#account-password').disabled = false;
        $('#account-password-form button').disabled = false;
        try { await load(); } catch (error) { say(error.message, true); }
      }
    }
    async function authorizeLocalGoogle(action) {
      if (!dialog.open) return;
      googleAttempt = new AbortController();
      cancelGoogle.disabled = false;
      cancelGoogle.hidden = false;
      say('正在打开系统浏览器…');
      try {
        const completed = await window.LocalGoogle.authorize(action, Store.csrfToken(), googleAttempt.signal, () => {
          say('请在系统浏览器完成 Google 授权。完成后即可回到 WordPaper。');
        });
        if (!completed) say('已取消 Google 授权。');
        else if (action === 'reauth') say('身份已验证，可以管理绑定。');
        else say('绑定成功，今后可以用 Google 登录这台 Mac 的当前账号。');
      } finally {
        googleAttempt = null;
        cancelGoogle.hidden = true;
      }
    }
    function act(provider, action) {
      if (busy) return;
      const name = providerNames.get(provider.provider);
      if (action === 'unlink' && !window.confirm(`解除 ${name}（${provider.label}）绑定？之后请使用其他已绑定方式或原密码登录。`)) return;
      if (action === 'replace' && !window.confirm(`更换 ${name} 绑定？新账号授权成功后才会替换「${provider.label}」，所有数据保留。`)) return;
      const localGoogle = provider.provider === 'google' && provider.localDesktop && action !== 'unlink';
      run(async () => {
        if (!await Store.flush()) throw new Error('当前改动尚未同步，请稍后再试');
        if (localGoogle) { await authorizeLocalGoogle(action); return; }
        say(action === 'unlink' ? '正在解除绑定…' : '正在准备授权…');
        const data = await request(`/api/account/${provider.provider}/${action}`, {});
        if (data.authorizationUrl) location.assign(data.authorizationUrl);
        else say('已解除绑定，账号数据已保留。');
      }, localGoogle);
    }
    cancelGoogle.addEventListener('click', () => {
      cancelGoogle.disabled = true;
      say('正在取消授权…');
      googleAttempt?.abort();
    });
    $('#account-password-form').addEventListener('submit', event => {
      event.preventDefault();
      const input = $('#account-password');
      const password = input.value; input.value = '';
      run(async () => { await request('/api/account/reauth', { password }); say('身份已验证，可以管理绑定。'); });
    });
    async function open() {
      if (!dialog.open) dialog.showModal();
      try { await load(); } catch (error) { say(error.message, true); }
    }
    trigger.addEventListener('click', () => { say(''); open(); });
    $('#btn-close-account').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      googleAttempt?.abort();
      $('#account-password').value = '';
      const focusTarget = trigger.getClientRects().length ? trigger : $('#workspace-tools-toggle');
      focusTarget.focus({ preventScroll: true });
    });
    const params = new URLSearchParams(location.search);
    if (location.hash === '#account' || params.has('accountError') || params.has('accountSuccess')) {
      if (params.has('accountError')) say(callbackErrors[params.get('accountError')] || '授权失败，请重新尝试。', true);
      else if (params.has('accountSuccess')) say(params.get('accountSuccess') === 'verified' ? '身份已验证，可以管理绑定。' : '绑定成功，今后可以用此方式登录当前账号。');
      params.delete('accountError'); params.delete('accountSuccess');
      history.replaceState(null, '', location.pathname + (params.size ? '?' + params.toString() : ''));
      open();
    }
  }

  function seedOnce() {
    if (window.Store.getSeeded()) return;
    if (window.Store.read('reminders', null) === null) {
      window.Reminders.save([
        { id: 'r1', text: '背单词 30 分钟', time: '08:00', done: false },
        { id: 'r2', text: '喝水 8 杯', time: '', done: false },
        { id: 'r3', text: '23:00 前睡觉', time: '23:00', done: false },
      ]);
    }
    window.Store.setSeeded();
  }

  function fillSizeSelect() {
    const sel = $('#sel-size');
    Object.entries(SIZES).forEach(([key, s]) => {
      const o = document.createElement('option');
      o.value = key; o.textContent = s.label;
      sel.appendChild(o);
    });
  }

  /* Liquid 主题的滑块进度条：按当前值更新 --pct，WebKit 轨道据此填充蓝色进度。 */
  function syncRangeFill(input) {
    const min = parseFloat(input.min) || 0, max = parseFloat(input.max) || 100, val = parseFloat(input.value);
    input.style.setProperty('--pct', (((val - min) / (max - min)) * 100) + '%');
  }
  document.addEventListener('input', e => {
    if (e.target instanceof HTMLInputElement && e.target.type === 'range') syncRangeFill(e.target);
  }, { passive: true });


  /* ── 管理员面板(仅 role='admin')────────────────────────────────
   * 内测功能开关 + 账号密码管理。所有请求带 CSRF,失败静默降级
   * (非管理员/旧服务端时卡片保持 hidden)。 */
  async function initAdminPanel() {
    const card = $('#module-admin');
    if (!card) return;
    let session = null;
    try {
      const r = await fetch('api/session', { cache: 'no-store' });
      if (!r.ok) return;
      session = await r.json();
    } catch { return; }
    const role = session && session.user && session.user.role;
    if (role !== 'admin') return;
    card.hidden = false;
    const csrf = session.csrfToken || '';
    const msg = $('#admin-msg');
    const say = (t) => { if (msg) msg.textContent = t; };

    async function postJson(path, body) {
      const r = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify(body),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
      return data;
    }

    async function renderUsers() {
      const box = $('#admin-users');
      if (!box) return;
      const r = await fetch('api/admin/users', { cache: 'no-store' });
      if (!r.ok) return;
      const { users } = await r.json();
      box.innerHTML = '';
      (users || []).forEach(u => {
        const row = document.createElement('div');
        row.className = 'admin-user';
        const who = document.createElement('span');
        who.className = 'admin-user-name';
        who.textContent = u.username + (u.role === 'admin' ? ' · 管理员' : '');
        const pwBtn = document.createElement('button');
        pwBtn.type = 'button'; pwBtn.className = 'btn small ghost'; pwBtn.textContent = '改密码';
        pwBtn.addEventListener('click', async () => {
          const pw = window.prompt(`给「${u.username}」设置新密码（至少 8 位）`);
          if (!pw) return;
          try { await postJson('api/admin/password', { userId: u.id, password: pw }); say(`已重置 ${u.username} 的密码`); }
          catch (e) { say('重置失败：' + e.message); }
        });
        const roleBtn = document.createElement('button');
        roleBtn.type = 'button'; roleBtn.className = 'btn small ghost';
        roleBtn.textContent = u.role === 'admin' ? '取消管理员' : '设为管理员';
        roleBtn.addEventListener('click', async () => {
          try {
            await postJson('api/admin/role', { userId: u.id, role: u.role === 'admin' ? 'user' : 'admin' });
            await renderUsers();
            say(`已更新 ${u.username} 的角色`);
          } catch (e) { say('更新失败：' + e.message); }
        });
        row.append(who, pwBtn, roleBtn);
        box.appendChild(row);
      });
    }

    async function renderFeatures() {
      const box = $('#admin-features');
      if (!box) return;
      const r = await fetch('api/admin/features', { cache: 'no-store' });
      if (!r.ok) return;
      const { features } = await r.json();
      const LABELS = {
        betaPetQuiz: '桌面抽查弹窗',
        betaPatrickVoice: '派大星语音朗读',
        betaCompanionRoam: '派大星自由散步',
        betaMirror: '主账号镜像',
      };
      box.innerHTML = '';
      Object.keys(features).forEach(key => {
        const label = document.createElement('label');
        label.className = 'admin-feature';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = !!features[key];
        input.addEventListener('change', async () => {
          try { await postJson('api/admin/feature', { key, enabled: input.checked }); say(`${LABELS[key] || key} 已${input.checked ? '开启' : '关闭'}`); }
          catch (e) { input.checked = !input.checked; say('切换失败：' + e.message); }
        });
        const span = document.createElement('span');
        span.textContent = LABELS[key] || key;
        label.append(input, span);
        box.appendChild(label);
      });
    }

    await renderUsers();
    await renderFeatures();
  }

  async function init() {
    const showAccount = bindPersistenceUI();
    if (!window.GuestWorkspace.selected()) bindUpdateUI();
    try { await window.Store.init(); }
    catch (error) {
      if (error.message !== 'authentication required') {
        if (Store.isGuest()) showAccount();
        window.dispatchEvent(new CustomEvent('wordpaper:sync-status', { detail: { state: 'unavailable', message: error.message } }));
      }
      return;
    }
    if (!Store.currentUser()) { const review = Store.getReview(); if (SrsPolicy.apply(review).length) Store.saveReview(review); }
    const plan = readPlan();
    if (!plan.activityStartedAt) { plan.activityStartedAt = Date.now(); writePlan(plan); }
    showAccount();
    bindAccountUI();
    window.ModelSettings?.init();
    window.SpeechSettings?.init();
    loadSettings();
    seedOnce();
    fillSizeSelect();
    applySettingsToUI();
    $$('input[type="range"]').forEach(syncRangeFill);
    bindControls();
    bindLiquidGlassMotion();
    bindInterfaceMotion();
    initModuleLayout();
    renderReminderUI();
    loadLibraryCounts();
    loadBgImage();
    await refresh(false);
    openRequestedMemoryNotebook();
    let syncPointerDown = false;
    document.addEventListener('pointerdown', () => { syncPointerDown = true; }, { passive: true });
    document.addEventListener('pointerup', () => { syncPointerDown = false; }, { passive: true });
    document.addEventListener('pointercancel', () => { syncPointerDown = false; }, { passive: true });
    window.addEventListener('blur', () => { syncPointerDown = false; });
    const deferred = new Set();
    const canUpdateControls = () => !document.hidden && !syncPointerDown && !moduleEditing
      && !document.querySelector('dialog[open], .modal-overlay:not([hidden])')
      && !document.activeElement?.matches('input, textarea, [contenteditable="true"]');
    const applyRemote = async keys => {
      const changed = new Set(keys);
      if (changed.has('review')) {
        const memoryOpen = $('#memory-modal') && !$('#memory-modal').hidden;
        if (memoryOpen) {
          scheduleDeferredSrsUI(600);
          scheduleNotebookRemoteRender();
        } else {
          updateSrsUI();
        }
      } else if (changed.has('dailyPlan') || changed.has('learningActivity')) renderPlanModule();

      for (const key of keys) {
        if (['settings','uiTheme','reminders','knownWords','customWords','engine','moduleLayout','hiddenModules'].includes(key)) deferred.add(key);
      }
      if (!deferred.size || !canUpdateControls()) return;
      const changes = new Set(deferred);
      deferred.clear();
      if (changes.has('settings') || changes.has('uiTheme')) {
        loadSettings(); applySettingsToUI();
        if (changes.has('settings')) loadBgImage();
      }
      if (changes.has('moduleLayout')) applyModuleLayout(Store.read('moduleLayout', null));
      if (changes.has('hiddenModules')) applyHiddenModules();
      if (changes.has('reminders')) renderReminderUI();
      if (changes.has('customWords') || changes.has('knownWords')) renderLibraryCards();
      if (['settings','customWords','knownWords','engine'].some(key => changes.has(key))) await refresh(false);
      else if (changes.has('reminders')) repaintPreview();
      if (['settings','uiTheme','knownWords','customWords','reminders'].some(key => changes.has(key))) syncCompanionLearningContext();
    };
    const visible = () => !document.hidden;
    let syncRemoteDeferTimer = 0;
    const syncRemote = async () => {
      if (!visible()) return;
      const memoryOpen = $('#memory-modal') && !$('#memory-modal').hidden;
      const elapsed = Date.now() - lastNotebookAnswerAt;
      if (memoryOpen && elapsed < 1500) {
        if (!syncRemoteDeferTimer) {
          syncRemoteDeferTimer = setTimeout(() => {
            syncRemoteDeferTimer = 0;
            syncRemote();
          }, Math.max(200, 1500 - elapsed));
        }
        return;
      }
      await applyRemote(await Store.refreshRemote(visible));
    };
    window.addEventListener('wordpaper:state-applied', event => applyRemote(event.detail.keys));
    if (!Store.isGuest()) {
      setInterval(syncRemote, 3000);
      window.addEventListener('focus', syncRemote);
      document.addEventListener('visibilitychange', syncRemote);
      document.addEventListener('focusout', () => { if (deferred.size) requestAnimationFrame(() => applyRemote([])); });
      initAdminPanel();
    }
    $('#srs-grace-table').textContent = SrsPolicy.INTERVALS_MIN.map(min => `${SrsPolicy.duration(min * 60000)}一档：宽限 ${SrsPolicy.duration(SrsPolicy.graceMs(min * 60000))}`).join('；');
    startSrsTicker();
    syncPetMemoryEvents();
    syncCompanionLearningContext();
    if (window.MediaChannels) {
      window.MediaChannels.init({
        toast,
        isCompanionUp: () => companionUp,
        getLibrary: () => settings && settings.library,
        getPodcastPrefs: () => (settings && settings.podcastPrefs) || Store.getSettings().podcastPrefs,
        savePodcastPrefs: (patch) => {
          if (!settings) return;
          const prev = (settings.podcastPrefs && typeof settings.podcastPrefs === 'object')
            ? settings.podcastPrefs
            : Store.getSettings().podcastPrefs;
          settings.podcastPrefs = Object.assign({}, prev, patch || {});
          saveSettings();
        },
        getWallpaperStyle: () => {
          const lib = LIBRARIES.find(l => l.id === (settings && settings.library));
          const ow = (settings && settings.offWords) || { x: 0, y: 0 };
          return {
            theme: THEMES[(settings && settings.theme) || 'liquid'] || THEMES.liquid,
            bgPattern: (settings && settings.bgPattern) || 'soft',
            bgImage: (settings && settings.bgImage) || '',
            fontScale: Number(settings && settings.fontScale) || 1,
            layoutOffsetX: Math.round(((Number(ow.x) || 0) * 60) * 10) / 10,
            layoutOffsetY: Math.round(((Number(ow.y) || 0) * 50) * 10) / 10,
            vocabLibraryLabel: (lib && (lib.shortName || lib.name)) || '词书',
          };
        },
        onChannelChange: () => {
          if (lastSel) {
            lastUnifiedLiveSig = '';
            paintSelection(lastSel, 'words', '#preview-canvas', true);
            updateMeta(lastSel);
          }
        },
        repaintMedia: (pushDesktop, immediate) => {
          if (lastSel) {
            paintSelection(lastSel, 'words', '#preview-canvas', Boolean(immediate));
            updateMeta(lastSel);
            if (pushDesktop) pushCurrentCanvasWallpaper();
          }
        },
        isWordInSrs: (entry) => Boolean(window.Review && entry && entry.word && window.Review.getWord(settings.library, entry)),
        addWordToSrs: (entry) => {
          if (!window.Review || !entry || !entry.word) return;
          const res = window.Review.rememberWord(settings.library, {
            word: entry.word,
            phonetic: entry.phonetic || '',
            pos: entry.pos || '',
            meaning: entry.meaning || '',
            example: entry.example || '',
          });
          if (res?.action === 'learn') {
            recordDailyActivity({
              action: 'learn',
              library: settings.library,
              word: entry,
              at: res.item.learnedAt,
              activityId: 'learn:' + settings.library + ':' + Review.wordKey(entry),
            }, Store.isGuest() ? 'guest' : 'web');
          }
          updateSrsUI();
        },
      });
    }
    if (window.PetStudio) window.PetStudio.init({ toast });
    window.Engine.markDay();
    if (!window.Store.read('dragHint', false)) {
      setTimeout(() => toast('按住预览里的单词块 / 提醒块 / 自定义文字，可以直接拖到任意位置'), 1500);
      window.Store.write('dragHint', true);
    }
    window.addEventListener('resize', () => { if (!liveActive) paintSelectionDebounced(); else paintLive(cyclePage); });
    setInterval(async () => {
      if (settings.autoRefreshDaily && window.Engine.isNewDay()) { await refresh(false); window.Engine.markDay(); }
    }, 60000);
  }
  let resizeT = null;
  function paintSelectionDebounced() { repaintPreview(); clearTimeout(resizeT); resizeT = setTimeout(() => refresh(false), 150); }

  window.App = { init, refresh, exportCanvas, SIZES, THEMES, LIBRARIES };
  document.addEventListener('DOMContentLoaded', init);
})();
