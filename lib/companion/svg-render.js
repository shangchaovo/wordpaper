'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const wallpaperFiles = require('../wallpaper_files');
const os = require('os');
const path = require('path');
const patrickShortcuts = require('../../js/patrick-shortcuts');

const PET_UI_THEMES = new Set(['liquid', 'darkliquid']);

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildSVG(opts, deps = {}) {
  const BG_PHOTO_PATH = deps.bgPhotoPath || '';
  const SVG_FONT_STACKS = deps.svgFontStacks || {};
  const normOff = deps.normOff || ((o) => ({ x: Number(o && o.x) || 0, y: Number(o && o.y) || 0 }));
  const normAnchor = deps.normAnchor || ((v, d) => (v === 'top' || v === 'bottom' ? v : (v === 'center' ? 'center' : d)));
  const { width: W, height: H, layout, theme, words, reminders, settings, dateStr } = opts;
  const t = theme;
  const margin = Math.round(W * 0.06);
  const parts = [];
  const darkBg = !!t.dark;
  parts.push(`<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${t.bg}"/><stop offset="${t.liquid ? (darkBg ? '.52' : '.36') : '1'}" stop-color="${t.liquid ? (darkBg ? (t.bg2 || '#131a2c') : '#edf5fa') : (t.bg2 || t.bg)}"/><stop offset="1" stop-color="${darkBg ? '#0a0d15' : (t.bg2 || t.bg)}"/></linearGradient>
    <radialGradient id="blob" cx="0.85" cy="0.12" r="0.6">
    <stop offset="0" stop-color="${t.accentSoft}" stop-opacity="0.6"/><stop offset="1" stop-color="${t.accentSoft}" stop-opacity="0"/></radialGradient>
    <radialGradient id="liquidSky" cx="0.9" cy="0.12" r="0.52"><stop offset="0" stop-color="${darkBg ? '#4a6db4' : '#a9d2e8'}" stop-opacity="${darkBg ? '.34' : '.48'}"/><stop offset="1" stop-color="${darkBg ? '#131a2c' : '#dceaf3'}" stop-opacity="0"/></radialGradient>
    <radialGradient id="liquidPearl" cx="0.16" cy="0.92" r="0.48"><stop offset="0" stop-color="${darkBg ? '#6474b4' : '#dcd9f0'}" stop-opacity="${darkBg ? '.22' : '.36'}"/><stop offset="1" stop-color="${darkBg ? '#0b0e17' : '#eef5fa'}" stop-opacity="0"/></radialGradient></defs>`);
  parts.push(`<rect width="${W}" height="${H}" fill="url(#g)"/>`);
  let hasBgPhoto = false;
  try {
    if (BG_PHOTO_PATH && fs.existsSync(BG_PHOTO_PATH)) {
      const b64 = fs.readFileSync(BG_PHOTO_PATH).toString('base64');
      if (b64) {
        hasBgPhoto = true;
        const zoom = Math.max(1, Math.min(3, Number(settings.bgImageZoom) || 1.14));
        const px = Number(settings.bgImagePos && settings.bgImagePos.x) || 0;
        const py = Number(settings.bgImagePos && settings.bgImagePos.y) || 0;
        const iw = Math.round(W * zoom), ih = Math.round(H * zoom);
        const ix = Math.round((W - iw) / 2 + px * W * 0.25);
        const iy = Math.round((H - ih) / 2 + py * H * 0.25);
        parts.push(`<image href="data:image/jpeg;base64,${b64}" x="${ix}" y="${iy}" width="${iw}" height="${ih}" preserveAspectRatio="xMidYMid slice"/>`);
      }
    }
  } catch {}
  if (!hasBgPhoto) {
    if (t.liquid) {
      parts.push(`<rect width="${W}" height="${H}" fill="url(#liquidSky)"/><rect width="${W}" height="${H}" fill="url(#liquidPearl)"/>`);
      parts.push(`<rect x="${Math.round(W * .008)}" y="${Math.round(H * .008)}" width="${Math.round(W * .984)}" height="${Math.round(H * .984)}" rx="${Math.round(Math.min(W,H) * .025)}" fill="none" stroke="${darkBg ? '#a9c0f2' : '#ffffff'}" stroke-opacity="${darkBg ? '.38' : '.7'}" stroke-width="${Math.max(2,Math.round(Math.min(W,H)*.003))}"/>`);
    } else if (settings.bgPattern === 'soft') {
      parts.push(`<rect width="${W}" height="${H}" fill="url(#blob)"/>`);
    }
    const patInk = t.patternInk || t.sub || '#999';
    if (settings.bgPattern === 'dots') {
      const step = Math.max(24, Math.round(W * 0.024));
      const r = Math.max(1.5, Math.round(W * 0.0016));
      parts.push(`<defs><pattern id="patDots" width="${step}" height="${step}" patternUnits="userSpaceOnUse"><circle cx="${step/2}" cy="${step/2}" r="${r}" fill="${patInk}" fill-opacity="0.48"/></pattern></defs><rect width="${W}" height="${H}" fill="url(#patDots)"/>`);
    } else if (settings.bgPattern === 'grid') {
      const step = Math.max(36, Math.round(W * 0.036));
      parts.push(`<defs><pattern id="patGrid" width="${step}" height="${step}" patternUnits="userSpaceOnUse"><path d="M ${step} 0 L 0 0 0 ${step}" fill="none" stroke="${patInk}" stroke-opacity="0.34" stroke-width="${Math.max(1, W * 0.0008)}"/></pattern></defs><rect width="${W}" height="${H}" fill="url(#patGrid)"/>`);
    } else if (settings.bgPattern === 'diag') {
      const step = Math.max(28, Math.round(W * 0.028));
      parts.push(`<defs><pattern id="patDiag" width="${step}" height="${step}" patternUnits="userSpaceOnUse"><path d="M 0 ${step} L ${step} 0" fill="none" stroke="${patInk}" stroke-opacity="0.30" stroke-width="${Math.max(1, W * 0.0008)}"/></pattern></defs><rect width="${W}" height="${H}" fill="url(#patDiag)"/>`);
    } else if (settings.bgPattern === 'waves') {
      const step = Math.max(52, Math.round(H * 0.075));
      parts.push(`<defs><pattern id="patWaves" width="${step * 2}" height="${step}" patternUnits="userSpaceOnUse"><path d="M 0 ${step/2} Q ${step/2} ${step*0.18} ${step} ${step/2} T ${step*2} ${step/2}" fill="none" stroke="${patInk}" stroke-opacity="0.34" stroke-width="${Math.max(1.2, W * 0.001)}"/></pattern></defs><rect width="${W}" height="${H}" fill="url(#patWaves)"/>`);
    } else if (settings.bgPattern === 'blobs') {
      parts.push(`<circle cx="${Math.round(W * 0.14)}" cy="${Math.round(H * 0.22)}" r="${Math.round(Math.min(W, H) * 0.22)}" fill="${patInk}" fill-opacity="0.22"/><circle cx="${Math.round(W * 0.86)}" cy="${Math.round(H * 0.78)}" r="${Math.round(Math.min(W, H) * 0.26)}" fill="${t.accentSoft || patInk}" fill-opacity="0.35"/>`);
    }
  }
  const fam = SVG_FONT_STACKS[settings.fontStyle] || SVG_FONT_STACKS.yuan;
  const wordInk = settings.inkOverride || t.ink;
  const wordSub = settings.inkOverride ? settings.inkOverride : t.sub;
  const wordWeight = Math.max(400, Math.min(900, Number(settings.fontWeight) || 700));
  const text = (x, y, s, size, fill, weight, anchor) =>
    `<text x="${x}" y="${y}" font-family="${fam}" font-size="${size}" fill="${fill}" font-weight="${weight || 400}"${anchor ? ` text-anchor="${anchor}"` : ''}>${esc(s)}</text>`;

  // Mirror render.js renderGroup(): adaptive rows. When rows are tall enough we
  // stack word over meaning; when short (landscape / many words) we lay the row
  // out on a single line — index · word · phonetic · meaning — with divider rules.
  const n = Math.max(1, words.length);
  const hasRem = settings.showReminders && reminders && reminders.length;

  // ---- 定位:镜像 render.js 的 anchorY/blockTopFor,让网页里拖的锚点+偏移
  // 真正作用到桌面壁纸(小词灵翻页/点词重渲时布局不再回默认)。 ----
  const topBand = Math.round(margin * 1.1);
  const bottomBand = H - Math.round(margin * 1.1);
  const anchorY = (anchor, aTop, aBottom, bH) => {
    const span = Math.max(0, aBottom - aTop - bH);
    if (anchor === 'top') return aTop;
    if (anchor === 'bottom') return aBottom - bH;
    return aTop + Math.round(span * 0.5); // center
  };
  const blockTopFor = (anchor, offY, aTop, aBottom, bH) => {
    const base = anchorY(anchor, aTop, aBottom, bH);
    const y = base + Math.round((offY || 0) * H);
    const pad = Math.round(H * 0.03);
    return Math.max(pad - bH, Math.min(H - pad, y));
  };

  // 提醒块:先估高度并按自身锚点+偏移定位,单词带据此避让(与 render.js 一致)。
  const remFs = Math.round(W * 0.020);
  const remLh = Math.round(remFs * 1.8);
  const remH = hasRem ? (Math.round(remLh * 1.15) + Math.min(reminders.length, 6) * remLh) : 0;
  const remAnchor = settings.anchorReminders || 'bottom';
  const remTop = hasRem ? blockTopFor(remAnchor, settings.offReminders && settings.offReminders.y, topBand, bottomBand, remH) : 0;

  // 单词块:行高按内容定(镜像 render.js 单列),整块按锚点+偏移摆放。
  let wordsTop = topBand, wordsBottom = bottomBand;
  if (remH && remAnchor === 'top') wordsTop = Math.max(wordsTop, remTop + remH + Math.round(H * 0.02));
  if (remH && remAnchor === 'bottom') wordsBottom = Math.min(wordsBottom, remTop - Math.round(H * 0.02));
  const avail = Math.max(1, wordsBottom - wordsTop);
  const scaleFactor = n < 6 ? Math.max(0.7, Math.min(1.7, Number(settings.fontScale) || 1)) : 1;
  let wordFs = Math.max(Math.round(W * 0.018), Math.round(W * 0.052 * scaleFactor));
  let rowH = Math.round(wordFs * 3.0);
  const maxFillRowH = Math.floor(avail / n);
  if (rowH > maxFillRowH && maxFillRowH > 0) { rowH = maxFillRowH; wordFs = Math.max(Math.round(W * 0.018), Math.min(wordFs, Math.round(rowH * 0.48))); }
  const blockH = rowH * n;
  const blockTop = blockTopFor(settings.anchorWords || 'center', settings.offWords && settings.offWords.y, wordsTop, wordsBottom, blockH);
  const xNudge = Math.round(((settings.offWords && settings.offWords.x) || 0) * W);
  const stacked = rowH >= wordFs * 2.4;
  const gap = Math.round(W * 0.014);
  // rough proportional width estimates (latin ~0.55em, CJK ~1em, phonetic slimmer)
  const estW = (s, fs) => {
    let u = 0;
    for (const ch of String(s)) u += /[　-鿿豈-﫿]/.test(ch) ? 1 : (ch === ' ' ? 0.3 : 0.55);
    return u * fs;
  };
  const fit = (x, y, s, fs, fill, weight, maxW) => {
    const nat = estW(s, fs);
    const tl = nat > maxW ? ` textLength="${Math.round(maxW)}" lengthAdjust="spacingAndGlyphs"` : '';
    return `<text x="${x}" y="${y}" font-family="${fam}" font-size="${fs}" fill="${fill}" font-weight="${weight}"${tl}>${esc(s)}</text>`;
  };
  words.forEach((w, i) => {
    const rowY = blockTop + i * rowH;
    const midY = rowY + rowH / 2;
    // 词义本身就是信息层级的起点；不再为每一项占用编号空间。
    const ix = margin + xNudge;
    const meaning = (w.pos ? w.pos + ' ' : '') + (w.meaning || '');
    if (stacked) {
      parts.push(text(ix, midY - rowH * 0.16 + wordFs * 0.36, w.word, wordFs, wordInk, wordWeight));
      const ww = estW(w.word, wordFs);
      if (settings.showPhonetic !== false && w.phonetic) parts.push(fit(ix + ww + W * 0.015, midY - rowH * 0.16 + wordFs * 0.36, w.phonetic, wordFs * 0.48, wordSub, 400, W - ix - ww - margin - W * 0.015));
      parts.push(fit(ix, midY + rowH * 0.22 + wordFs * 0.18, meaning, wordFs * 0.54, wordSub, 400, W - ix - margin));
    } else {
      const baseY = midY + wordFs * 0.36;
      parts.push(fit(ix, baseY, w.word, wordFs, wordInk, wordWeight, W * 0.42));
      let tx = ix + Math.min(estW(w.word, wordFs), W * 0.42) + gap;
      if (settings.showPhonetic !== false && w.phonetic) {
        parts.push(fit(tx, baseY, w.phonetic, wordFs * 0.48, wordSub, 400, W * 0.2));
        tx += Math.min(estW(w.phonetic, wordFs * 0.48), W * 0.2) + gap;
      }
      parts.push(fit(tx, baseY, meaning, wordFs * 0.5, wordSub, 400, W - tx - margin));
    }
    if (i < n - 1) parts.push(`<line x1="${margin + xNudge}" y1="${rowY + rowH}" x2="${W - margin + xNudge}" y2="${rowY + rowH}" stroke="${t.line || 'rgba(128,128,128,0.18)'}" stroke-width="1"/>`);
  });

  if (hasRem) {
    const fs = remFs;
    const remX = margin + Math.round(((settings.offReminders && settings.offReminders.x) || 0) * W);
    let y = remTop + remLh;                       // 「今日提醒」表头基线
    parts.push(text(remX, y, '今日提醒', fs, t.accent, 600));
    reminders.slice(0, 6).forEach(r => {
      y += remLh;
      parts.push(`<rect x="${remX}" y="${y - fs * 0.7}" width="${fs * 0.9}" height="${fs * 0.9}" fill="none" stroke="${t.sub}" stroke-width="${Math.max(1, W * 0.0012)}"/>`);
      parts.push(text(remX + fs * 1.5, y, r.text + (r.time ? ' · ' + r.time : ''), fs, t.ink, 400));
    });
  }
  if (settings.custom && settings.custom.enabled) {
    const cPos = settings.custom.pos || {};
    if (settings.custom.title) {
      const fs = Math.round(W * 0.024);
      const tx = cPos.title && Number.isFinite(Number(cPos.title.x)) ? Math.round(Number(cPos.title.x) * W) : margin;
      const ty = cPos.title && Number.isFinite(Number(cPos.title.y)) ? Math.round(Number(cPos.title.y) * H) + fs : Math.round(H * 0.06) + fs;
      parts.push(text(tx, ty, settings.custom.title, fs, wordInk, 700));
    }
    if (settings.custom.footer) {
      const fs = Math.round(W * 0.018);
      const fx = cPos.footer && Number.isFinite(Number(cPos.footer.x)) ? Math.round(Number(cPos.footer.x) * W) : margin;
      const fy = cPos.footer && Number.isFinite(Number(cPos.footer.y)) ? Math.round(Number(cPos.footer.y) * H) + fs : H - Math.round(H * 0.05);
      parts.push(text(fx, fy, settings.custom.footer, fs, wordSub, 500));
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join('')}</svg>`;
}

const PET_FOOTER_H = 78;
const PET_BTN = { w: 110, h: 34, bottomPad: 10, gap: 8, count: 3 };
// SVG 与 JXA 共用同一套几何，避免视觉元素与鼠标热区错位。
const PET_FRAME = { padX: 14, padY: 12, headerH: 54, bodyBottomGap: 7 };
// 视觉为圆形小把手，热区略大，避免旧版直角三角形既突兀又难抓。
const PET_RESIZE = { pad: 9, size: 36 };
// 六个连续词槽在最小尺寸下仍需要完整展示中文，因此不再允许缩到无法学习的细条。
const MIN_PET_W = 280, MIN_PET_H = 360, MAX_PET = 520;   // 宠物可拉伸的尺寸范围 (pt)

/* 形状 → 排列模式：竖版窄条=逐行堆叠；横版宽条=每词一列；方形=两列网格。 */
function petMode(W, H) {
  const r = W / H;
  if (r >= 1.32) return 'wide';
  if (r <= 0.72) return 'tall';
  return 'square';
}
/* 文字等比缩放：相对默认卡（320×428）的几何平均比例，放大卡片字也跟着放大。
 * clamp 到 0.74–1.65，让放大有辨识度但不会变成遮挡桌面的巨型卡片。 */
function petScale(W, H) {
  const s = Math.sqrt((W / 320) * (H / 428));
  return Math.max(0.74, Math.min(1.65, s));
}

/* Liquid / Dark Liquid 两套界面主题共用同一套几何与命中区域，只替换材质。Liquid 的外壳会
 * 露出下方原生 NSGlassEffectView；词卡仍保持较实的承载面，确保细字可读。 */
const PET_SKINS = {
  liquid: {
    font: '-apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, sans-serif',
    shell: '#fbfbfd', shell2: '#ececf1', shellLine: '#ffffff', shellOpacity: .36,
    top1: '#ffffff', top2: '#f7f4f7', top3: '#f1f5f2', topOpacity: .44,
    card: '#ffffff', card2: '#f4f4f7', cardStroke: '#ffffff', cardOpacity: .84,
    ink: '#1d1d1f', sub: '#626269', phonetic: '#6e6e73',
    moss: '#248a53', rust: '#636366', rustStrong: '#007aff', gold: '#ffffff', mist: '#ffffff',
    title: '#1d1d1f', titleSub: '#66666e', empty: '#2c2c2e', emptySub: '#6e6e73', footerSub: '#6e6e73', reminder: '#48484a',
    avatarOuter: '#ffffff', avatarStroke: '#d8d8de', avatarFace: '#f7f7fa', avatarInk: '#48484a', avatarAccent: '#248a53',
    closeFill: '#ffffff', closeStroke: '#ffffff', closeInk: '#3a3a3c',
    prevFill: '#fafafd', prevStroke: '#ffffff', prevInk: '#3a3a3c', memoryFill: '#f2f2f7', memoryStroke: '#d8d8de', memoryInk: '#3a3a3c', nextFill: '#007aff', nextStroke: '#84bdff', nextInk: '#ffffff',
    handleFill: '#fafafd', handleStroke: '#ffffff', handleInk: '#3a3a3c', shellShadow: '#000000', shellShadowOpacity: .13, cardShadow: '#000000', cardShadowOpacity: .09,
    liquid: true,
  },
  darkliquid: {
    font: '-apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, sans-serif',
    shell: '#121726', shell2: '#0c101c', shellLine: '#7d97cf', shellOpacity: .82,
    top1: '#1c2438', top2: '#151c2e', top3: '#1a2338', topOpacity: .96,
    card: '#1a2236', card2: '#131a2c', cardStroke: '#55709f', cardOpacity: .92,
    ink: '#e8edf8', sub: '#93a0bd', phonetic: '#8b98b8',
    moss: '#5ec99a', rust: '#e08e8e', rustStrong: '#7aa2f7', gold: '#a9c0f2', mist: '#2a3450',
    title: '#eef2fb', titleSub: '#97a2bd', empty: '#dbe2f2', emptySub: '#8b98b8', footerSub: '#7d89a8', reminder: '#c6d2ee',
    avatarOuter: '#232e4a', avatarStroke: '#7aa2f7', avatarFace: '#2b3757', avatarInk: '#dbe4f6', avatarAccent: '#7aa2f7',
    closeFill: '#202a44', closeStroke: '#56698f', closeInk: '#c6d2ee',
    prevFill: '#222c48', prevStroke: '#56698f', prevInk: '#dbe2f2', memoryFill: '#1f3a56', memoryStroke: '#4a7db4', memoryInk: '#dbe2f2', nextFill: '#5e7fd0', nextStroke: '#8fb0f5', nextInk: '#0d1117',
    handleFill: '#232e4a', handleStroke: '#7aa2f7', handleInk: '#c6d2ee', shellShadow: '#000000', shellShadowOpacity: .5, cardShadow: '#000000', cardShadowOpacity: .35,
    liquid: true, dark: true,
  },
};
function petSkin(name) { return PET_SKINS[PET_UI_THEMES.has(name) ? name : 'liquid']; }

function buildPetSVG(words, reminders, uiTheme, W, H, ctx = {}) {
  const s = 2; // render at 2x so it's crisp on retina
  const w = W * s, h = H * s;
  const { padX, padY, headerH, bodyBottomGap } = PET_FRAME;
  const footerH = PET_FOOTER_H;
  const parts = [];
  const skin = petSkin(uiTheme);
  const { shell, shell2, shellLine, card, card2, ink, sub, moss, rust, rustStrong, gold, mist, phonetic } = skin;
  parts.push(`<defs>` +
    `<linearGradient id="shellG" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${shell}"/><stop offset="1" stop-color="${shell2}"/></linearGradient>` +
    `<linearGradient id="topG" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${skin.top1}"/><stop offset=".58" stop-color="${skin.top2}"/><stop offset="1" stop-color="${skin.top3}"/></linearGradient>` +
    `<linearGradient id="cardG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${card}"/><stop offset="1" stop-color="${card2}"/></linearGradient>` +
    `<linearGradient id="liquidRim" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${skin.dark ? '#b9cdf7' : '#ffffff'}"/><stop offset=".32" stop-color="${skin.dark ? '#5f7ec4' : '#f4e4ec'}"/><stop offset=".58" stop-color="${skin.dark ? '#3d5a9e' : '#e7f2ed'}"/><stop offset=".78" stop-color="${skin.dark ? '#44619f' : '#ebe8f6'}"/><stop offset="1" stop-color="${skin.dark ? '#a9c0f2' : '#ffffff'}"/></linearGradient>` +
    `<filter id="shellShadow" x="-18%" y="-15%" width="136%" height="140%"><feDropShadow dx="0" dy="${5 * s}" stdDeviation="${7 * s}" flood-color="${skin.shellShadow}" flood-opacity="${skin.shellShadowOpacity}"/></filter>` +
    `<filter id="cardShadow" x="-12%" y="-14%" width="124%" height="135%"><feDropShadow dx="0" dy="${1.6 * s}" stdDeviation="${2.2 * s}" flood-color="${skin.cardShadow}" flood-opacity="${skin.cardShadowOpacity}"/></filter>` +
    `</defs>`);
  const fam = skin.font;
  const txt = (x, y, str, size, fill, weight) =>
    `<text x="${x}" y="${y}" font-family="${fam}" font-size="${size}" fill="${fill}"${weight ? ` font-weight="${weight}"` : ''}>${esc(str)}</text>`;
  const ctxt = (cx, cy, str, size, fill, weight) =>
    `<text x="${cx}" y="${cy}" text-anchor="middle" font-family="${fam}" font-size="${size}" fill="${fill}"${weight ? ` font-weight="${weight}"` : ''}>${esc(str)}</text>`;
  const rtxt = (x, y, str, size, fill, weight) =>
    `<text x="${x}" y="${y}" text-anchor="end" font-family="${fam}" font-size="${size}" fill="${fill}"${weight ? ` font-weight="${weight}"` : ''}>${esc(str)}</text>`;
  const maxW = w - 2 * padX * s;
  const estW = (str, fs) => { let u = 0; for (const ch of String(str)) u += /[　-鿿豈-﫿]/.test(ch) ? 1 : (ch === ' ' ? 0.3 : 0.55); return u * fs; };
  // 外壳是一个悬浮的记忆舱，而不是动物身体或笔记本轮廓。
  parts.push(`<rect x="${4 * s}" y="${4 * s}" width="${(W - 8) * s}" height="${(H - 8) * s}" rx="${22 * s}" fill="url(#shellG)" opacity="${skin.shellOpacity}" filter="url(#shellShadow)"/>`);
  parts.push(`<rect x="${5 * s}" y="${5 * s}" width="${(W - 10) * s}" height="${(H - 10) * s}" rx="${21 * s}" fill="none" stroke="${shellLine}" stroke-width="${.8 * s}" opacity=".72"/>`);
  parts.push(`<rect x="${7 * s}" y="${7 * s}" width="${(W - 14) * s}" height="${(headerH + 5) * s}" rx="${17 * s}" fill="url(#topG)" opacity="${skin.topOpacity}"/>`);
  if (skin.liquid) {
    parts.push(`<rect x="${5.7 * s}" y="${5.7 * s}" width="${(W - 11.4) * s}" height="${(H - 11.4) * s}" rx="${20.4 * s}" fill="none" stroke="url(#liquidRim)" stroke-width="${1.15 * s}" opacity=".78"/>`);
    parts.push(`<path d="M ${20 * s} ${12 * s} Q ${W * .34 * s} ${4.5 * s} ${W * .57 * s} ${11 * s}" fill="none" stroke="${skin.dark ? '#a9c0f2' : '#fff'}" stroke-width="${1.25 * s}" stroke-linecap="round" opacity="${skin.dark ? .5 : .68}"/>`);
  }
  parts.push(`<path d="M ${18 * s} ${(padY + headerH - 1) * s} H ${(W - 18) * s}" stroke="${gold}" stroke-width="${.8 * s}" opacity=".42"/>`);
  // 可拖动的标题区用三根短线做暗示，不添加新交互。
  [0, 1, 2].forEach(i => parts.push(`<rect x="${(W / 2 - 13 + i * 10) * s}" y="${10 * s}" width="${6 * s}" height="${1.2 * s}" rx="${.6 * s}" fill="${mist}" opacity=".28"/>`));

  // 小词灵头像 = 与网页一致的「书页+轨道」徽记(不再用卡通脸):虚线轨道环绕
  // 一本摊开的书,轨道上的圆点是唯一的状态点缀——成熟、安静,四套皮肤只换色。
  const sprite = (cx, cy, r) => (
    `<circle cx="${cx}" cy="${cy}" r="${r * 1.18}" fill="${skin.avatarOuter}" stroke="${skin.avatarStroke}" stroke-width="${1.1 * s}"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${skin.avatarFace}"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${r * .74}" fill="none" stroke="${skin.avatarInk}" stroke-width="${.85 * s}" stroke-dasharray="${r * 1.55} ${r * .8}" transform="rotate(-55 ${cx} ${cy})" opacity=".42"/>` +
    `<g stroke="${skin.avatarInk}" stroke-width="${1.5 * s}" stroke-linecap="round" stroke-linejoin="round" fill="none">` +
    `<path d="M ${cx} ${cy - r * .32} c ${-r * .28} ${-r * .22} ${-r * .62} ${-r * .27} ${-r * .96} ${-r * .18} l 0 ${r * 1.4} c ${r * .34} ${-r * .1} ${r * .68} ${-r * .05} ${r * .96} ${r * .18} c ${r * .28} ${-r * .23} ${r * .62} ${-r * .28} ${r * .96} ${-r * .18} l 0 ${-r * 1.4} c ${-r * .34} ${-r * .1} ${-r * .68} ${-r * .05} ${-r * .96} ${r * .18} Z" fill="${skin.avatarInk}" fill-opacity=".07"/>` +
    `<path d="M ${cx} ${cy - r * .32} l 0 ${r * 1.4}"/>` +
    `<path d="M ${cx - r * .62} ${cy - r * .18} l ${r * .28} ${r * .08} M ${cx - r * .62} ${cy + r * .1} l ${r * .28} ${r * .08} M ${cx + r * .34} ${cy - r * .06} l ${r * .28} ${-r * .08} M ${cx + r * .34} ${cy + r * .22} l ${r * .28} ${-r * .08}"/>` +
    `</g>` +
    `<circle cx="${cx + r * .68}" cy="${cy - r * .62}" r="${r * .14}" fill="${skin.avatarAccent}"/>`
  );
  // 六个词槽是暖雾白「任务片」，左侧苔玉状态线将它们连成连续词流。
  const tile = (x, y, tw, th, rr) =>
    `<rect x="${x}" y="${y + 1.5 * s}" width="${tw}" height="${th}" rx="${rr}" fill="${skin.cardShadow}" opacity="${skin.cardShadowOpacity}" filter="url(#cardShadow)"/>` +
    `<rect x="${x}" y="${y}" width="${tw}" height="${th}" rx="${rr}" fill="url(#cardG)" fill-opacity="${skin.cardOpacity}" stroke="${skin.cardStroke}" stroke-width="${.8 * s}"/>` +
    `<rect x="${x + 1.2 * s}" y="${y + rr * .7}" width="${2.2 * s}" height="${Math.max(0, th - rr * 1.4)}" rx="${1.1 * s}" fill="${moss}" opacity=".86"/>`;
  const faceR = 12.5;
  const faceX = padX + 18;
  const faceY = padY + 25;
  parts.push(sprite(faceX * s, faceY * s, faceR * s));
  const deck = ctx.deck || { index: 0, pages: [] };
  const pageLabel = words.length ? `第 ${deck.index + 1} 页 · ${words.length} 个首轮词` : '首轮新词已完成';
  parts.push(txt((faceX + 22) * s, (padY + 22) * s, '小词灵 · 首轮词流', 12.2 * s, skin.title, 700));
  parts.push(txt((faceX + 22) * s, (padY + 39) * s, pageLabel, 9.5 * s, skin.titleSub, 500));
  parts.push(`<circle cx="${(faceX + 14) * s}" cy="${(padY + 39 - 3) * s}" r="${2 * s}" fill="${moss}"/>`);
  // 右上角关闭按钮（✕）与形态切换按钮（⭐ 派大星）：✕ 在最右,⭐ 在其左
  const cR = 12 * s;
  const cX = w - padX * s - cR, cY = padY * s + cR;
  const sX = cX - cR * 2.6;   // ⭐ 中心
  parts.push(`<circle cx="${sX}" cy="${cY}" r="${cR}" fill="${skin.closeFill}" fill-opacity="${skin.liquid ? .62 : 1}" stroke="${skin.closeStroke}" stroke-width="${.8 * s}"/>`);
  // 星形(形态切换到派大星):五角星路径
  const starPts = [];
  for (let i = 0; i < 10; i++) {
    const ang = -Math.PI / 2 + i * Math.PI / 5;
    const rr = (i % 2 === 0 ? 5.2 : 2.3) * s;
    starPts.push(`${(sX + rr * Math.cos(ang)).toFixed(2)},${(cY + rr * Math.sin(ang)).toFixed(2)}`);
  }
  parts.push(`<polygon points="${starPts.join(' ')}" fill="${skin.avatarAccent}" stroke="none"/>`);
  parts.push(`<circle cx="${cX}" cy="${cY}" r="${cR}" fill="${skin.closeFill}" fill-opacity="${skin.liquid ? .62 : 1}" stroke="${skin.closeStroke}" stroke-width="${.8 * s}"/>`);
  parts.push(`<path d="M ${cX - 4.5 * s} ${cY - 4.5 * s} L ${cX + 4.5 * s} ${cY + 4.5 * s} M ${cX + 4.5 * s} ${cY - 4.5 * s} L ${cX - 4.5 * s} ${cY + 4.5 * s}" stroke="${skin.closeInk}" stroke-width="${1.45 * s}" stroke-linecap="round"/>`);
  // 单词区（底部预留 footerH 给提示行 + 按钮栏）
  const mode = petMode(W, H);
  const scale = petScale(W, H);              // 文字等比缩放：卡片越大字越大
  const footerTop = H - footerH;                       // pt
  const waX = padX, waY = padY + headerH;
  const waW = W - 2 * padX, waH = footerTop - waY - bodyBottomGap;
  const n = Math.max(1, words.length);
  const shown = words.slice(0, n);
  // 小词灵是日常学习卡：中文释义始终可见；只有记忆本会遮盖中文来做回忆检测。
  const meaning = wd => (wd.pos ? wd.pos + ' ' : '') + (wd.meaning || '');
  if (!words.length) {
    parts.push(ctxt(w / 2, (waY + waH * .45) * s, '这一词书的首轮新词已完成', 14 * s * scale, skin.empty, 700));
    parts.push(ctxt(w / 2, (waY + waH * .45 + 23 * scale) * s, '继续去艾宾浩斯记忆本巩固吧', 10 * s * scale, skin.emptySub));
  }
  if (mode === 'wide') {
    // 横版固定最多三列，保持卡片宽度与三层文字层级，不为填满宽度而挤成六个细条。
    const cols = Math.max(1, Math.min(n, 3, Math.floor(waW / (125 * scale)) || 1));
    const rows = Math.ceil(n / cols);
    const colW = waW / cols;
    const rowH = waH / rows;
    const cellScale = Math.min(scale, Math.max(0.78, rowH / 86));
    const gapX = 8 * scale, gapY = 7 * scale;
    shown.forEach((wd, i) => {
      const c = i % cols, r = Math.floor(i / cols);
      const cellX = waX + c * colW;
      const cellTop = waY + r * rowH;
      const cardTop = cellTop + gapY / 2, cardH = rowH - gapY;
      const ix = cellX + gapX / 2 + 11 * cellScale;
      const right = cellX + colW - gapX / 2 - 10 * cellScale;
      parts.push(tile((cellX + gapX / 2) * s, cardTop * s, (colW - gapX) * s, cardH * s, 11 * s * cellScale));
      const phoneticSize = Math.max(9, 8.4 * cellScale);
      const meaningSize = Math.max(9.3, 9.3 * cellScale);
      parts.push(txt(ix * s, (cardTop + cardH * .32) * s, truncate(wd.word, 14.5 * s * cellScale, (colW - gapX - 19) * s), 14.5 * s * cellScale, ink, 700));
      if (wd.phonetic) parts.push(rtxt(right * s, (cardTop + cardH * .57) * s, truncate(wd.phonetic, phoneticSize * s, (colW - gapX - 19) * s), phoneticSize * s, phonetic));
      parts.push(txt(ix * s, (cardTop + cardH * .79) * s, truncate(meaning(wd), meaningSize * s, (colW - gapX - 19) * s), meaningSize * s, sub));
    });
  } else if (mode === 'square') {
    // 方形：稳定的 2×3 连续词槽，英文、音标、中文都有独立基线。
    const cols = 2, rows = Math.max(1, Math.ceil(n / 2));
    const gapX = 8 * scale, gapY = 7 * scale;
    const colW = (waW - gapX) / cols;
    const rowH = waH / rows;
    const cellScale = Math.min(scale, Math.max(.82, rowH / 92));
    shown.forEach((wd, i) => {
      const c = i % cols, r = Math.floor(i / cols);
      const x = waX + c * (colW + gapX);
      const cellTop = waY + r * rowH;
      const cardTop = cellTop + gapY / 2, cardH = rowH - gapY;
      const ix = x + 10 * cellScale, right = x + colW - 10 * cellScale;
      parts.push(tile(x * s, cardTop * s, colW * s, cardH * s, 12 * s * cellScale));
      const phoneticSize = Math.max(9, 8.5 * cellScale);
      const meaningSize = Math.max(9.3, 9.4 * cellScale);
      parts.push(txt(ix * s, (cardTop + Math.max(21, cardH * .31)) * s, truncate(wd.word, 14.5 * s * cellScale, (colW - 18 * cellScale) * s), 14.5 * s * cellScale, ink, 700));
      if (wd.phonetic) parts.push(rtxt(right * s, (cardTop + Math.max(37, cardH * .54)) * s, truncate(wd.phonetic, phoneticSize * s, (colW - 18 * cellScale) * s), phoneticSize * s, phonetic));
      parts.push(txt(ix * s, (cardTop + Math.min(cardH - 8, Math.max(51, cardH * .78))) * s, truncate(meaning(wd), meaningSize * s, (colW - 18 * cellScale) * s), meaningSize * s, sub));
    });
  } else {
    // 竖版窄条：逐行词格，音标右对齐，中文始终保留。
    const rowH = waH / n;
    const tilePad = 2.5 * scale;                       // 贴纸上下留白
    const cellScale = Math.min(scale, Math.max(.8, rowH / 64));
    shown.forEach((wd, i) => {
      const rowTop = waY + i * rowH;
      const mid = rowTop + rowH / 2;
      parts.push(tile(waX * s, (rowTop + tilePad) * s, waW * s, (rowH - tilePad * 2) * s, 12 * s * scale));
      const ix = waX + 12 * cellScale, right = waX + waW - 11 * cellScale;
      const phoneticSize = Math.max(9, 9 * cellScale);
      const meaningSize = Math.max(9.5, 10.2 * cellScale);
      parts.push(txt(ix * s, (mid - 5 * cellScale) * s, truncate(wd.word, 15 * s * cellScale, waW * .62 * s), 15 * s * cellScale, ink, 700));
      if (wd.phonetic) parts.push(rtxt(right * s, (mid - 5 * cellScale) * s, truncate(wd.phonetic, phoneticSize * s, waW * .33 * s), phoneticSize * s, phonetic));
      parts.push(txt(ix * s, (mid + 13 * cellScale) * s, truncate(meaning(wd), meaningSize * s, (waW - 22 * cellScale) * s), meaningSize * s, sub));
    });
  }
  // 提醒（横版太矮放不下，只竖版/方形画；且单词区下方确有空间才画，避免压到按钮栏）
  if (reminders && reminders.length && mode !== 'wide') {
    let ry = waY + (mode === 'square' ? Math.ceil(n / 2) * (waH / Math.max(1, Math.ceil(n / 2))) : n * (waH / n)) + 4 * scale;
    if (ry < footerTop - 16 * scale) {           // 标签本身放得下才画
      parts.push(txt(padX * s, ry * s, '今日提醒', 12 * s * scale, gold, 700));
      ry += 18 * scale;
      reminders.slice(0, 5).forEach(r => {
        if (ry > footerTop - 14 * scale) return;   // 不压到按钮栏
        parts.push(`<circle cx="${(padX + 5 * scale) * s}" cy="${(ry - 3.5 * scale) * s}" r="${4.5 * s * scale}" fill="none" stroke="${rust}" stroke-width="${1.4 * s}"/>`);
        parts.push(txt(padX * s + 16 * s * scale, ry * s, truncate(r.text + (r.time ? ' · ' + r.time : ''), 11 * s * scale, maxW - 16 * s * scale), 11 * s * scale, skin.reminder));
        ry += 16 * scale;
      });
    }
  }
  parts.push(`<path d="M ${14 * s} ${(footerTop + 1) * s} H ${(W - 14) * s}" stroke="${shellLine}" stroke-width="${.7 * s}" opacity=".7"/>`);
  parts.push(ctxt(w / 2, (footerTop + 15) * s, '点词记首轮 · 记忆本完成周期巩固', 8.7 * s, skin.footerSub, 500));
  const btn = PET_BTN, actionW = W - 2 * padX - PET_RESIZE.size - 8;
  const btnW = Math.min(btn.w, Math.floor((actionW - btn.gap * (btn.count - 1)) / btn.count));
  const actionUsedW = btnW * btn.count + btn.gap * (btn.count - 1);
  const btnY = H - btn.bottomPad - btn.h;
  const btnX0 = padX + Math.max(0, (actionW - actionUsedW) / 2);
  const btnX1 = btnX0 + btnW + btn.gap, btnX2 = btnX1 + btnW + btn.gap;
  const petBtn = (x, label, tone) => {
    const prefix = tone === 'next' ? 'next' : tone === 'memory' ? 'memory' : 'prev';
    // 与网页同一套线性图标语言(24×24 描边):上一页/记忆本/下一页
    const iconD = tone === 'prev' ? 'M14.5 6.5 L8.5 12 L14.5 17.5'
      : tone === 'next' ? 'M9.5 6.5 L15.5 12 L9.5 17.5'
      : 'M6.5 4.2 h11 a.9 .9 0 0 1 .9 .9 V20.3 L12 16.8 L5.6 20.3 V5.1 a.9 .9 0 0 1 .9 -.9 Z';
    const inkC = skin[`${prefix}Ink`];
    const labelFs = 10.5, iconPt = 11, gapPt = 4.5;
    const groupW = iconPt + gapPt + estW(label, labelFs);
    const startX = x + Math.max(5, (btnW - groupW) / 2);
    const iconY = btnY + (btn.h - iconPt) / 2;
    const iconK = (iconPt / 24) * s;
    return `<rect x="${x * s}" y="${(btnY + 2) * s}" width="${btnW * s}" height="${btn.h * s}" rx="${12 * s}" fill="${skin.cardShadow}" opacity="${skin.liquid ? .08 : .2}"/>` +
      `<rect x="${x * s}" y="${btnY * s}" width="${btnW * s}" height="${btn.h * s}" rx="${12 * s}" fill="${skin[`${prefix}Fill`]}" fill-opacity="${skin.liquid && tone !== 'next' ? .7 : 1}" stroke="${skin[`${prefix}Stroke`]}" stroke-width="${.9 * s}"/>` +
      `<g transform="translate(${startX * s} ${iconY * s}) scale(${iconK})"><path d="${iconD}" fill="none" stroke="${inkC}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></g>` +
      `<text x="${(startX + iconPt + gapPt) * s}" y="${(btnY + 22) * s}" font-family="${fam}" font-size="${labelFs * s}" font-weight="700" fill="${inkC}">${esc(label)}</text>`;
  };
  parts.push(petBtn(btnX0, '上一页', 'prev'));
  parts.push(petBtn(btnX1, '记忆本', 'memory'));
  parts.push(petBtn(btnX2, '下一页', 'next'));
  // ---- 右下角圆形拉伸把手：小而明确，不再使用生硬的三角形。----
  const rs = PET_RESIZE;
  const gcx = (W - rs.pad - rs.size / 2) * s, gcy = (H - rs.pad - rs.size / 2) * s, gr = (rs.size / 2) * s;
  parts.push(`<circle cx="${gcx}" cy="${gcy + 2 * s}" r="${gr}" fill="${skin.cardShadow}" opacity="${skin.liquid ? .1 : .26}"/>`);
  parts.push(`<circle cx="${gcx}" cy="${gcy}" r="${gr}" fill="${skin.handleFill}" fill-opacity="${skin.liquid ? .74 : 1}" stroke="${skin.handleStroke}" stroke-width="${.9 * s}"/>`);
  parts.push(`<path d="M ${gcx - 6 * s} ${gcy + 6 * s} L ${gcx + 6 * s} ${gcy - 6 * s} M ${gcx + 2 * s} ${gcy - 6 * s} H ${gcx + 6 * s} V ${gcy - 2 * s} M ${gcx - 2 * s} ${gcy + 6 * s} H ${gcx - 6 * s} V ${gcy + 2 * s}" stroke="${skin.handleInk}" stroke-width="${1.45 * s}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${parts.join('')}</svg>`;
}

/* SVG 文本不会自动换行,所有宽度都得自己估。全角字符按 1em、其它按 0.55em。 */
function charWidth(ch, fs) {
  return /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/.test(ch) ? fs : (ch === ' ' ? fs * 0.3 : fs * 0.55);
}
/* wf = 拉丁字符的宽度系数(粗体/大字比小字更宽,调用方按需调大) */
function measureText(str, fs, wf) {
  let wid = 0;
  const latin = wf || 0.55;
  for (const ch of String(str)) {
    if (/\p{Mark}/u.test(ch)) continue;
    if (/[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/u.test(ch) || /\p{Extended_Pictographic}/u.test(ch)) wid += fs;
    else if (/\s/u.test(ch)) wid += fs * 0.33;
    else {
      // Conservative widths for the local Avenir/PingFang fonts; W/m must not be
      // measured like i/l. Bold headings need a little extra space as well.
      const ratio = /[MWmw@%&]/.test(ch) ? 1 : /[ilI.,'’!:;|]/.test(ch) ? 0.34 : /[A-Z]/.test(ch) ? 0.78 : 0.63;
      wid += fs * ratio * (latin / 0.55);
    }
  }
  return wid;
}
/* 大字号自动缩到能塞进一行(不折行时最好看);缩到 minFs 还放不下就交给 wrapText。 */
function fitFont(str, fs, maxW, minFs, wf) {
  let size = fs;
  while (size > minFs && measureText(str, size, wf) > maxW) size -= 0.5;
  return Math.max(minFs, size);
}
/* crude width estimate + truncate with ellipsis (SVG text doesn't wrap). */
function truncate(str, fs, maxW) {
  let out = '';
  let wid = 0;
  for (const ch of String(str)) {
    const cw = charWidth(ch, fs);
    if (wid + cw > maxW && out) return out.replace(/\s+$/, '') + '…';
    out += ch; wid += cw;
  }
  return out;
}
/* 折行:中文按字、英文按词切,避免把 "disproportionate" 劈成两半。
 * maxLines 之后的内容合并进最后一行并加省略号(正常情况下走不到,卡片高度会先长出来)。 */
function wrapText(str, fs, maxW, maxLines, wf) {
  const tokens = String(str == null ? '' : str).match(/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]|[A-Za-z0-9'’\-\/\.,;:!?]+|\s+|./g) || [];
  const lines = [];
  let cur = '', curW = 0;
  for (const tk of tokens) {
    if (/\r|\n/.test(tk)) {
      if (cur.trim()) lines.push(cur.trimEnd());
      cur = ''; curW = 0;
      continue;
    }
    const tw = measureText(tk, fs, wf);
    if (curW + tw > maxW && cur.trim()) {
      lines.push(cur.replace(/\s+$/, ''));
      cur = ''; curW = 0;
      if (/^\s+$/.test(tk)) continue;
    }
    if (!cur && /^\s+$/.test(tk)) continue;   // 行首不留空格
    if (tw > maxW) {
      // A single unbroken token can exceed the entire card. Break only then,
      // at grapheme boundaries, preserving accents and every character.
      for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(tk)) {
        const sw = measureText(segment, fs, wf);
        if (cur && curW + sw > maxW) { lines.push(cur); cur = ''; curW = 0; }
        cur += segment; curW += sw;
      }
      continue;
    }
    cur += tk; curW += tw;
  }
  if (cur.trim()) lines.push(cur.replace(/\s+$/, ''));
  if (!lines.length) return [''];
  if (maxLines && lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = truncate(kept[maxLines - 1] + ' ' + lines.slice(maxLines).join(''), fs, maxW);
    return kept;
  }
  return lines;
}

const CARD_PNG = {
  quiz: path.join(os.tmpdir(), `dw_patrick_quiz-${process.pid}.png`),
  speak: path.join(os.tmpdir(), `dw_patrick_speak-${process.pid}.png`),
  answer: path.join(os.tmpdir(), `dw_patrick_answer-${process.pid}.png`),
};
const PET_QUIZ_W = 300, PET_QUIZ_H = 296;
/* 普通卡完整显示;超长内容显式折叠,展开后的原生滚动视图保留可读字号。 */
const QUIZ_CARD_MAX_H = 560;
/* 抽查卡底部两颗按钮(自上而下的 y 区间与左右分栏,与 buildQuizSVG 同步):
 *   左「下一个」   —— 不造句,直接出下一题
 *   右「造个句子」 —— 弹造句窗
 * 不是每个词都要造句:用户自己选。 */
const QUIZ_BTN_TOP = 232, QUIZ_BTN_BOTTOM = 264;
const QUIZ_BTN_GAP = 10;
const QUIZ_BTN_SKIP_X0 = 14;
const QUIZ_BTN_SKIP_X1 = 14 + (PET_QUIZ_W - 28 - QUIZ_BTN_GAP) / 2;              // 左半
const QUIZ_BTN_SENT_X0 = QUIZ_BTN_SKIP_X1 + QUIZ_BTN_GAP;                          // 右半
const QUIZ_BTN_SENT_X1 = PET_QUIZ_W - 14;
/* 独立朗读气泡:完整例句按内容增高;超出屏幕时用原生滚动视图承载。 */
const SPEAK_CARD_W = 340;
const ANSWER_CARD_W = 320, ANSWER_CARD_H = 150;
/* 派大星回答卡:显示 DeepSeek 对当前词的讲解(自动换行)。 */
function buildAnswerSVG(word, answer, dark) {
  const s = 2, W = ANSWER_CARD_W, H = ANSWER_CARD_H, w = W * s, h = H * s;
  const pink = '#f79ba6', seaGreen = '#a8d94f', outline = '#2b1d2e';
  const paper = dark ? '#241a2b' : '#fffaf6';
  const paperEdge = dark ? '#3a2b45' : '#ffe8ea';
  const ink = dark ? '#ffe9f0' : '#3a1f2b';
  const sub = dark ? '#c9a9d4' : '#8a6270';
  const fam = 'PingFang SC, Hiragino Sans GB, Avenir Next, sans-serif';
  const parts = [];
  parts.push(`<defs><linearGradient id="apaper" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${paper}"/><stop offset="1" stop-color="${paperEdge}"/></linearGradient>
    <filter id="ash" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="${3*s}" stdDeviation="${3*s}" flood-color="${outline}" flood-opacity=".22"/></filter></defs>`);
  parts.push(`<rect x="${3*s}" y="${3*s}" width="${(W-6)*s}" height="${(H-6)*s}" rx="${16*s}" fill="url(#apaper)" stroke="${pink}" stroke-width="${2.2*s}" filter="url(#ash)"/>`);
  parts.push(`<path d="M ${14*s} ${10*s} h ${70*s} a ${6*s} ${6*s} 0 0 1 ${6*s} ${6*s} v ${14*s} a ${6*s} ${6*s} 0 0 1 ${-6*s} ${6*s} h ${-70*s} Z" fill="${seaGreen}" stroke="${outline}" stroke-width="${1.4*s}" stroke-linejoin="round"/>`);
  parts.push(`<text x="${20*s}" y="${24*s}" font-family="${fam}" font-size="${9.5*s}" font-weight="800" fill="${outline}">派大星说</text>`);
  if (word) parts.push(`<text x="${(W-16)*s}" y="${24*s}" text-anchor="end" font-family="Avenir Next, ${fam}" font-size="${11*s}" font-weight="700" fill="${sub}">${esc(String(word).slice(0, 18))}</text>`);
  // 正文自动换行:中文按字符、英文按空格切词,避免把 "course schedule" 劈成两半
  const lines = [];
  const MAXC = 22;                       // 每行最多字符(中文口径)
  let cur = '', curW = 0;
  const tokens = String(answer || '').match(/[\u4e00-\u9fff]|[A-Za-z0-9'’\-\.]+|\s+|./g) || [];
  for (const tk of tokens) {
    const tw = /^[\u4e00-\u9fff]$/.test(tk) ? 1 : (/^\s+$/.test(tk) ? 0.35 : tk.length * 0.55);
    if (curW + tw > MAXC && cur.trim()) { lines.push(cur.trim()); cur = ''; curW = 0; }
    if (/^\s+$/.test(tk) && !cur) continue;   // 行首不留空格
    cur += tk; curW += tw;
    if (lines.length >= 4) break;
  }
  if (cur.trim() && lines.length < 5) lines.push(cur.trim());
  lines.forEach((ln, i) => {
    parts.push(`<text x="${16*s}" y="${(50 + i * 17)*s}" font-family="${fam}" font-size="${11.5*s}" fill="${ink}">${esc(ln)}</text>`);
  });
  parts.push(`<text x="${(W/2)*s}" y="${(H-10)*s}" text-anchor="middle" font-family="${fam}" font-size="${9*s}" fill="${sub}">再双击可以换个问题 · 点一下继续背词</text>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${parts.join('')}</svg>`;
}
function buildSpeakSVG(word, example, dark, nativeText = false, exampleInfo = {}, ctx = {}) {
  const W = SPEAK_CARD_W, pad = 22;
  const pink = dark ? '#f5a5b5' : '#b65a73';
  const ink = dark ? '#fff0f4' : '#382532';
  const sub = dark ? '#bda9c4' : '#876b7b';
  const fam = 'Avenir Next, PingFang SC, Hiragino Sans GB, sans-serif';
  const body = [];
  const bindings = ctx.bindings || patrickShortcuts.normalize(ctx.patrickShortcuts);
  const keyLabel = id => patrickShortcuts.label(bindings[id]);
  const text = (value, x, y, size, color, weight = 400, extra = '') =>
    `<text x="${x}" y="${y}" font-family="${fam}" font-size="${size}" font-weight="${weight}" fill="${color}" ${extra}>${esc(value)}</text>`;
  // 顶部左侧为原生绘制的声波/实时状态预留空间,右侧是安静的署名。
  body.push(text('PATRICK / 陪你读', W - pad, 29, 9, sub, 500, 'text-anchor="end" letter-spacing=".6"'));
  let y = 66;
  const wordSize = fitFont(word.word || '', 26, W - pad * 2, 22, 0.6);
  for (const line of wrapText(word.word || '', wordSize, W - pad * 2, 0, 0.6)) {
    body.push(text(line, pad, y, wordSize, ink, 700));
    y += 31;
  }
  if (word.phonetic) {
    for (const line of wrapText(word.phonetic, 11.5, W - pad * 2, 0, 0.6)) {
      body.push(text(line, pad, y - 10, 11.5, sub)); y += 16;
    }
  }
  y += 2;
  const panelTop = y;
  y += 23;
  body.push(text(exampleInfo.choice ? 'AI 生成新例句' : example?.en ? (example.source === 'ai' ? 'AI 例句 · 已保存' : '例句  /  EXAMPLE') : exampleInfo.pending ? 'AI 正在生成例句' : '单词发音', pad + 14, y, 9, sub, 600, 'letter-spacing="1"'));
  if (example?.en) body.push(text(`${(exampleInfo.index || 0) + 1} / ${exampleInfo.count || 1}`, W - pad - 14, y, 9, sub, 500, 'text-anchor="end"'));
  y += 27;
  // 只强调完整匹配的目标词,不高亮另一个单词里的相同字母。
  const target = String(word.word || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matcher = target ? new RegExp(`(?<![\\p{L}])(${target})(?![\\p{L}])`, 'giu') : null;
  const enLines = example?.en ? wrapText(example.en, 15, W - pad * 2 - 28, 0, 0.57) : [];
  const lines = [];
  let textCursor = 0;
  for (const line of enLines) {
    const from = example.en.indexOf(line, textCursor);
    lines.push({text:line,x:pad+14,y,from,to:from+line.length});
    textCursor = from + line.length;
    const markup = matcher ? line.split(matcher).map((part, i) => i % 2
      ? `<tspan fill="${pink}" font-weight="600">${esc(part)}</tspan>` : esc(part)).join('') : esc(line);
    if (!nativeText) body.push(`<text x="${pad + 14}" y="${y}" font-family="${fam}" font-size="15" fill="${ink}">${markup}</text>`);
    y += 22;
  }
  let generateButton=null;
  if (!enLines.length) {
    const status = exampleInfo.choice ? '已有例句已看完，可用 AI 再生成一条。'
      : exampleInfo.pending ? '正在生成 AI 例句，完成后自动保存…'
      : exampleInfo.error || '暂无例句 · 先听单词发音';
    for (const line of wrapText(status, 12, W - pad * 2 - 28)) {
      body.push(text(line, pad + 14, y, 12, sub)); y += 20;
    }
    if(exampleInfo.choice || exampleInfo.error && exampleInfo.canGenerate){
      generateButton={x:pad+14,y:y-3,w:W-pad*2-28,h:34};
      body.push(`<rect x="${generateButton.x}" y="${generateButton.y}" width="${generateButton.w}" height="34" rx="8" fill="${dark?'#433047':'#f5dce4'}"/>`);
      body.push(text(exampleInfo.error?'重试 AI 生成例句':'AI 生成新例句',W/2,y+18,12,ink,600,'text-anchor="middle"'));
      y+=48;
      for(const line of wrapText(keyLabel('example-next')+' 生成 · '+keyLabel('example-prev')+' 返回已有例句',10,W-pad*2-28)){
        body.push(text(line,pad+14,y,10,sub));y+=17;
      }
    }
  }
  if (example?.zh) {
    y += 3;
    for (const line of wrapText(example.zh, 11.5, W - pad * 2 - 28)) {
      body.push(text(line, pad + 14, y, 11.5, sub)); y += 18;
    }
  }
  const panelBottom = y + 2;
  const footer = [
    ...(example?.en && exampleInfo.canGenerate && (exampleInfo.index||0)===(exampleInfo.count||1)-1
      ? ['已到最后一条 · '+keyLabel('example-next')+' 打开 AI 新例句'] : []),
    keyLabel('remember') + ' 标熟 · ' + keyLabel('next') + ' 下一个 · ' + keyLabel('example-prev') + ' / ' + keyLabel('example-next') + ' 换例句',
    keyLabel('replay') + ' 重听 · ' + keyLabel('dismiss') + ' 收起 · ' + keyLabel('settings') + ' 设置',
  ].flatMap(line => wrapText(line, 10, W - pad * 2));
  const H = Math.ceil(panelBottom + 27 + footer.length * 17);
  const shell = `<defs><linearGradient id="speech-paper" x1="0" y1="0" x2="1" y2="1">
    <stop stop-color="${dark ? '#302536' : '#fffaf7'}"/><stop offset="1" stop-color="${dark ? '#211b2b' : '#f9edf1'}"/>
    </linearGradient></defs>
    <rect x="1" y="1" width="${W - 2}" height="${H - 2}" rx="19" fill="url(#speech-paper)" stroke="${dark ? '#b77e96' : '#dba2b2'}" stroke-width="1.2"/>
    <rect x="4" y="4" width="${W - 8}" height="${H - 8}" rx="16" fill="none" stroke="${dark ? '#ffffff' : '#ffffff'}" stroke-opacity="${dark ? '.045' : '.7'}"/>
    <rect x="${pad}" y="${panelTop}" width="${W - pad * 2}" height="${panelBottom - panelTop}" rx="11" fill="${dark ? '#1a1522' : '#fffdfb'}" fill-opacity=".65"/>
    <path d="M ${pad} ${panelTop + 15} V ${panelBottom - 15}" stroke="${pink}" stroke-width="2" stroke-linecap="round" opacity=".65"/>`;
  footer.forEach((line, i) => body.push(text(line, pad, panelBottom + 24 + i * 17, 10, sub)));
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W * 2}" height="${H * 2}" viewBox="0 0 ${W} ${H}">${shell}${body.join('')}</svg>`, geom: { w: W, h: H, generateButton, lines: nativeText ? lines : [] } };
}

/* Cocoa 坐标(y 向上)。候选位置先钳到当前屏幕,再按遮挡面积选择,
 * 通常从头顶冒出;上方空间不足时绕到另一侧,不覆盖选项。纯函数供原生与测试共用。 */
function speakCardPosition(pet, card, screen, obstacle) {
  var gap = 12, margin = 8;
  var candidates = [
    { x: pet.x + (pet.w - card.w) / 2, y: pet.y + pet.h + gap },
    { x: pet.x + (pet.w - card.w) / 2, y: pet.y - card.h - gap },
    { x: pet.x - card.w - gap, y: pet.y + pet.h - card.h },
    { x: pet.x + pet.w + gap, y: pet.y + pet.h - card.h },
  ];
  if (obstacle) {
    candidates.push({ x: obstacle.x, y: obstacle.y + obstacle.h + gap });
    candidates.push({ x: obstacle.x, y: obstacle.y - card.h - gap });
  }
  function overlap(a, b) {
    if (!b) return 0;
    return Math.max(0, Math.min(a.x + card.w, b.x + b.w) - Math.max(a.x, b.x))
      * Math.max(0, Math.min(a.y + card.h, b.y + b.h) - Math.max(a.y, b.y));
  }
  var best = null, score = Infinity;
  candidates.forEach(function(p, i) {
    p.x = Math.max(screen.x + margin, Math.min(p.x, screen.x + screen.w - card.w - margin));
    p.y = Math.max(screen.y + margin, Math.min(p.y, screen.y + screen.h - card.h - margin));
    var cost = overlap(p, obstacle) * 10 + overlap(p, pet) * 2 + i;
    if (cost < score) { best = p; score = cost; }
  });
  return { x: Math.round(best.x), y: Math.round(best.y) };
}

/* 悬停状态气泡(SVG):与抽查卡同一套派大星设计语言。
 * 三段:❗ 到期该复习 / ⏳ 艾宾浩斯倒计时(带进度条) / 🆕 还没背的新词。
 * 高度按行数算,调用方负责 sips 渲染。 */
function buildStatusBubbleSVG(status, dark) {
  const W = 300;   // 之前 280 装不下长词+中文注释,右侧会被裁
  const pink = '#f79ba6', seaGreen = '#a8d94f', seaDeep = '#8cba3a', purple = '#8b6bd9', outline = '#2b1d2e';
  const paper = dark ? '#241a2b' : '#fffaf6';
  const paperEdge = dark ? '#3a2b45' : '#ffe8ea';
  const ink = dark ? '#ffe9f0' : '#3a1f2b';
  const sub = dark ? '#c9a9d4' : '#8a6270';
  const good = '#4caf7d', bad = '#e2574c', warn = '#e8a33d';
  const fam = 'PingFang SC, Hiragino Sans GB, Avenir Next, sans-serif';
  const esc = t => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const s = 2;

  const dueNow = (status || []).filter(x => x.kind === 'due');
  const remDue = (status || []).filter(x => x.kind === 'reminder-due');
  const remCountdown = (status || []).filter(x => x.kind === 'reminder-countdown');
  const remTodo = (status || []).filter(x => x.kind === 'reminder-todo');
  const timing = (status || []).filter(x => x.kind === 'countdown');
  const fresh = (status || []).filter(x => x.kind === 'new');
  const mastered = (status || []).filter(x => x.kind === 'mastered');
  const clipLabel = (txt, maxLen) => {
    const str = String(txt || '');
    return str.length > maxLen ? str.slice(0, Math.max(1, maxLen - 1)) + '…' : str;
  };

  // 行布局:每段一个 header + 每词一行;总高动态
  let y = 34;   // header 之下
  const rows = [];
  const fmtDue = (ms) => {
    const min = Math.max(1, Math.round(ms / 60000));
    if (min < 60) return min + ' 分钟';
    const h = Math.floor(min / 60), m = min % 60;
    if (h < 24) return h + ' 小时' + (m ? ' ' + m + ' 分' : '');
    return Math.round(h / 24) + ' 天';
  };

  if (dueNow.length) {
    rows.push({ type: 'header', text: '❗ 该复习了', color: bad, y: y }); y += 20;
    dueNow.slice(0, 3).forEach(w => {
      if (w.overdueNote) {
        wrapText(String(w.word), 11, W - 52, 0, 0.62).forEach(text => { rows.push({ type: 'word', text, note: '', color: warn, y }); y += 16; });
        wrapText(w.overdueNote, 9, W - 52, 0, 0.62).forEach(text => { rows.push({ type: 'note', text, color: sub, y }); y += 14; });
        y += 5;
      } else { rows.push({ type: 'word', text: w.word, note: '到点了', color: bad, y: y }); y += 19; }
    });
    y += 4;
  }
  if (remDue.length || remCountdown.length || remTodo.length) {
    rows.push({ type: 'header', text: '⏰ 今日提醒', color: warn, y: y }); y += 20;
    remDue.slice(0, 2).forEach(it => {
      rows.push({ type: 'word', text: clipLabel(it.text || it.word, 11), note: it.note || '已到点', color: bad, y: y });
      y += 19;
    });
    remCountdown.slice(0, 3).forEach(it => {
      const dueStr = it.countdownText ? `${it.time} · ${it.countdownText}后` : (it.time || '');
      rows.push({ type: 'word', text: clipLabel(it.text || it.word, 10), note: dueStr, color: warn, y: y });
      y += 19;
    });
    const remTodoSlots = Math.max(0, 3 - remDue.length - remCountdown.length);
    remTodo.slice(0, remTodoSlots).forEach(it => {
      rows.push({ type: 'word', text: clipLabel(it.text || it.word, 13), note: '待办', color: sub, y: y });
      y += 18;
    });
    const hiddenRem = Math.max(0, remDue.length + remCountdown.length + remTodo.length - (Math.min(2, remDue.length) + Math.min(3, remCountdown.length) + Math.min(remTodoSlots, remTodo.length)));
    if (hiddenRem > 0) {
      rows.push({ type: 'more', text: '还有 ' + hiddenRem + ' 条提醒…', y: y });
      y += 15;
    }
    y += 3;
  }
  if (timing.length) {
    rows.push({ type: 'header', text: '⏳ 艾宾浩斯倒计时', color: seaDeep, y: y }); y += 20;
    timing.slice(0, 4).forEach(it => {
      const stage = Number(it.stage) || 0;
      const total = SRS_INTERVALS_MIN.length;
      const pct = Math.min(100, Math.round((stage / total) * 100));
      rows.push({ type: 'countdown', word: it.word, stage, total, pct, dueText: fmtDue(Number(it.dueInMs) || 0), y: y });
      y += 30;
    });
    y += 2;
  }
  if (fresh.length) {
    rows.push({ type: 'header', text: '🆕 还没背 ' + fresh.length + ' 个', color: purple, y: y }); y += 19;
    // 每词一行(之前挤成一行会被裁掉后半截)
    fresh.slice(0, 3).forEach(w => {
      rows.push({ type: 'word', text: w.word, note: '', color: purple, y: y });
      y += 18;
    });
    if (fresh.length > 3) {
      rows.push({ type: 'more', text: '还有 ' + (fresh.length - 3) + ' 个…', y: y });
      y += 15;
    }
  }
  if (mastered.length) {
    rows.push({ type: 'header', text: '✅ 已记牢 ' + mastered.length + ' 个', color: good, y: y }); y += 18;
  }
  y += 6;
  const H = Math.max(72, y);

  const parts = [];
  parts.push(`<defs>
    <linearGradient id="bpg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${paper}"/><stop offset="1" stop-color="${paperEdge}"/>
    </linearGradient>
    <filter id="bsh" x="-10%" y="-10%" width="120%" height="125%">
      <feDropShadow dx="0" dy="${2*s}" stdDeviation="${2.5*s}" flood-color="${outline}" flood-opacity=".18"/>
    </filter>
  </defs>`);
  parts.push(`<rect x="${2*s}" y="${2*s}" width="${(W-4)*s}" height="${(H-4)*s}" rx="${14*s}" fill="url(#bpg)" stroke="${pink}" stroke-width="${2*s}" filter="url(#bsh)"/>`);
  // 顶部小旗
  parts.push(`<path d="M ${12*s} ${10*s} h ${84*s} a ${5*s} ${5*s} 0 0 1 ${5*s} ${5*s} v ${10*s} a ${5*s} ${5*s} 0 0 1 ${-5*s} ${5*s} h ${-84*s} Z" fill="${seaGreen}" stroke="${outline}" stroke-width="${1.2*s}" stroke-linejoin="round"/>`);
  parts.push(`<text x="${17*s}" y="${21*s}" font-family="${fam}" font-size="${9*s}" font-weight="800" fill="${outline}">学习状态</text>`);

  rows.forEach(r => {
    if (r.type === 'header') {
      parts.push(`<text x="${14*s}" y="${(r.y+9)*s}" font-family="${fam}" font-size="${9.5*s}" font-weight="800" fill="${r.color}">${esc(r.text)}</text>`);
    } else if (r.type === 'word') {
      parts.push(`<circle cx="${18*s}" cy="${r.y*s}" r="${2.2*s}" fill="${r.color}"/>`);
      parts.push(`<text x="${26*s}" y="${(r.y+4)*s}" font-family="Avenir Next, ${fam}" font-size="${11*s}" font-weight="700" fill="${ink}">${esc(r.text)}</text>`);
      parts.push(`<text x="${(W-14)*s}" y="${(r.y+4)*s}" text-anchor="end" font-family="${fam}" font-size="${9*s}" fill="${r.color}">${esc(r.note)}</text>`);
    } else if (r.type === 'countdown') {
      parts.push(`<text x="${26*s}" y="${(r.y+4)*s}" font-family="Avenir Next, ${fam}" font-size="${11*s}" font-weight="700" fill="${ink}">${esc(r.word)}</text>`);
      parts.push(`<text x="${(W-14)*s}" y="${(r.y+4)*s}" text-anchor="end" font-family="${fam}" font-size="${9*s}" fill="${sub}">第 ${r.stage+1}/${r.total} 轮 · ${esc(r.dueText)}后</text>`);
      // 进度条
      const bx = 26*s, bw2 = (W-52)*s, by2 = (r.y+8)*s, bh2 = 4*s;
      parts.push(`<rect x="${bx}" y="${by2}" width="${bw2}" height="${bh2}" rx="${2*s}" fill="${dark ? '#3a2b45' : '#f3e2e6'}"/>`);
      parts.push(`<rect x="${bx}" y="${by2}" width="${Math.max(2, bw2 * r.pct / 100)}" height="${bh2}" rx="${2*s}" fill="${seaGreen}"/>`);
    } else if (r.type === 'note') {
      parts.push(`<text x="${26*s}" y="${(r.y+3)*s}" font-family="${fam}" font-size="${9*s}" fill="${r.color}">${esc(r.text)}</text>`);
    } else if (r.type === 'more') {
      parts.push(`<text x="${26*s}" y="${(r.y+4)*s}" font-family="${fam}" font-size="${8.5*s}" fill="${sub}">${esc(r.text)}</text>`);
    } else if (r.type === 'wordlist') {
      parts.push(`<text x="${26*s}" y="${(r.y+4)*s}" font-family="Avenir Next, ${fam}" font-size="${11*s}" font-weight="600" fill="${ink}">${esc(r.text)}</text>`);
      if (r.count > 5) parts.push(`<text x="${(W-14)*s}" y="${(r.y+4)*s}" text-anchor="end" font-family="${fam}" font-size="${9*s}" fill="${sub}">+${r.count-5}</text>`);
    }
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W*s}" height="${H*s}" viewBox="0 0 ${W*s} ${H*s}">${parts.join('')}</svg>`;
}

function buildQuizSVG(word, options, dark, ctx = {}) {
  const bindings = ctx.bindings || patrickShortcuts.normalize(ctx.patrickShortcuts);
  const keyLabel = id => patrickShortcuts.label(bindings[id]);
  const s = 2, W = PET_QUIZ_W;
  // 派大星配色:粉身体 #f79ba6 / 海绿短裤 #a8d94f / 紫斑 #8b6bd9 / 描边 #2b1d2e
  const pink = '#f79ba6', pinkDeep = '#e87f8d', seaGreen = '#a8d94f', seaDeep = '#8cba3a';
  const purple = '#8b6bd9', outline = '#2b1d2e';
  const paper = dark ? '#241a2b' : '#fffaf6';
  const paperEdge = dark ? '#3a2b45' : '#ffe8ea';
  const ink = dark ? '#ffe9f0' : '#3a1f2b';
  const sub = dark ? '#c9a9d4' : '#8a6270';
  const good = '#4caf7d', bad = '#e2574c';
  const fam = 'PingFang SC, Hiragino Sans GB, Avenir Next, sans-serif';

  // 普通内容完整显示;超长释义明确折叠,展开后保留字号并用原生视图滚动。
  // 几何(optTops/optHs/btnTop/chip)随卡写入 quizGeom,子窗按它命中。 ──
  const body = [];
  const padX = 16, contentW = W - padX * 2;

  // 顶部小旗标:按类别换色换字 —— 一眼看出这词属于哪一类
  const cat = word.category || 'other';
  const flagFill = word.manualMastered ? seaGreen : cat === 'review' ? '#f2a03d' : cat === 'fresh' ? seaGreen : '#c5b5ef';
  const flagText = word.manualMastered ? '✓ 已标熟' : cat === 'review' ? '⏰ 复习到期' : (cat === 'fresh' ? '🆕 桌面新词' : '词库新词');
  const flagW = cat ? 92 : 74;
  body.push(`<path d="M ${14*s} ${10*s} h ${flagW*s} a ${6*s} ${6*s} 0 0 1 ${6*s} ${6*s} v ${14*s} a ${6*s} ${6*s} 0 0 1 ${-6*s} ${6*s} h ${-flagW*s} Z" fill="${flagFill}" stroke="${outline}" stroke-width="${1.4*s}" stroke-linejoin="round"/>`);
  body.push(`<text x="${20*s}" y="${24*s}" font-family="${fam}" font-size="${9.5*s}" font-weight="800" fill="${outline}">${esc(flagText)}</text>`);

  // 单词:大字优先,一行放不下缩字号;13pt 还放不下就折行(仍然全显,不省略)
  const wordText = String(word.word || '');
  const phon = String(word.phonetic || '');
  let wordFs = fitFont(wordText, 22, contentW, 13, 0.62);
  let wordLines = [wordText];
  if (measureText(wordText, wordFs, 0.62) > contentW) {
    wordFs = 13;
    wordLines = wrapText(wordText, 13, contentW, 0, 0.62);
  }
  const wordBase = 36 + wordFs * 0.95;
  wordLines.forEach((ln, li) => {
    body.push(`<text x="${padX*s}" y="${(wordBase + li * wordFs * 1.18)*s}" font-family="Avenir Next, ${fam}" font-size="${wordFs*s}" font-weight="800" fill="${ink}">${esc(ln)}</text>`);
  });
  let y = 36 + wordLines.length * wordFs * 1.18 + 7;
  if (phon) {
    const wordOneLine = wordLines.length === 1;
    const wordW = wordOneLine ? measureText(wordText, wordFs, 0.62) : 0;
    if (wordOneLine && wordW + measureText(phon, 10.5) + 10 <= contentW) {
      body.push(`<text x="${(W-padX)*s}" y="${wordBase*s}" text-anchor="end" font-family="Avenir Next, ${fam}" font-size="${10.5*s}" fill="${sub}">${esc(phon)}</text>`);
    } else {
      wrapText(phon, 11, contentW, 0).forEach(ln => {
        body.push(`<text x="${padX*s}" y="${(y+4)*s}" font-family="Avenir Next, ${fam}" font-size="${11*s}" fill="${sub}">${esc(ln)}</text>`);
        y += 16;
      });
    }
  }

  // 复习中的词:显示「第 N/8 轮」+「下轮时间」
  const ri = (!word.manualMastered && cat === 'review' && word.roundInfo) ? word.roundInfo : null;
  if (ri) {
    const next = ri.nextIn ? `答对后 ${ri.nextIn}复习` : '答对后完成全部周期';
    const roundText = word.done ? (word.correct ? (ri.nextIn ? `下次复习：${ri.nextIn}后` : '已完成全部复习周期') : '本轮未通过 · 20 分钟后复习') : `第 ${ri.stage + 1}/${ri.total} 轮 · ${next}`;
    wrapText(roundText, 10, contentW, 0).forEach(ln => {
      body.push(`<text x="${padX*s}" y="${(y+3)*s}" font-family="${fam}" font-size="${10*s}" font-weight="700" fill="#b66c16">${esc(ln)}</text>`);
      y += 15;
    });
  }
  if (word.expand) {
    body.push(`<text x="${padX*s}" y="${(y+3)*s}" font-family="${fam}" font-size="${10*s}" fill="${sub}">完整释义 · 可上下滚动查看</text>`);
    y += 15;
  }

  // 分隔虚线
  const lineY = y + 4;
  body.push(`<path d="M ${padX*s} ${lineY*s} H ${(W-padX)*s}" stroke="${pink}" stroke-width="${1*s}" stroke-dasharray="${3*s} ${3*s}" opacity=".55"/>`);
  const startY = lineY + 8;

  // 选项:每行按自己的折行数定高,折行数不限 —— 释义一字不少
  const optionKeys = options.map((_, i) => keyLabel('answer' + i));
  const keyWidth = Math.min(96, Math.max(34, ...optionKeys.map(key => Math.ceil(measureText(key, 9, .75) + 14))));
  const optTextX = 48, optTextW = W - optTextX - 28 - keyWidth;
  const measureLayout = (optFs, cap) => {
    const wrapped = options.map(o => wrapText(o === undefined || o === null ? '' : String(o), optFs, optTextW, cap));
    const heights = wrapped.map(ls => Math.max(29, ls.length * 15 + 14));
    const total = heights.reduce((a, b) => a + b, 0) + 5 * (options.length - 1);
    return { wrapped, heights, total };
  };
  const chromeH = 5 + 32 + 5 + 38;                       // 按钮间隙+按钮+两行提示
  const optFs = 12;
  let lay = measureLayout(optFs, 0);                      // cap 0 = 不限行数
  let collapsed = false, chipLabel = null;
  const needsExpansion = startY + lay.total + chromeH > QUIZ_CARD_MAX_H;
  const collapsedOptions = lay.wrapped.map(ls => needsExpansion && !word.expand && ls.length > 2);
  if (needsExpansion && !word.expand) {
    // The preview is explicitly marked; clicking a shortened option expands
    // it without submitting an answer. Full text is available at the same size.
    lay.wrapped = lay.wrapped.map(ls => ls.slice(0, 2));
    lay.heights = lay.wrapped.map(ls => Math.max(29, ls.length * 15 + 14));
    collapsed = true; chipLabel = '⌄ 展开完整释义';
  } else if (needsExpansion) {
    chipLabel = '⌃ 收起完整释义';
  }
  const answered = word.pickedIndex >= 0;
  const optTops = [], optHs = [];
  let oy = startY;
  options.forEach((opt, i) => {
    const rowH = lay.heights[i];
    optTops.push(Math.round(oy)); optHs.push(Math.round(rowH));
    const letter = 'ABCD'[i];
    const isAnswer = i === word.answerIndex;
    const isPicked = i === word.pickedIndex;
    let fill = dark ? '#2e2138' : '#ffffff';
    let stroke = dark ? '#4a3558' : '#f0d9de';
    let letterBg = dark ? '#3b2b49' : '#ffeef1';
    let letterInk = dark ? '#d9bfe6' : '#b5748a';
    let textInk = ink;
    if (answered && isAnswer) { fill = dark ? '#1f3d2f' : '#e8f7ee'; stroke = good; letterBg = good; letterInk = '#fff'; }
    else if (answered && isPicked && !isAnswer) { fill = dark ? '#3d2222' : '#fdeceb'; stroke = bad; letterBg = bad; letterInk = '#fff'; }
    body.push(`<rect x="${14*s}" y="${oy*s}" width="${(W-28)*s}" height="${rowH*s}" rx="${10*s}" fill="${fill}" stroke="${stroke}" stroke-width="${1.6*s}"/>`);
    const cy = oy + Math.min(rowH / 2, 22);
    body.push(`<circle cx="${31*s}" cy="${cy*s}" r="${8.5*s}" fill="${letterBg}"/>`);
    body.push(`<text x="${31*s}" y="${(cy+3.5)*s}" text-anchor="middle" font-family="Avenir Next, ${fam}" font-size="${10*s}" font-weight="800" fill="${letterInk}">${letter}</text>`);
    const key = optionKeys[i];
    const keyFs = fitFont(key, 9, keyWidth - 10, 7, .75);
    body.push(`<rect x="${(W-20-keyWidth)*s}" y="${(cy-10)*s}" width="${keyWidth*s}" height="${20*s}" rx="${5*s}" fill="${letterBg}"/>`);
    body.push(`<text x="${(W-20-keyWidth/2)*s}" y="${(cy+3)*s}" text-anchor="middle" font-family="${fam}" font-size="${keyFs*s}" fill="${letterInk}">${esc(key)}</text>`);
    const lines = lay.wrapped[i];
    const padTop = (rowH - lines.length * 15) / 2;
    lines.forEach((ln, li) => {
      body.push(`<text x="${optTextX*s}" y="${(oy + padTop + 11 + li * 15)*s}" font-family="${fam}" font-size="${optFs*s}" fill="${textInk}">${esc(ln)}</text>`);
    });
    oy += rowH + 5;
  });
  y = oy - 5;

  // 展开/收起条(仅折叠/已展开时出现)
  let chipTop = null, chipBottom = null;
  if (chipLabel) {
    chipTop = Math.round(y + 3); chipBottom = chipTop + 22;
    body.push(`<rect x="${14*s}" y="${chipTop*s}" width="${(W-28)*s}" height="${22*s}" rx="${11*s}" fill="${dark ? '#2b2033' : '#fff6f2'}" stroke="${pink}" stroke-width="${1.3*s}" stroke-dasharray="${4*s} ${3*s}"/>`);
    body.push(`<text x="${(W/2)*s}" y="${(chipTop+14.5)*s}" text-anchor="middle" font-family="${fam}" font-size="${10*s}" font-weight="700" fill="${sub}">${esc(chipLabel)}</text>`);
    y = chipBottom;
  }

  // 底部两颗按钮:作答后点亮。用户自己决定「下一个」还是「造个句子」。
  const canAct = !!word.done;
  const btnTop = y + 5, btnH = 32, btnBottom = btnTop + btnH;
  const btnFill = (primary) => canAct
    ? (primary ? seaGreen : (dark ? '#33263f' : '#ffffff'))
    : (dark ? '#2b2033' : '#f7eef0');
  const btnStroke = () => canAct ? outline : (dark ? '#4a3558' : '#ead6db');
  // 左:下一个
  body.push(`<rect x="${QUIZ_BTN_SKIP_X0*s}" y="${btnTop*s}" width="${(QUIZ_BTN_SKIP_X1-QUIZ_BTN_SKIP_X0)*s}" height="${btnH*s}" rx="${10*s}" fill="${btnFill(false)}" stroke="${btnStroke()}" stroke-width="${1.6*s}"/>`);
  body.push(`<text x="${((QUIZ_BTN_SKIP_X0+QUIZ_BTN_SKIP_X1)/2)*s}" y="${(btnTop+20)*s}" text-anchor="middle" font-family="${fam}" font-size="${11*s}" font-weight="800" fill="${canAct ? ink : sub}">${canAct ? '下一个 ›' : '答完题可选'}</text>`);
  // 右:造个句子
  body.push(`<rect x="${QUIZ_BTN_SENT_X0*s}" y="${btnTop*s}" width="${(QUIZ_BTN_SENT_X1-QUIZ_BTN_SENT_X0)*s}" height="${btnH*s}" rx="${10*s}" fill="${btnFill(true)}" stroke="${btnStroke()}" stroke-width="${1.6*s}"/>`);
  body.push(`<text x="${((QUIZ_BTN_SENT_X0+QUIZ_BTN_SENT_X1)/2)*s}" y="${(btnTop+20)*s}" text-anchor="middle" font-family="${fam}" font-size="${11*s}" font-weight="800" fill="${canAct ? outline : sub}">${word.manualMastered ? '已熟悉' : canAct ? '造个句子' : '—'}</text>`);
  y = btnBottom;

  // 底部提示
  const tip = word.manualMastered ? '已标熟 · 不再安排复习' : word.done
    ? (word.correct ? (ri && !ri.nextIn ? '答对了！已完成全部复习周期' : '答对了！已安排下次复习') : '没关系，20 分钟后它会回来找你')
    : (collapsed ? '释义尚未展开 · 点击长选项可看全文' : '点选项作答 · 点派大星听例句');
  body.push(`<text x="${(W/2)*s}" y="${(y+12)*s}" text-anchor="middle" font-family="${fam}" font-size="${9.8*s}" font-weight="600" fill="${word.manualMastered ? good : word.done ? (word.correct ? good : bad) : sub}">${esc(tip)}</text>`);
  const shortcutTip = word.manualMastered ? `${keyLabel('next')} 下一个 · ${keyLabel('settings')} 设置` : word.done ? `${keyLabel('next')} 下一个 · ${keyLabel('sentence')} 造句 · ${keyLabel('settings')} 设置`
    : `${[0,1,2,3].map(i=>keyLabel('answer'+i)).join(' / ')} 作答 · ${keyLabel('remember')} 标熟 · ${keyLabel('settings')} 设置`;
  const shortcutLines = wrapText(shortcutTip, 9.3, W - 28);
  shortcutLines.forEach((line,i)=>body.push(`<text x="${(W/2)*s}" y="${(y+28+i*14)*s}" text-anchor="middle" font-family="${fam}" font-size="${9.3*s}" fill="${sub}">${esc(line)}</text>`));
  const H = Math.round(y + 24 + shortcutLines.length * 14);

  const geom = { w: W, h: H, optTop: optTops[0], optH: optHs[0], optTops, optHs, optCount: options.length,
    btnTop: Math.round(btnTop), btnBottom: Math.round(btnBottom), chipTop, chipBottom,
    collapsed, collapsedOptions, expanded: needsExpansion && word.expand === true, done: !!word.done, manualMastered: !!word.manualMastered };
  const wpx = W * s, hpx = H * s;
  const parts = [`<defs>
    <linearGradient id="qpaper" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${paper}"/><stop offset="1" stop-color="${paperEdge}"/>
    </linearGradient>
    <filter id="qshadow" x="-10%" y="-10%" width="120%" height="125%">
      <feDropShadow dx="0" dy="${3*s}" stdDeviation="${3*s}" flood-color="${outline}" flood-opacity=".22"/>
    </filter>
  </defs>`];
  // 卡片底:圆角 + 粉色描边(卡通感),右下角轻微阴影
  parts.push(`<rect x="${3*s}" y="${3*s}" width="${(W-6)*s}" height="${(H-6)*s}" rx="${16*s}" fill="url(#qpaper)" stroke="${pink}" stroke-width="${2.2*s}" filter="url(#qshadow)"/>`);
  parts.push(...body);
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${wpx}" height="${hpx}" viewBox="0 0 ${wpx} ${hpx}">${parts.join('')}</svg>`, w: W, h: H, geom };
}

function forgetTemp(file) {
  if (!file) return;
  const timer = setTimeout(() => { try { fs.unlinkSync(file); } catch {} }, 8000);
  if (timer.unref) timer.unref();
}
function sweepRasterTemps() {
  const dir = os.tmpdir();
  let names;
  try { names = fs.readdirSync(dir); } catch { return; }
  const now = Date.now();
  const isPidAlive = (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    if (pid === process.pid) return true;
    try { process.kill(pid, 0); return true; } catch { return false; }
  };
  for (const name of names) {
    const stamped = /^dw_\d+_\d+\.(svg|png)$/.test(name) || /^dw_\d+_\d+\.svg\.png$/.test(name);
    const ocr = /^dw_ocr(?:-\d+-[a-z0-9-]+)?\.png$/i.test(name);
    const pidMatch = /^dw_(?:patrick|chat|menubar|sentence|pet|status_bubble|patrick_quiz|speak)[_-](\d+)(?:[.-].*)?$/.exec(name);
    const full = path.join(dir, name);
    if (pidMatch) {
      const ownerPid = Number(pidMatch[1]);
      if (!isPidAlive(ownerPid)) {
        try { fs.unlinkSync(full); } catch {}
      }
      continue;
    }
    if (!stamped && !ocr) continue;
    try {
      const st = fs.statSync(full);
      if (now - st.mtimeMs > (ocr ? 10 * 60 * 1000 : 60 * 1000)) fs.unlinkSync(full);
    } catch {}
  }
}
/* sips is one machine-wide rasterizer. Pet clicks and wallpaper pushes both
 * call this; a queue keeps those jobs from overlapping. */
const rasterJobs = [];
let rasterBusy = false;
function rasterizeSVG(svg, outPng, W, H, cb) {
  rasterJobs.push({ svg, outPng, W, H, cb });
  pumpRaster();
}
function pumpRaster() {
  if (rasterBusy) return;
  const job = rasterJobs.shift();
  if (!job) return;
  rasterBusy = true;
  rasterizeSVGNow(job.svg, job.outPng, job.W, job.H, (err, png) => {
    rasterBusy = false;
    try { if (job.cb) job.cb(err, png); } catch {}
    pumpRaster();
  });
}
function placeRaster(from, outPng) {
  try {
    // Keep the destination inode. Replacing the file (rename / atomic write)
    // makes macOS treat the next desktop set as a brand-new picture.
    wallpaperFiles.writeBufferInPlace(fs, outPng, fs.readFileSync(from));
  } catch (err) { return err; }
  try { fs.unlinkSync(from); } catch { /* temp already gone */ }
  return null;
}
function rasterizeSVGNow(svg, outPng, W, H, cb) {
  const tag = Date.now() + '_' + Math.floor(Math.random() * 1e6);
  const tmpSvg = path.join(os.tmpdir(), 'dw_' + tag + '.svg');
  fs.writeFileSync(tmpSvg, svg);
  // sips rasterizes SVG -> PNG at the SVG's own dimensions (macOS built-in).
  // (qlmanage would letterbox to a square thumbnail, so we don't use it.)
  const tmpPng = path.join(os.tmpdir(), 'dw_' + tag + '.png');
  const finish = (err, png) => {
    forgetTemp(tmpSvg);
    try { fs.unlinkSync(tmpPng); } catch {}
    cb(err, png);
  };
  execFile('sips', ['-s', 'format', 'png', tmpSvg, '--out', tmpPng], { timeout: 20000 }, (err) => {
    if (err || !fs.existsSync(tmpPng)) {
      // fallback: try qlmanage
      return execFile('qlmanage', ['-t', '-s', String(W), '-o', os.tmpdir(), tmpSvg], { timeout: 20000 }, (e2) => {
        const produced = path.join(os.tmpdir(), 'dw_' + tag + '.svg.png');
        if (e2 || !fs.existsSync(produced)) return finish(new Error('rasterize failed'), null);
        const placeErr = placeRaster(produced, outPng);
        forgetTemp(produced);
        if (placeErr) return finish(placeErr, null);
        finish(null, outPng);
      });
    }
    const placeErr = placeRaster(tmpPng, outPng);
    if (placeErr) return finish(placeErr, null);
    finish(null, outPng);
  });
}

module.exports = {
  forgetTemp,
  sweepRasterTemps,
  rasterizeSVG,
  esc,
  buildSVG,
  PET_UI_THEMES,
  PET_FOOTER_H,
  PET_BTN,
  PET_FRAME,
  PET_RESIZE,
  MIN_PET_W,
  MIN_PET_H,
  MAX_PET,
  PET_SKINS,
  petMode,
  petScale,
  petSkin,
  buildPetSVG,
  charWidth,
  measureText,
  fitFont,
  truncate,
  wrapText,
  CARD_PNG,
  PET_QUIZ_W,
  PET_QUIZ_H,
  QUIZ_CARD_MAX_H,
  QUIZ_BTN_TOP,
  QUIZ_BTN_BOTTOM,
  QUIZ_BTN_GAP,
  QUIZ_BTN_SKIP_X0,
  QUIZ_BTN_SKIP_X1,
  QUIZ_BTN_SENT_X0,
  QUIZ_BTN_SENT_X1,
  SPEAK_CARD_W,
  ANSWER_CARD_W,
  ANSWER_CARD_H,
  buildAnswerSVG,
  buildSpeakSVG,
  speakCardPosition,
  buildStatusBubbleSVG,
  buildQuizSVG,
};
