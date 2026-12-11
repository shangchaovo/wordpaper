#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const jxa = require(path.join(ROOT, 'lib/companion/jxa-templates.js'));
const svgRender = require(path.join(ROOT, 'lib/companion/svg-render.js'));
const secHttp = require(path.join(ROOT, 'lib/companion/security-http.js'));
const sharedPresets = require(path.join(ROOT, 'js/shared-presets.js'));
const patrickShortcuts = require(path.join(ROOT, 'js/patrick-shortcuts.js'));

function assertValidJs(code, name) {
  assert.equal(typeof code, 'string', name + ' must return a string');
  assert.ok(code.trim().length > 20, name + ' must return non-empty script');
  new vm.Script(code, { filename: name + '.jxa.js' });
  // Also validate Function constructor parse for non-strict JXA top-level compatibility
  new Function(code);
}

// 1. Validate companion.js line reduction target (<5800 lines)
const compLines = fs.readFileSync(path.join(ROOT, 'companion.js'), 'utf8').split('\n').length;
assert.ok(compLines < 5800, `companion.js must stay under 5800 lines after modularization, got ${compLines}`);

// 2. Validate ALL JXA generators produce syntactically valid JavaScript
const patrickMeta = {
  cell: { w: 192, h: 208, cols: 6, rows: 4 },
  frame: { idle0: 0, idle1: 1, blink: 2, lookL: 3, lookR: 4, wave0: 5, wave1: 6, happy0: 7, happy1: 8, sleep0: 9, sleep1: 10, walk0: 11, walk1: 12, walk2: 13, walk3: 14, jump0: 15, jump1: 16, think0: 17, think1: 18, sad0: 19, sad1: 20 },
  W: 190, H: 206, port: 18771, ownerPid: 99999,
  frameNames: { idle0: 0 },
  sheetPath: '/tmp/sheet.png', sheetFlipPath: '/tmp/sheet_flip.png',
  posFile: '/tmp/pos.json', closeFile: '/tmp/closed', idleFile: '/tmp/idle.json',
  idleMasksPath: '', idleSadMs: 300000, idleAngryMs: 900000,
  sadLines: ['miss you'], angryLines: ['study now'], actionCombos: [],
  words: [{ word: 'lucid', phonetic: '/luːsɪd/', meaning: '清晰的' }],
  statusUrl: 'http://127.0.0.1:18771/pet-word-status.json',
  statusBubblePng: '/tmp/bubble.png',
  speakUrl: 'http://127.0.0.1:18771/pet-speak.php',
  speakShownUrl: 'http://127.0.0.1:18771/pet-speak-shown.php',
  speakFinishedUrl: 'http://127.0.0.1:18771/pet-speak-finished.php',
  morphUrl: 'http://127.0.0.1:18771/pet-mode.php?mode=card',
  quizPng: '/tmp/quiz.png', quizW: 300, quizH: 296,
  quizBtnTop: 232, quizBtnBottom: 264, quizBtnSkipX1: 145,
  speakPng: '/tmp/speak.png', answerPng: '/tmp/answer.png', answerW: 320, answerH: 150,
  keys: ['lucid|清晰的'], roam: true, dark: false, exampleLines: [],
  shortcuts: patrickShortcuts.normalize(null),
};

assertValidJs(jxa.buildPatrickJXA(patrickMeta, { root: ROOT }), 'buildPatrickJXA-light');
assertValidJs(jxa.buildPatrickJXA({ ...patrickMeta, dark: true }, { root: ROOT }), 'buildPatrickJXA-dark');

const petMeta = {
  btn: svgRender.PET_BTN, frame: svgRender.PET_FRAME, footerH: svgRender.PET_FOOTER_H,
  rsz: svgRender.PET_RESIZE, minW: svgRender.MIN_PET_W, minH: svgRender.MIN_PET_H, max: svgRender.MAX_PET,
  port: 18771, count: 1, wordKeys: ['lucid|清晰的'], dark: false,
  morphUrl: 'http://127.0.0.1:18771/pet-mode.php?mode=patrick',
};
assertValidJs(jxa.buildPetJXA(320, 400, petMeta, 'dissolve-pop'), 'buildPetJXA-light');
assertValidJs(jxa.buildCardPetJXA(360, 440, { ...petMeta, dark: true }, 'instant'), 'buildCardPetJXA-dark');

assertValidJs(jxa.buildChatWindowJXA({ port: 18771, ownerPid: 99999, posFile: '/tmp/chat.json', dark: false, anchor: null }), 'buildChatWindowJXA-light');
assertValidJs(jxa.buildChatWindowJXA({ port: 18771, ownerPid: 99999, posFile: '/tmp/chat.json', dark: true, anchor: { x: 200, y: 120, w: 190, h: 206 } }), 'buildChatWindowJXA-anchored');

