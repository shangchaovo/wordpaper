/* shared-presets.js — Single source of truth for wallpaper THEMES, SIZES,
 * canvas/CSS FONT_STACKS, and SVG_FONT_STACKS.
 * UMD: attaches `window.SharedPresets` in browsers and exports in Node.js. */
(function (root) {
  'use strict';

  const SIZES = {
    'desktop-1920x1080': { w: 1920, h: 1080, label: '电脑 · 1920×1080' },
    'desktop-2560x1440': { w: 2560, h: 1440, label: '电脑 · 2560×1440 (2K)' },
    'desktop-3840x2160': { w: 3840, h: 2160, label: '电脑 · 3840×2160 (4K)' },
    'custom':            { w: 1920, h: 1080, label: '自定义尺寸' },
  };

  // Authoritative wallpaper palettes (aligned with js/app.js & render.js).
  const THEMES = {
    cream:      { name: '奶油', bg: '#fff6ea', bg2: '#ffe9d0', ink: '#4a3b2e', sub: '#a68e75', accent: '#ff9d5c', accentSoft: '#ffe0c2', line: 'rgba(74,59,46,0.10)', patternInk: '#eec9a3', blob: true },
    mint:       { name: '薄荷', bg: '#effcf4', bg2: '#dcf6e6', ink: '#1f4536', sub: '#74a08c', accent: '#41c189', accentSoft: '#cdf0de', line: 'rgba(31,69,54,0.10)', patternInk: '#abe3c6', blob: true },
    sky:        { name: '天空', bg: '#eef7fe', bg2: '#dcedfc', ink: '#1e3a52', sub: '#7490a8', accent: '#4f9fe0', accentSoft: '#cfe7fa', line: 'rgba(30,58,82,0.10)', patternInk: '#b0d6f0', blob: true },
    sakura:     { name: '樱花', bg: '#fff1f5', bg2: '#fde3ea', ink: '#57222f', sub: '#ae7d8b', accent: '#f1789b', accentSoft: '#fad3de', line: 'rgba(87,34,47,0.10)', patternInk: '#f3b6c7', blob: true },
    liquid:     { name: '玻璃', bg: '#f8fbff', bg2: '#dce7f0', ink: '#223242', sub: '#6a7f92', accent: '#7299b8', accentSoft: '#dbe8f2', line: 'rgba(53,79,101,0.12)', patternInk: '#bfd2e0', blob: false, liquid: true },
    pearl:      { name: '珍珠', bg: '#ffffff', bg2: '#f1f1f4', ink: '#2b2b30', sub: '#9a9aa2', accent: '#8e8e93', accentSoft: '#ececf0', line: 'rgba(43,43,48,0.10)', patternInk: '#d6d6db', blob: false, liquid: true },
    night:      { name: '夜空', bg: '#151a2e', bg2: '#1f2745', ink: '#eef1f8', sub: '#8b95b3', accent: '#7aa2f7', accentSoft: '#2a3358', line: 'rgba(238,241,248,0.14)', patternInk: '#3a4670', blob: true },
    forest:     { name: '森林', bg: '#12211c', bg2: '#1c332a', ink: '#e8f0ea', sub: '#8fae9f', accent: '#5ec99a', accentSoft: '#234534', line: 'rgba(232,240,234,0.12)', patternInk: '#2e5040', blob: true },
    darkliquid: { name: '墨璃', bg: '#0b0e17', bg2: '#131a2c', ink: '#f2f5fc', sub: '#93a0bd', accent: '#7aa2f7', accentSoft: 'rgba(122,162,247,0.16)', line: 'rgba(242,245,252,0.16)', patternInk: '#2c3a5e', blob: false, liquid: true, dark: true },
  };

  // Local system font stacks for Canvas 2D / CSS (no web fonts).
  const FONT_STACKS = {
    hei:   '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",-apple-system,Segoe UI,Arial,sans-serif',
    song:  '"Songti SC","STSong","SimSun","Noto Serif CJK SC","Source Han Serif SC",serif',
    kai:   '"Kaiti SC","STKaiti","KaiTi","楷体",cursive',
    yuan:  '"Yuanti SC","YouYuan","幼圆","PingFang SC","Microsoft YaHei",sans-serif',
    heiti: '"Heiti SC","STHeiti","SimHei","黑体","PingFang SC",sans-serif',
  };

  // Unquoted font stacks safe for inline SVG font-family="..." attributes in companion.js.
  const SVG_FONT_STACKS = {
    hei:   'PingFang SC, Hiragino Sans GB, Microsoft YaHei, Helvetica Neue, sans-serif',
    song:  'Songti SC, STSong, Noto Serif CJK SC, Georgia, serif',
    kai:   'Kaiti SC, STKaiti, KaiTi, BiauKai, serif',
    yuan:  'Yuanti SC, YouYuan, 幼圆, PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif',
    heiti: 'Heiti SC, STHeiti, SimHei, 黑体, PingFang SC, sans-serif',
  };

  const api = { SIZES, THEMES, FONT_STACKS, SVG_FONT_STACKS };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SharedPresets = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
