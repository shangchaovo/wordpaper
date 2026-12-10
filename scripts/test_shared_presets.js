#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const presetsPath = path.join(ROOT, 'js', 'shared-presets.js');
const shared = require(presetsPath);

// 1. UMD export shape in Node
assert.ok(shared && typeof shared === 'object', 'SharedPresets must export an object');
for (const key of ['SIZES', 'THEMES', 'FONT_STACKS', 'SVG_FONT_STACKS']) {
  assert.ok(shared[key] && typeof shared[key] === 'object', `SharedPresets.${key} must exist`);
}

// 2. UMD browser global loading via vm
const browserSandbox = { window: {}, globalThis: null };
browserSandbox.globalThis = browserSandbox;
vm.runInNewContext(fs.readFileSync(presetsPath, 'utf8'), browserSandbox, { filename: 'shared-presets.js' });
assert.deepEqual(JSON.parse(JSON.stringify(browserSandbox.SharedPresets)), shared, 'browser global SharedPresets must match Node exports');

// 3. Authoritative THEMES (including pearl.liquid === true and darkliquid.dark === true)
const expectedThemes = ['cream', 'mint', 'sky', 'sakura', 'liquid', 'pearl', 'night', 'forest', 'darkliquid'];
assert.deepEqual(Object.keys(shared.THEMES), expectedThemes, 'THEMES keys must match authoritative set');
assert.equal(shared.THEMES.pearl.liquid, true, 'pearl theme must have liquid: true');
assert.equal(shared.THEMES.pearl.bg2, '#f1f1f4', 'pearl.bg2 must match authoritative palette');
assert.equal(shared.THEMES.pearl.accentSoft, '#ececf0', 'pearl.accentSoft must match authoritative palette');
assert.equal(shared.THEMES.pearl.patternInk, '#d6d6db', 'pearl.patternInk must match authoritative palette');
assert.equal(shared.THEMES.liquid.liquid, true, 'liquid theme must have liquid: true');
assert.equal(shared.THEMES.darkliquid.liquid, true, 'darkliquid theme must have liquid: true');
assert.equal(shared.THEMES.darkliquid.dark, true, 'darkliquid theme must have dark: true');

// 4. FONT_STACKS and SVG_FONT_STACKS parity (including heiti!)
const expectedFonts = ['hei', 'song', 'kai', 'yuan', 'heiti'];
assert.deepEqual(Object.keys(shared.FONT_STACKS), expectedFonts, 'FONT_STACKS must cover all 5 system font styles');
assert.deepEqual(Object.keys(shared.SVG_FONT_STACKS), expectedFonts, 'SVG_FONT_STACKS must cover all 5 system font styles including heiti');
for (const k of expectedFonts) {
  assert.ok(!shared.SVG_FONT_STACKS[k].includes('"'), `SVG_FONT_STACKS.${k} must not contain double quotes`);
}

// 5. SIZES structure
assert.deepEqual(Object.keys(shared.SIZES), ['desktop-1920x1080', 'desktop-2560x1440', 'desktop-3840x2160', 'custom']);
for (const [id, sz] of Object.entries(shared.SIZES)) {
  assert.ok(Number.isInteger(sz.w) && sz.w > 0 && Number.isInteger(sz.h) && sz.h > 0 && typeof sz.label === 'string', `invalid size ${id}`);
}

// 6. index.html loads shared-presets.js before render.js and app.js
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const iShared = indexHtml.indexOf('js/shared-presets.js');
const iRender = indexHtml.indexOf('js/render.js');
const iApp = indexHtml.indexOf('js/app.js');
assert.ok(iShared > 0 && iRender > iShared && iApp > iRender, 'index.html must load shared-presets.js before render.js and app.js');

// 7. js/render.js and js/app.js consume SharedPresets without duplicating THEMES / escapeHtml
const appSrc = fs.readFileSync(path.join(ROOT, 'js', 'app.js'), 'utf8');
const renderSrc = fs.readFileSync(path.join(ROOT, 'js', 'render.js'), 'utf8');
assert.ok(appSrc.includes('window.SharedPresets'), 'js/app.js must consume window.SharedPresets');
assert.ok(!/const\s+THEMES\s*=\s*\{/.test(appSrc), 'js/app.js must not duplicate THEMES literal');
assert.ok(!/const\s+SIZES\s*=\s*\{/.test(appSrc), 'js/app.js must not duplicate SIZES literal');
assert.equal((appSrc.match(/function\s+escapeHtml\b/gi) || []).length, 1, 'js/app.js must have exactly one escapeHTML implementation');
assert.ok(!/\bescapeHtml\s*\(/.test(appSrc), 'js/app.js must not call legacy camelCase escapeHtml()');
assert.ok(renderSrc.includes('SharedPresets'), 'js/render.js must read FONT_STACKS from SharedPresets');

// 8. companion.js consumes js/shared-presets.js and lib/payload-manifest.json
const compSrc = fs.readFileSync(path.join(ROOT, 'companion.js'), 'utf8');
assert.ok(compSrc.includes("shared-presets.js"), 'companion.js must require js/shared-presets.js');
assert.ok(compSrc.includes("payload-manifest.json"), 'companion.js must read rootHtmlPages from lib/payload-manifest.json');
assert.ok(!compSrc.includes("bg2: '#fafafc'"), 'companion.js must not retain drifted pearl palette');
assert.ok(compSrc.includes('heiti:'), 'companion.js fallback SVG_FONT_STACKS must include heiti');

// Execute companion.js preset section in a sandbox with real require to confirm runtime parity
const compPresetSnippet = compSrc.slice(compSrc.indexOf('let SHARED_PRESETS'), compSrc.indexOf('function esc(s)'));
const compSandbox = { require, path, __dirname: ROOT, CFG: { size: 'desktop-1920x1080', fontStyle: 'heiti' } };
vm.runInNewContext(compPresetSnippet + '; this._out = { SIZES, SVG_FONT_STACKS, THEMES };', compSandbox);
assert.deepEqual(JSON.parse(JSON.stringify(compSandbox._out.THEMES)), shared.THEMES, 'companion.js runtime THEMES must equal SharedPresets.THEMES');
assert.deepEqual(JSON.parse(JSON.stringify(compSandbox._out.SVG_FONT_STACKS)), shared.SVG_FONT_STACKS, 'companion.js runtime SVG_FONT_STACKS must equal SharedPresets.SVG_FONT_STACKS');
assert.deepEqual(Array.from(compSandbox._out.SIZES['desktop-3840x2160']), [3840, 2160], 'companion.js runtime SIZES must derive [w, h] pairs');

console.log('PASS shared-presets: UMD parity, THEMES/pearl/FONT_STACKS/heiti/SIZES single source of truth, app.js escapeHTML dedup, companion.js manifest fallback');