assertValidJs(jxa.buildSentenceWindowJXA({ port: 18771, ownerPid: 99999, posFile: '/tmp/sent.json', anchor: null }), 'buildSentenceWindowJXA');
assertValidJs(jxa.TIS_JXA, 'TIS_JXA');

assertValidJs(jxa.buildLiveWallpaperJXA({ port: 18771, ownerPid: '99999' }), 'buildLiveWallpaperJXA');
assertValidJs(jxa.buildDesktopLiveWallpaperJXA({ port: 18771, ownerPid: '99999' }), 'buildDesktopLiveWallpaperJXA');
assertValidJs(jxa.buildHotkeyJXA([{ keyCode: 45, mask: 3, dir: 1 }, { keyCode: 35, mask: 3, dir: -1 }], 18771), 'buildHotkeyJXA');
assertValidJs(jxa.buildMenuBarJXA(18771, 99999), 'buildMenuBarJXA');
assertValidJs(jxa.buildMenubarJXA(18771, 99999), 'buildMenubarJXA');
assertValidJs(jxa.READ_WALLPAPER_JXA, 'READ_WALLPAPER_JXA');
assertValidJs(jxa.SET_WALLPAPER_JXA, 'SET_WALLPAPER_JXA');
assertValidJs(jxa.OCR_JXA, 'OCR_JXA');

// 3. Smoke-test svg-render.js exported generators
const sampleWord = { word: 'serendipity', phonetic: '/ˌserənˈdɪpəti/', pos: 'n.', meaning: '意外发现珍奇事物的本领' };
const wpSvg = svgRender.buildSVG({
  width: 1920, height: 1080, layout: 'group', theme: sharedPresets.THEMES.pearl,
  words: [sampleWord], reminders: [{ text: '复习词汇', time: '20:00' }],
  settings: { fontStyle: 'heiti', density: 'normal' }, dateStr: '2026-12-10',
}, { svgFontStacks: sharedPresets.SVG_FONT_STACKS });
assert.ok(wpSvg.startsWith('<svg') && wpSvg.includes('serendipity') && wpSvg.endsWith('</svg>'));

const petSvg = svgRender.buildPetSVG([sampleWord], [{ text: '提醒', time: '09:00' }], 'darkliquid', 340, 420, { deck: { index: 0, pages: [] } });
assert.ok(petSvg.startsWith('<svg') && petSvg.includes('serendipity') && petSvg.endsWith('</svg>'));

const quizRes = svgRender.buildQuizSVG(sampleWord, [
  { text: '意外发现珍奇事物的本领', correct: true },
  { text: '坚持不懈', correct: false },
  { text: '短暂易逝', correct: false },
  { text: '含糊不清', correct: false },
], true);
assert.ok(quizRes.svg.startsWith('<svg') && quizRes.svg.includes('serendipity') && quizRes.geom && quizRes.w === svgRender.PET_QUIZ_W);

const speakRes = svgRender.buildSpeakSVG(sampleWord, { sentence: 'Finding that book was pure serendipity.', translation: '找到那本书纯属巧合。' }, false);
assert.ok(speakRes.svg.startsWith('<svg') && speakRes.svg.includes('serendipity'));

const ansSvg = svgRender.buildAnswerSVG(sampleWord.word, '意外发现', true);
assert.ok(ansSvg.startsWith('<svg') && ansSvg.includes('serendipity'));

const bubbleRes = svgRender.buildStatusBubbleSVG([{ word: 'serendipity', kind: 'due', stage: 1 }], false);
assert.ok(typeof bubbleRes === 'string' && bubbleRes.startsWith('<svg') && bubbleRes.endsWith('</svg>'));

// 4. Smoke-test security-http.js exported helpers
const sec = secHttp.createSecurityHttp({
  getListenPort: () => '18771',
  getWebOrigin: () => 'http://localhost:8770',
  getServerBase: () => 'http://127.0.0.1:8770',
});
assert.equal(sec.validCompanionHost('127.0.0.1:18771'), true);
assert.equal(sec.validCompanionHost('evil.example:18771'), false);
assert.equal(sec.isAllowedOrigin('http://localhost:8770'), true);
assert.equal(sec.isAllowedOrigin('https://evil.example'), false);
assert.equal(sec.trustedLocalMutation({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-wordpaper-local': '1' } }), true);
assert.equal(sec.trustedLocalMutation({ socket: { remoteAddress: '127.0.0.1' }, headers: { origin: 'https://evil.example' } }), false);
assert.equal(sec.trustedModelRequest({ method: 'GET', socket: { remoteAddress: '127.0.0.1' }, headers: {} }), true);
assert.equal(sec.trustedModelRequest({ method: 'POST', socket: { remoteAddress: '127.0.0.1' }, headers: {} }), false);

console.log(`PASS companion_jxa: all 14 JXA generators syntax-valid, 6 SVG builders valid, security-http verified, companion.js=${compLines} lines (<5800)`);
