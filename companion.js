#!/usr/bin/env node
/* companion.js — WordPaper · 桌面伴侣 (zero dependencies, macOS).
 *
 * Double-click or `node companion.js` and you get, all on localhost:
 *   1. The wallpaper website itself (so OCR + "set wallpaper" buttons work).
 *   2. A scheduler that renders today's wallpaper onto one stable PNG and sets
 *      it as the macOS desktop. Later refreshes overwrite that file in place
 *      so 系统设置 → 墙纸 → 你的照片 does not gain a card per refresh.
 *   3. An always-on-top floating "pet" mini-window showing today's word/reminders.
 *
 * No npm install, no packages. Uses only Node's stdlib + macOS built-ins
 * (osascript/System Events, Apple Vision OCR via JXA, and a native floating
 * window through the `osascript`-driven WebKit bridge). Safe to copy to any Mac.
 *
 * Config: companion-config.json (auto-created on first run).
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const wallpaperFiles = require('./lib/wallpaper_files');
const learningActivity = require('./js/learning-activity');
const srsPolicy = require('./js/srs-policy');
const reviewPolicyStore = require('./lib/review-policy-store');
const svgRender = require('./lib/companion/svg-render');
const jxaTemplates = require('./lib/companion/jxa-templates');
const { createSecurityHttp } = require('./lib/companion/security-http');
const patrickReminders = require('./lib/patrick-reminders');
const novelStoreMod = require('./lib/media/novel-store');

const ROOT = __dirname;
const DEFAULT_PORT = 8771;
const isMac = process.platform === 'darwin';
const RUNTIME_ROOT = path.resolve(process.env.WORDPAPER_COMPANION_DATA_DIR || (isMac
  ? path.join(os.homedir(), 'Library', 'Application Support', 'WordPaper', 'companion')
  : path.join(os.homedir(), '.wordpaper', 'companion')));
fs.mkdirSync(RUNTIME_ROOT, { recursive: true, mode: 0o700 });

/* Runtime state must survive code updates and moving/re-extracting the app.
 * Copy the old in-repository files once, but keep the originals for rollback. */
function migratedRuntimePath(name) {
  const target = path.join(RUNTIME_ROOT, name);
  const legacy = path.join(ROOT, name);
  if (!fs.existsSync(target) && fs.existsSync(legacy) && legacy !== target) {
    try { fs.copyFileSync(legacy, target, fs.constants.COPYFILE_EXCL); } catch {}
  }
  return target;
}

const CUSTOM_WORDS_PATH = process.env.WORDPAPER_CUSTOM_WORDS_PATH || migratedRuntimePath('custom-words.json');
const BG_PHOTO_PATH = path.join(RUNTIME_ROOT, 'bg-photo.jpg');
const PET_CLOSED_PATH = migratedRuntimePath('pet-closed');
const PET_POSITION_PATH = migratedRuntimePath('pet-position.json');

/* 独立版(App)检测与内置版本号:菜单栏「检查更新 / 一键更新 / 退出」的闸门。
 * APP_MODE = 进程确实长在某个 WordPaper.app bundle 里(开发目录跑时为 false)。 */
let BUNDLED_VERSION = '';
try { BUNDLED_VERSION = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim(); } catch {}
const APP_MODE = (() => {
  try {
    return fs.realpathSync(ROOT).includes('WordPaper.app')
      || Boolean(process.env.WORDPAPER_APP_BUNDLE && process.env.WORDPAPER_APP_BUNDLE.endsWith('.app'))
      || Boolean(process.env.WORDPAPER_BUNDLE_RESOURCES && process.env.WORDPAPER_BUNDLE_RESOURCES.includes('WordPaper.app'));
  } catch { return false; }
})();

/* ---------------- config ---------------- */
const CONFIG_PATH = process.env.WORDPAPER_CONFIG_PATH || migratedRuntimePath('companion-config.json');
function loadConfig() {
  const dflt = {
    port: DEFAULT_PORT,
    // which wallpaper to push to the real desktop
    autoSetWallpaper: true,
    // 开机自启总开关(桌面端, Wallpaper-Engine 式):登录服务拉起 server 后自动派生伴侣。
    // 改 false 后 companion 不再自动启动(无需动 launchd),手动「启用伴侣」仍可用。
    autoStart: true,
    intervalMinutes: 30,          // how often the real desktop wallpaper changes
    size: 'desktop-1920x1080',    // match your screen
    customW: 1920,
    customH: 1080,
    theme: 'cream',
    layout: 'group',              // 唯一版式(大字海报已移除);旧配置里的 'poster' 自动按 group 渲染
    // 版面位置(与网页端 anchorWords/offWords 同步;小词灵翻页/点词重渲壁纸时保持)
    anchorWords: 'center',        // 'top'|'center'|'bottom' 单词块锚点
    anchorReminders: 'bottom',    // 'top'|'center'|'bottom' 提醒块锚点
    offWords: { x: 0, y: 0 },     // 单词块分数偏移(相对 W/H)
    offReminders: { x: 0, y: 0 }, // 提醒块分数偏移
    library: 'ielts',
    wordsPerGroup: 6,
    bgPattern: 'soft',
    showPhonetic: true,
    fontStyle: 'yuan',
    fontScale: 1,
    fontWeight: 700,
    inkOverride: '',
    custom: { enabled: false, title: '', footer: '', pos: {} },
    bgImagePos: { x: 0, y: 0 },
    bgImageZoom: 1.14,
    showReminders: false,
    uiTheme: 'liquid',             // 'liquid' | 'darkliquid'（网页外观与小词灵同步）
    // floating pet window
    petEnabled: true,
    petMode: 'card',              // 'card' 词卡 | 'patrick' 派大星桌面漫游
    petRoam: true,                // 派大星是否自由走动(false = 原地待机)
    petRoamInterval: 11,          // 派大星平均每隔多少秒决定一次散步(3–60)
    quizIntervalSec: 300,         // 自主抽查间隔(秒,最小 60):派大星自己读库出题
    quizAutoStart: true,          // 是否开启"伴侣自主抽查"(不依赖浏览器)
    petCorner: 'top-right',       // 'top-right'|'top-left'|'bottom-right'|'bottom-left'
    petWordsPerPage: 6,           // 小词灵连续词槽；与壁纸每组数量相互独立
    petTransition: 'dissolve-pop', // 换词特效: dissolve(溶解)|pop(Q弹)|dissolve-pop|none
    petWallpaperSync: true,        // 壁纸/预览与小词灵当前页词同步（网页推送为准）
    reminders: [],                // optional: hard-code reminders for wallpaper
    // 换壁纸快捷键仍可选；小词灵本身点击词卡只记录记忆，不再换词。
    advanceByClick: true,
    hotkeyEnabled: false,         // global hotkey (needs Input Monitoring; off by default)
    hotkey: 'ctrl+alt+w',         // format: ctrl/alt/shift/cmd + '+' + a-z or 'space'
    hotkeyBack: 'ctrl+alt+shift+w', // back (undo last advance)
  };
  try {
    const c = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return Object.assign(dflt, c);
  } catch {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(dflt, null, 2));
    return dflt;
  }
}
const CFG = loadConfig();

/* ── 内测功能开关(管理员在网页「管理」卡片里设置,存 app_meta)──────────
 * 伴侣只读不写;数据库不存在/没有 node:sqlite 时全部按默认(开启)处理,
 * 保证独立版在没登录过的情况下也能正常跑。 */
let featureCache = { at: 0, flags: {} };
function featureFlags() {
  const now = Date.now();
  if (now - featureCache.at < 15000) return featureCache.flags;   // 15s 缓存
  featureCache.at = now;
  const flags = {};
  try {
    const dbPath = path.join(process.env.WORDPAPER_DATA_DIR || path.join(os.homedir(), '.wordpaper'), 'wordpaper.sqlite');
    if (process.env.WORDPAPER_TEST_MODE === '1' && !process.env.WORDPAPER_DATA_DIR) return flags;
    if (fs.existsSync(dbPath)) {
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const rows = db.prepare("SELECT key, value FROM app_meta WHERE key LIKE 'feature:%'").all();
        rows.forEach(r => { flags[String(r.key).slice(8)] = r.value === '1'; });
      } finally { try { db.close(); } catch {} }
    }
  } catch { /* 旧 Node 无 node:sqlite / 库被锁 → 用默认 */ }
  featureCache.flags = flags;
  return flags;
}
/* 未设置过 = 默认开启(内测功能默认可用,管理员显式关闭才停)。 */
function featureOn(key) {
  const flags = featureFlags();
  return Object.prototype.hasOwnProperty.call(flags, key) ? flags[key] === true : true;
}
if (process.env.WORDPAPER_WEB_ORIGIN && (!nativeAppPath() || process.env.WORDPAPER_NATIVE_UI === '1')) {
  try {
    const origin = new URL(process.env.WORDPAPER_WEB_ORIGIN);
    if (origin.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(origin.hostname)) CFG.webOrigin = origin.origin;
  } catch {}
}
const PET_UI_THEMES = new Set(['liquid', 'darkliquid']);
if (!PET_UI_THEMES.has(CFG.uiTheme)) CFG.uiTheme = 'liquid';
if (process.env.WORDPAPER_PORT) CFG.port = Math.max(1, Number(process.env.WORDPAPER_PORT) || DEFAULT_PORT);
if (process.env.WORDPAPER_TEST_MODE === '1') { CFG.autoSetWallpaper = false; CFG.petEnabled = false; CFG.hotkeyEnabled = false; }
function saveConfig() {
  const tmp = `${CONFIG_PATH}.tmp-${process.pid}`;
  try { fs.writeFileSync(tmp, JSON.stringify(CFG, null, 2)); fs.renameSync(tmp, CONFIG_PATH); return true; }
  catch { try { fs.unlinkSync(tmp); } catch {} return false; }
}

/* Manual-advance state: each "next" (pet click or global hotkey) bumps the
 * counter, which is mixed into the pick seed so the wallpaper + pet jump to a
 * new word group right away (the auto interval still rotates by bucket). */
const STATE_PATH = process.env.WORDPAPER_STATE_PATH || migratedRuntimePath('companion-state.json');
const STATE_DEFAULTS = { bump: 0, petMemoryEvents: [], petMemorySeq: 0, petMemoryStreamId: '', petLearnedByLibrary: {}, petDecksByLibrary: {}, petKnownByLibrary: {}, petWordEpoch: 0, wallpaperCachePath: '', patrickSize: null, sentenceNotes: [], sentenceNoteSeq: 0 };
let state = Object.assign({}, STATE_DEFAULTS);
try { state = Object.assign({}, STATE_DEFAULTS, JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'))); } catch {}
if (!Array.isArray(state.petMemoryEvents)) state.petMemoryEvents = [];
if (!state.petLearnedByLibrary || typeof state.petLearnedByLibrary !== 'object') state.petLearnedByLibrary = {};
if (!state.petDecksByLibrary || typeof state.petDecksByLibrary !== 'object') state.petDecksByLibrary = {};
if (!state.petKnownByLibrary || typeof state.petKnownByLibrary !== 'object') state.petKnownByLibrary = {};
state.petWordEpoch = Math.max(0, Number(state.petWordEpoch) || 0);
if (!Array.isArray(state.sentenceNotes)) state.sentenceNotes = [];
state.sentenceNoteSeq = Math.max(0, Number(state.sentenceNoteSeq) || 0);
if (typeof state.wallpaperCachePath !== 'string') state.wallpaperCachePath = '';
function makeStreamId() { return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`; }
if (!state.petMemoryStreamId) state.petMemoryStreamId = makeStreamId();
function saveState() {
  const tmp = `${STATE_PATH}.tmp-${process.pid}`;
  try { fs.writeFileSync(tmp, JSON.stringify(state)); fs.renameSync(tmp, STATE_PATH); }
  catch { try { fs.unlinkSync(tmp); } catch {} }
}
// 移除 PushPlus 后立即丢弃遗留的通知凭据，避免继续保存在本机状态中。
let migratedState = false;
if (state.notification) { delete state.notification; migratedState = true; }
function petWordKey(word) { return String((word && word.word) || '') + '|' + String((word && word.meaning) || ''); }
/* 词义带词根词性(记忆本里存的 meaning 常已含 'v. ')——拼接时避免 'v. v. …' 重复。 */
function withPos(word) {
  const meaning = String((word && word.meaning) || '');
  const pos = String((word && word.pos) || '');
  if (!pos) return meaning;
  const bare = pos.replace(/\.\s*$/, '').trim();       // 'v.' → 'v'
  if (meaning.startsWith(pos) || meaning.startsWith(bare + '.')) return meaning;
  return pos + ' ' + meaning;
}
function screeningKey(word) { return String((word && word.word) || '') + '\u0000' + String((word && word.phonetic) || ''); }

// 迁移旧版全局状态到按词库隔离的结构；历史事件/排期中有完整 word 时可恢复快照。
if (state.petGroup && state.petGroup.library) { state.petDecksByLibrary[state.petGroup.library] = { library: state.petGroup.library, index: 0, drawSeq: Number(state.petGroup.round) || 1, pages: [state.petGroup] }; migratedState = true; }
Object.keys(state.petGroupsByLibrary || {}).forEach(library => {
  if (!state.petDecksByLibrary[library]) state.petDecksByLibrary[library] = { library, index: 0, drawSeq: Number(state.petGroupsByLibrary[library].round) || 1, pages: [state.petGroupsByLibrary[library]] };
  migratedState = true;
});
const legacyWords = {};
(state.petMemoryEvents || []).forEach(event => { if (event && event.word) legacyWords[petWordKey(event.word)] = { word: event.word, at: event.at || Date.now() }; });
Object.keys(state.petReviewSchedule || {}).forEach(key => {
  const item = state.petReviewSchedule[key]; if (item && item.word) legacyWords[key] = { word: item.word, at: item.learnedAt || item.lastSeenAt || Date.now() };
});
Object.keys(state.petRemembered || {}).forEach(key => {
  const record = legacyWords[key]; if (!record) return;
  const lib = ((state.petMemoryEvents || []).find(event => event && event.word && petWordKey(event.word) === key) || {}).library || CFG.library;
  if (!state.petLearnedByLibrary[lib]) state.petLearnedByLibrary[lib] = {};
  if (!state.petLearnedByLibrary[lib][key]) state.petLearnedByLibrary[lib][key] = record;
  migratedState = true;
});
if ('petGroup' in state) { delete state.petGroup; migratedState = true; }
if ('petGroupsByLibrary' in state) { delete state.petGroupsByLibrary; migratedState = true; }
if ('petRemembered' in state) { delete state.petRemembered; migratedState = true; }
if ('petReviewSchedule' in state) { delete state.petReviewSchedule; migratedState = true; }
if (migratedState) saveState();

function learnedFor(library) {
  if (!state.petLearnedByLibrary[library]) state.petLearnedByLibrary[library] = {};
  return state.petLearnedByLibrary[library];
}
function knownFor(library) { return new Set(Array.isArray(state.petKnownByLibrary[library]) ? state.petKnownByLibrary[library] : []); }
function uniquePetWords(list) {
  const seen = new Set(), out = [];
  (list || []).forEach(word => { const key = petWordKey(word); if (key && !seen.has(key)) { seen.add(key); out.push(word); } });
  return out;
}
// 壁纸数量与小词灵词槽解耦：壁纸可以显示任意数量，小词灵始终维护连续的
// 6 个学习位置（除非整个候选词库只剩不到 6 个），点击一词就补回一词。
function petSlotCount() {
  const requested = Math.max(1, Math.min(36, Number(CFG.petWordsPerPage) || 6));
  return requested > 1 && requested % 2 ? Math.min(36, requested + 1) : requested;
}

/* 小词灵采用可翻页的连续首轮队列：点掉一词就补一词；上一页/下一页只切换
 * 尚未完成首轮的词，不会推进艾宾浩斯阶段。 */
function availablePetWords(library) {
  const learned = learnedFor(library), known = knownFor(library);
  return uniquePetWords(loadWords(library)).filter(word => !learned[petWordKey(word)] && !known.has(screeningKey(word)));
}
function deckFor(library) {
  let deck = state.petDecksByLibrary[library];
  if (!deck || !Array.isArray(deck.pages)) deck = state.petDecksByLibrary[library] = { library, index: 0, drawSeq: 0, pages: [] };
  deck.library = library;
  deck.index = Math.max(0, Math.min(Number(deck.index) || 0, Math.max(0, deck.pages.length - 1)));
  deck.drawSeq = Math.max(0, Number(deck.drawSeq) || 0);
  return deck;
}
function drawPetWords(library, deck, count, excluded) {
  const candidates = availablePetWords(library).filter(word => !excluded.has(petWordKey(word)));
  if (!candidates.length || count <= 0) return [];
  deck.drawSeq += 1;
  return pickForDate(candidates, count, `pet-deck:${dateKey(new Date())}:${deck.drawSeq}`, 'random');
}
function refillPetPage(library, deck, page) {
  const learned = learnedFor(library), known = knownFor(library), count = petSlotCount();
  const availableKeys = new Set(uniquePetWords(loadWords(library)).map(petWordKey));
  page.words = uniquePetWords(page.words).filter(word => availableKeys.has(petWordKey(word)) && !learned[petWordKey(word)] && !known.has(screeningKey(word)));
  const current = new Set(page.words.map(petWordKey));
  const acrossPages = new Set();
  deck.pages.forEach(other => (other.words || []).forEach(word => acrossPages.add(petWordKey(word))));
  let added = drawPetWords(library, deck, count - page.words.length, acrossPages);
  if (added.length < count - page.words.length) {
    added = added.concat(drawPetWords(library, deck, count - page.words.length - added.length, new Set([...current, ...added.map(petWordKey)])));
  }
  page.words = uniquePetWords(page.words.concat(added)).slice(0, count);
  page.exhausted = page.words.length === 0 && availablePetWords(library).length === 0;
  return page;
}
function newPetPage(library, deck, excludeAllPages) {
  const excluded = new Set();
  if (excludeAllPages) deck.pages.forEach(page => (page.words || []).forEach(word => excluded.add(petWordKey(word))));
  const count = petSlotCount();
  let words = drawPetWords(library, deck, count, excluded);
  if (!words.length) words = drawPetWords(library, deck, count, new Set());
  return { library, id: `${Date.now().toString(36)}-${deck.drawSeq}`, words, exhausted: words.length === 0 };
}
function ensurePetDeck(library) {
  const lib = library || CFG.library, deck = deckFor(lib);
  if (!deck.pages.length) deck.pages.push(newPetPage(lib, deck, false));
  deck.index = Math.max(0, Math.min(deck.index, deck.pages.length - 1));
  refillPetPage(lib, deck, deck.pages[deck.index]);
  saveState();
  return deck;
}
function currentPetPage(library) { const deck = ensurePetDeck(library); return deck.pages[deck.index]; }
function petFirstPassWords() { return currentPetPage(CFG.library).words.slice(); }
/* 小词灵当前页词的「代际」计数器：点词/翻页/补位导致当前页词变化就 +1。网页按
 * epoch 轮询比对，发现变化就拉取当前页词对齐预览；这是翻页（不产生记忆事件）
 * 也能被网页感知的关键。 */
function bumpPetWordEpoch() { state.petWordEpoch = Math.max(0, Number(state.petWordEpoch) || 0) + 1; scheduleStatusBubble(); }
function navigatePetPage(direction) {
  const library = CFG.library, deck = ensurePetDeck(library), dir = direction < 0 ? -1 : 1;
  if (dir < 0) deck.index = Math.max(0, deck.index - 1);
  else if (deck.index < deck.pages.length - 1) deck.index += 1;
  else {
    deck.pages.push(newPetPage(library, deck, true));
    deck.index = deck.pages.length - 1;
    if (deck.pages.length > 24) { deck.pages.shift(); deck.index -= 1; }
  }
  refillPetPage(library, deck, deck.pages[deck.index]);
  bumpPetWordEpoch();
  saveState();
  return { page: deck.index + 1, words: deck.pages[deck.index].words.length, exhausted: deck.pages[deck.index].exhausted };
}
function completePetFirstPass(word) {
  const library = CFG.library, deck = ensurePetDeck(library), page = deck.pages[deck.index], key = petWordKey(word), now = Date.now();
  const index = page.words.findIndex(item => petWordKey(item) === key);
  if (index < 0 || learnedFor(library)[key]) return { page, duplicate: true };
  learnedFor(library)[key] = { word, at: now };
  // 原位替换:只把被点槽位换成一个新词,其余词位置完全不动(用户要求:点哪个换哪个,
  // 旁边词不跟着变)。先抽一个候选,放进被点槽位;抽不到(词库见底)才退化为移除顺移。
  const inUse = new Set();
  deck.pages.forEach(p => (p.words || []).forEach(w => inUse.add(petWordKey(w))));
  const candidate = drawPetWords(library, deck, 1, inUse)[0];
  if (candidate) page.words[index] = candidate;
  else { page.words.splice(index, 1); refillPetPage(library, deck, page); }
  page.exhausted = page.words.length === 0 && availablePetWords(library).length === 0;
  state.petMemorySeq = Math.max(0, Number(state.petMemorySeq) || 0) + 1;
  const event = { id: state.petMemorySeq, at: now, library, word, action: 'learn', firstPass: true, page: deck.index + 1, refilled: Boolean(candidate) };
  persistLearningActivity(event);
  learnedFor(library)[key].userId = event.userId;
  learnedFor(library)[key].activityId = event.activityId;
  state.petMemoryEvents.push(event);
  state.petMemoryEvents = state.petMemoryEvents.slice(-160);
  bumpPetWordEpoch();
  saveState();
  return { page, deck, duplicate: false, event };
}
function learnedSnapshot() {
  const out = [];
  Object.keys(state.petLearnedByLibrary).forEach(library => {
    Object.keys(state.petLearnedByLibrary[library] || {}).forEach(key => {
      const record = state.petLearnedByLibrary[library][key];
      if (record && record.word) out.push({ library, word: record.word, at: record.at || 0, userId: record.userId, activityId: record.activityId,
        ...(record.mastered ? { action:'mastered', srsApplied:true } : {}) });
    });
  });
  return out;
}
function bumpDelta(d) {
  state.bump = (((state.bump + d) % 1000000) + 1000000) % 1000000;
  saveState();
}
function bumpNext() { bumpDelta(1); }
function bumpPrev() { bumpDelta(-1); }
/* Same seed for wallpaper & pet so both show the same group. When bump is 0 the
 * seed is byte-identical to the old behaviour, so first-run is unchanged. */
function todaySeed() {
  return dateKey(new Date()) + '#' + rotationBucket() + (state.bump ? '#bump' + state.bump : '');
}
/* Parse 'ctrl+alt+w'-style hotkey into { keyCode, mask, label }. */
const KEYCODES = { a:0,b:11,c:8,d:2,e:14,f:3,g:5,h:4,i:34,j:38,k:40,l:37,m:46,n:45,o:31,p:35,q:12,r:15,s:1,t:17,u:32,v:9,w:13,x:7,y:16,z:6, space:49 };
function parseHotkey(spec) {
  const parts = String(spec).split('+').map(s => s.trim().toLowerCase());
  const key = parts.pop();
  const keyCode = KEYCODES[key];
  if (keyCode == null) return null;
  let mask = 0;
  for (const p of parts) {
    if (p === 'ctrl' || p === 'control') mask |= 1;                 // control
    else if (p === 'alt' || p === 'option' || p === 'opt') mask |= 2; // option
    else if (p === 'shift') mask |= 4;                              // shift
    else if (p === 'cmd' || p === 'command' || p === 'meta') mask |= 8; // command
    else return null;
  }
  return { keyCode, mask, label: spec };
}

/* ---------------- word data ---------------- */
const wordsFileCache = new Map();
function readCachedWordsFile(filePath, mustBeArray) {
  try {
    const st = fs.statSync(filePath);
    const cached = wordsFileCache.get(filePath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.words;
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const words = mustBeArray ? (Array.isArray(parsed) ? parsed : []) : parsed;
    wordsFileCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, words });
    return words;
  } catch {
    wordsFileCache.delete(filePath);
    return [];
  }
}
function loadWords(library) {
  if (library === 'custom') return readCachedWordsFile(CUSTOM_WORDS_PATH, true);
  const f = path.join(ROOT, 'data', `words_${library}.json`);
  return readCachedWordsFile(f, false);
}

function saveCustomWords(words) {
  const clean = (Array.isArray(words) ? words : []).filter(word => word && typeof word === 'object' && String(word.word || '').trim()).slice(0, 10000).map(word => ({
    word: String(word.word || '').trim(), phonetic: String(word.phonetic || ''), pos: String(word.pos || ''),
    meaning: String(word.meaning || ''), example: String(word.example || ''),
  }));
  const tmp = `${CUSTOM_WORDS_PATH}.tmp-${process.pid}`;
  try { fs.writeFileSync(tmp, JSON.stringify(clean, null, 2)); fs.renameSync(tmp, CUSTOM_WORDS_PATH); return clean; }
  catch { try { fs.unlinkSync(tmp); } catch {} return null; }
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function dateKey(d) {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}
function pickForDate(list, count, dateStr, order) {
  if (!list || !list.length) return [];
  const n = Math.max(1, Math.min(count, list.length));
  const seed = hash(dateStr + '|' + order);
  if (order === 'random') {
    const rand = rng(seed);
    const idx = list.map((_, i) => i);
    for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
    return idx.slice(0, n).map(i => list[i]);
  }
  const dayIndex = Math.floor(new Date(dateStr + 'T00:00:00').getTime() / 86400000);
  const start = (dayIndex * n + (seed % 7)) % list.length;
  const out = [];
  for (let i = 0; i < n; i++) out.push(list[(start + i) % list.length]);
  return out;
}

let SHARED_PRESETS = null;
try { SHARED_PRESETS = require(path.join(__dirname, 'js', 'shared-presets.js')); } catch {}

const SIZES = SHARED_PRESETS && SHARED_PRESETS.SIZES
  ? Object.fromEntries(Object.entries(SHARED_PRESETS.SIZES).filter(([k]) => k !== 'custom').map(([k, v]) => [k, [v.w, v.h]]))
  : {
      'desktop-1920x1080': [1920, 1080],
      'desktop-2560x1440': [2560, 1440],
      'desktop-3840x2160': [3840, 2160],
    };

/* Build the settings object render.js expects, from config. */
function normOff(o) {
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return { x: num(o && o.x), y: num(o && o.y) };
}
function normAnchor(v, dflt) { return v === 'top' || v === 'bottom' ? v : (v === 'center' ? 'center' : dflt); }
const SVG_FONT_STACKS = (SHARED_PRESETS && SHARED_PRESETS.SVG_FONT_STACKS) || {
  hei:   'PingFang SC, Hiragino Sans GB, Microsoft YaHei, Helvetica Neue, sans-serif',
  song:  'Songti SC, STSong, Noto Serif CJK SC, Georgia, serif',
  kai:   'Kaiti SC, STKaiti, KaiTi, BiauKai, serif',
  yuan:  'Yuanti SC, YouYuan, 幼圆, PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif',
  heiti: 'Heiti SC, STHeiti, SimHei, 黑体, PingFang SC, sans-serif',
};
function resolveWallpaperDims() {
  if (CFG.size === 'custom') {
    const cw = Math.max(100, Math.min(8000, Number(CFG.customW) || 1920));
    const ch = Math.max(100, Math.min(8000, Number(CFG.customH) || 1080));
    return [cw, ch];
  }
  return SIZES[CFG.size] || SIZES['desktop-1920x1080'];
}
function bgPhotoMtime() {
  try { return fs.statSync(BG_PHOTO_PATH).mtimeMs; } catch { return 0; }
}
function buildSettings() {
  const custom = CFG.custom && typeof CFG.custom === 'object' ? CFG.custom : {};
  return {
    layout: CFG.layout, bgPattern: CFG.bgPattern,
    fontStyle: SVG_FONT_STACKS[CFG.fontStyle] ? CFG.fontStyle : 'yuan',
    fontScale: Math.max(0.7, Math.min(1.7, Number(CFG.fontScale) || 1)),
    fontWeight: Math.max(400, Math.min(900, Number(CFG.fontWeight) || 700)),
    inkOverride: typeof CFG.inkOverride === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(CFG.inkOverride) ? CFG.inkOverride : '',
    letterSpacing: 0, lineHeight: 1, anchorWords: normAnchor(CFG.anchorWords, 'center'), anchorReminders: normAnchor(CFG.anchorReminders, 'bottom'),
    offWords: normOff(CFG.offWords), offReminders: normOff(CFG.offReminders),
    showPhonetic: CFG.showPhonetic !== false, showExample: false, showDate: false, showReminders: CFG.showReminders,
    showClock: false,
    bgImagePos: normOff(CFG.bgImagePos),
    bgImageZoom: Math.max(1, Math.min(3, Number(CFG.bgImageZoom) || 1.14)),
    custom: {
      enabled: Boolean(custom.enabled),
      title: String(custom.title || '').slice(0, 120),
      footer: String(custom.footer || '').slice(0, 120),
      pos: custom.pos && typeof custom.pos === 'object' ? custom.pos : {},
    },
  };
}
const THEMES = (SHARED_PRESETS && SHARED_PRESETS.THEMES) || {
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

/* Render the wallpaper to a PNG file WITHOUT any dependency, by drawing SVG
 * and rasterizing with macOS's built-in `sips`/`qlmanage`. This mirrors
 * render.js's GROUP layout closely enough for a desktop wallpaper. */
function esc(s) { return svgRender.esc(s); }

function buildSVG(opts) {
  return svgRender.buildSVG(opts, { bgPhotoPath: BG_PHOTO_PATH, svgFontStacks: SVG_FONT_STACKS, normOff, normAnchor });
}

/* sips writes a unique SVG/PNG pair per raster. Keep them only long enough for
 * an in-flight render (and the layout test that reads the SVG) to finish. */
const { forgetTemp, sweepRasterTemps, rasterizeSVG } = svgRender;

/* ---------------- floating "pet" window (zero-dep, JXA + WKWebView) ----------------
 * A real always-on-top mini panel showing today's words + reminders, rendered as
 * HTML in a borderless-ish WKWebView. No install, no focus stealing (Accessory
 * policy), lives on every Space. Respawned on a timer to refresh its content;
 * killed on companion exit. */
const {
  PET_FOOTER_H, PET_BTN, PET_FRAME, PET_RESIZE,
  MIN_PET_W, MIN_PET_H, MAX_PET,
  PET_SKINS, petMode, petScale, petSkin,
} = svgRender;

/* ---------------- Patrick 派大星形态(桌面漫游宠物) ----------------
 * 形态二：无边框透明小窗,派大星精灵图 + 20fps 状态机动画,在桌面自由散步。
 * 交互: 悬停=停下挥手+语音气泡(单词+释义+例句); 点击=跳跃+本地 TTS 朗读;
 *       拖动=手动摆放; 点词区(气泡上的词)=记首轮(与卡片形态一致)。
 * 形态切换: 卡片头部 ⭐ 按钮 / 派大星右键菜单 → 互转,尺寸互相独立保存。 */
const PATRICK_SHEET = path.join(ROOT, 'assets', 'patrick', 'sheet.png');
const PATRICK_SHEET_FLIP = path.join(ROOT, 'assets', 'patrick', 'sheet_flip.png');
// 6x4 网格,与 scripts/build_patrick_sheet.py 的 FRAME_MAP 一一对应。
const PATRICK_CELL = { w: 192, h: 208, cols: 6, rows: 4 };
// slot: 0 idle0  1 idle1  2 blink  3 lookL  4 lookR  5 wave0
//       6..13 walk 循环      14 wave1  15 happy0 16 happy1
//       17 sad0 18 sad1 19 think0 20 angry0 21 front0
// 精灵图里 8 个"行走"帧其实是两组朝向:slot 6–9 朝右、slot 10–13 朝左
// (逐帧眼睛/眉毛重心实测 Δ=+16 / -16)。必须按朝向选组,否则走两步就"掉头"。
const PATRICK_FRAME = { idle0: 0, idle1: 1, blink: 2, lookL: 3, lookR: 4, wave0: 5,
  walkR0: 6, walkL0: 10, wave1: 14, happy0: 15, happy1: 16, sad0: 17, sad1: 18, think0: 19, angry0: 20, front0: 21 };
const PET_MODES = new Set(['card', 'patrick']);
const PATRICK_DEFAULT = { w: 190, h: 206 };   // 派大星显示尺寸(pt, 2x 位图清晰;太小看不清表情)
const PATRICK_MIN = 90, PATRICK_MAX = 420;
/* 未绑定账号语音时使用微软英语音色。 */
const PATRICK_TTS = {
  // edge-tts 可执行文件:优先 App 内自带,其次仓库里的 venv(同机)。
  // venv 的 shebang 是绝对路径,复制到别处会失效,所以按顺序探测真实可用的那个。
  edgeBin: (() => {
    const candidates = [
      path.join(ROOT, '.venv-tts', 'bin', 'edge-tts'),
      path.join(os.homedir(), 'daily-wallpaper', '.venv-tts', 'bin', 'edge-tts'),
    ];
    return candidates.find(p => { try { return fs.existsSync(p); } catch { return false; } }) || candidates[0];
  })(),
  edgeRate: process.env.WORDPAPER_TTS_RATE || '+0%',
};
/* 英文朗读队列。切词、换形态或结束学习时取消旧播放。 */
const ttsQueue = [];
let ttsBusy = false;
let ttsProc = null;            // 正在跑的 afplay / edge-tts 子进程(可被 ttsStopNow 掐断)
let ttsGen = 0;                // 代际:每次掐断 +1,旧的异步回调看到代际变了就自我作废
/* 朗读一段英文：使用当前账号的语音设置合成，再用 afplay 播放。
 * 只用于英文(单词/例句);中文释义不朗读。
 * opts.gen:调用时的代际;播放前若代际已变(用户掐断了)就丢弃,绝不播旧内容。 */
function ttsSpeak(text, cb, opts) {
  const safe = String(text || '').trim();
  if (!safe || !isMac) return cb && cb(new Error('empty text'));
  const myGen = opts && typeof opts.gen === 'number' ? opts.gen : ttsGen;
  prepareSpeech(safe, selectedVoice().id, (err, audio) => {
    if (myGen !== ttsGen) return;
    if (err) return cb && cb(err);
    const child = execFile('/usr/bin/afplay', [audio.file], {timeout:120000}, error => {
      if (ttsProc === child) ttsProc = null;
      if (myGen === ttsGen && cb) cb(error);
    });
    ttsProc = child;
    if (opts && opts.onStart) opts.onStart();
  });
}
/* 立刻掐断:停掉正在播的那一条 + 清空队列 + 换代际(排队中的合成/播放全部作废)。
 * 抽查卡弹出、切词、提问时用——用户要"只有按钮上这个词的声音",旧声音必须先死。 */
function ttsStopNow(reason = 'cancelled') {
  finishSpeakCard(reason);
  ttsGen++;
  ttsQueue.length = 0;
  const child = ttsProc;
  ttsProc = null;
  if (child) { try { child.kill('SIGKILL'); } catch {} }
  ttsBusy = false;
}
/* 朗读音频缓存:同一个词第二次考、或卡片上屏那一刻要立刻出声时,
 * 现场跑 edge-tts 要 300–800ms,音画就对不上了。出题时先**预合成**到缓存,
 * 卡片滑入动画一结束直接 afplay,声音和卡片同时出现。 */
const TTS_CACHE_DIR = path.join(RUNTIME_ROOT, 'tts-cache');
const speechModule = require('./lib/speech');
const mouthModule = require('./lib/patrick-mouth');
const speechProvider = require('./lib/speech-provider');
const desktopSpeechRoutes = new Set(['/pet-voices.json', '/pet-voice.php', '/pet-voice-preview.php', '/pet-voice-audio.php', '/pet-speak.php']);
function accountSpeech(expectedId) {
  const userId = Number(CFG.srsUserId);
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  const db = openSrsDb();
  if (!db) return null;
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='user_speech'").get()) return null;
    const store = speechProvider.createSpeechStore(db, process.env.WORDPAPER_DATA_DIR || path.join(os.homedir(), '.wordpaper'));
    const summary = store.summary(userId);
    if (!summary.configured) return null;
    const id = 'api-' + require('node:crypto').createHash('sha256').update(JSON.stringify([userId, summary])).digest('hex').slice(0, 20);
    const voice = { id, name: summary.voice, accent: summary.baseUrl === speechProvider.defaults.baseUrl ? 'OpenAI' : '自定义接口',
      gender: summary.model, color: 'sage', tone: '账号朗读设置', custom: true };
    if (expectedId === id) return { ...store.get(userId), id };
    return voice;
  } finally { db.close(); }
}
function selectedVoice() {
  return accountSpeech() || speechModule.voiceById(CFG.speechVoice)
    || speechModule.VOICES.find(v => v.voice === process.env.WORDPAPER_TTS_VOICE)
    || speechModule.VOICES[0];
}
const speechAudio = speechModule.createSpeechService({ cacheDir: TTS_CACHE_DIR, edgeBin: PATRICK_TTS.edgeBin, execFile, rate: PATRICK_TTS.edgeRate });
function prepareSpeech(text, voiceId, done) {
  let account;
  try { account = accountSpeech(voiceId); } catch (err) { return done(err); }
  if (account ? account.id !== voiceId : !speechModule.voiceById(voiceId)) return done(new Error('朗读设置已更改'));
  speechAudio.prepare(text, account || voiceId, done);
}
function prewarmEdge(text, voiceId) {
  if (speechModule.voiceById(voiceId)) speechAudio.prepare(text, voiceId, () => {});
}
function resetSpeechPlayback() {
  ttsStopNow();
  voicePreviewUntil = 0;
  voicePreviewId = '';
  voicePreviewClips.clear();
}

/* 切词/提问时同时结束当前播放与气泡,避免队列换代后完成回调失效而悬挂。 */
function ttsClear() {
  ttsStopNow();
}
/* 当前桌面上**看得见**的文本:小词灵这一页的 6 个词 + 各自的英文例句。
 * 用户要求:只朗读当前显示的单词;没显示的词(比如抽查里别的到期词)一律不发声,
 * 否则就是"看不见的幽灵单词在念"。 */
function displayedSpeechTexts() {
  const set = new Set();
  const add = (t) => { const v = String(t || '').trim().toLowerCase(); if (v) set.add(v); };
  try {
    petFirstPassWords().forEach(w => {
      if (!w) return;
      add(w.word);
      const ex = exampleForWord(CFG.library, w);
      if (ex && ex.en) add(ex.en);
    });
  } catch {}
  // 卡片上**印着**的字也算「看得见」:抽查卡/朗读卡/回答卡都在屏幕上,
  // 用户能读到,读出来才不突兀(否则就会出现"问我认不认识却不出声")。
  try {
    if (patrickQuizState && patrickQuizState.word) add(patrickQuizState.word.word);
    if (speakCardState && speakCardState.word) add(speakCardState.word.word);
    if (speakCardState && speakCardState.example && speakCardState.example.en) add(speakCardState.example.en);
    if (answerCardState && answerCardState.word) add(answerCardState.word.word);
  } catch {}
  return set;
}
function ttsTextIsDisplayed(text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return false;
  const allowed = displayedSpeechTexts();
  if (allowed.has(t)) return true;
  for (const a of allowed) { if (a && (t.includes(a) || a.includes(t))) return true; }
  return false;
}
function ttsEnqueue(items, opts) {
  // opts.allow: 调用方明确声明「这几个字正显示在屏幕卡片上」。
  const extra = new Set(((opts && opts.allow) || []).map(t => String(t || '').trim().toLowerCase()).filter(Boolean));
  // ── 抽查硬锁 ──
  // 抽查卡在屏(= patrickQuizState 存在)期间,**只有卡上被考的那个词**可以发声。
  // 只有用户点击当前题目所创建的朗读会话,可以额外读它自己的例句。
  // 普通 allow 不能绕过这道锁,旧会话或其它题目的例句仍会被丢弃。
  const lockWord = patrickQuizState && patrickQuizState.word
    ? String(patrickQuizState.word.word || '').trim().toLowerCase() : '';
  items.forEach(item => {
    if (!item || !item.text) return;
    const t = String(item.text || '').trim().toLowerCase();
    if (lockWord) {
      const speech = speakCardState;
      const currentExample = speech && speech.id === opts?.speechId && speech.quizId === patrickQuizState.id
        && t === String(speech.example?.en || '').trim().toLowerCase();
      if (t !== lockWord && !currentExample) {
        console.error('[companion] TTS 丢弃(抽查中只读考题词):', String(item.text).slice(0, 40));
        return;
      }
      ttsQueue.push(item);
      return;
    }
    if (!extra.has(t) && !ttsTextIsDisplayed(item.text)) {
      console.error('[companion] TTS 丢弃非当前页文本:', String(item.text).slice(0, 40));
      return;
    }
    ttsQueue.push(item);
  });
  if (ttsQueue.length > 24) ttsQueue.splice(0, ttsQueue.length - 24);   // 疯狂连点只保留最近
  pumpTts();
}
function pumpTts() {
  // 守卫:派大星窗口不在(被关/崩溃)时丢弃队列,避免"看不见人却在说话"。
  if (!patrickVisible && !petVisible) { ttsQueue.length = 0; finishSpeakCard('cancelled'); return; }
  if (ttsBusy || !ttsQueue.length) return;
  ttsBusy = true;
  const item = ttsQueue.shift();
  const gen = ttsGen;
  ttsSpeak(item.text, (err) => {
    if (gen !== ttsGen) return;   // 这一代已被掐断:别把新的队列当成自己的继续泵
    ttsBusy = false;
    if (item.after) { try { item.after(err); } catch {} }
    pumpTts();
  }, { gen, onStart: () => { if (gen === ttsGen && item.onStart) item.onStart(); } });
}

/* 词→例句:优先读预生成 data/examples_<lib>.json(离线词典缓存);custom 词库
 * 词条自带 example 字段。返回 {en, zh} 或 null。 */
const examplesCache = {};
const wordExamples = require('./lib/word-examples');
const generatedExamples = wordExamples.createExampleService({ openDb: openSrsDb, complete: accountCompletion });
function examplesForLibrary(library) {
  if (examplesCache[library]) return examplesCache[library];
  let data = null;
  try { data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', `examples_${library}.json`), 'utf8')); } catch {}
  examplesCache[library] = data || {};
  return examplesCache[library];
}
function examplesForWord(library, word, userId = CFG.srsUserId) {
  const lib = examplesForLibrary(library);
  const hit = word?.examples || (word?.example ? [word.example] : lib[word?.word] || lib[(word?.word || '').toLowerCase()] || []);
  const seen = new Set();
  const existing = (Array.isArray(hit) ? hit : [hit]).map(value => {
    if (value && typeof value === 'object') return { en: String(value.en || '').trim(), zh: String(value.zh || '').trim() };
    const s = String(value || '').trim();
    // Split at the first Chinese character, including after !/?/periods.
    const m = s.match(/^([\s\S]*?)([\u3400-\u9fff][\s\S]*)$/);
    return m ? { en: m[1].trim(), zh: m[2].trim() } : { en: s, zh: '' };
  }).filter(example => {
    if (!example.en || !/[a-z]/i.test(example.en) || seen.has(example.en)) return false;
    seen.add(example.en); return true;
  });
  try {
    for(const saved of generatedExamples.list(userId, library, word)){
      if(!seen.has(saved.en)){existing.push(saved);seen.add(saved.en);}
    }
  } catch {} // Dictionary examples remain available offline.
  return existing;
}
function exampleForWord(library, word, index = 0, userId = CFG.srsUserId) {
  const examples = examplesForWord(library, word, userId);
  return examples.length ? examples[((index % examples.length) + examples.length) % examples.length] : null;
}

/* 派大星漫游窗状态(伴侣进程侧):TTS 播放中的高亮、当前悬停词由 JXA 窗口本地
 * 管理;这里只保存 config 与尺寸/位置持久化路径。 */
const PATRICK_POS_PATH = path.join(RUNTIME_ROOT, 'patrick-position.json');
const patrickIdle = require('./lib/patrick-idle');
const patrickShortcuts = require('./js/patrick-shortcuts');
let _patrickShortcutsCache = { ref: null, sig: '', value: null };
function normalizedPatrickShortcuts() {
  const raw = CFG.patrickShortcuts;
  if (_patrickShortcutsCache.value && _patrickShortcutsCache.ref === raw) {
    const sig = raw ? JSON.stringify(raw) : '';
    if (sig === _patrickShortcutsCache.sig) return _patrickShortcutsCache.value;
    const value = patrickShortcuts.normalize(raw);
    _patrickShortcutsCache = { ref: raw, sig, value };
    return value;
  }
  const sig = raw ? JSON.stringify(raw) : '';
  const value = patrickShortcuts.normalize(raw);
  _patrickShortcutsCache = { ref: raw, sig, value };
  return value;
}
const petStudio = require('./lib/pet-studio').createPetStudio(RUNTIME_ROOT, {
  sheet: PATRICK_SHEET,
  sheetFlip: PATRICK_SHEET_FLIP,
  masks: path.join(ROOT, 'assets', 'patrick', 'skin-masks.json'),
});

function buildPatrickJXA(opts) {
  const studio = petStudio.loadStudioState();
  const pack = petStudio.getPack(studio.activePackId);
  const meta = {
    cell: pack.cell || PATRICK_CELL, frame: pack.frameMap || PATRICK_FRAME,
    W: opts.W, H: opts.H, port: CFG.port, ownerPid: process.pid,
    frameNames: pack.frameMap || opts.frameNames,
    sheetPath: pack.sheetPath || PATRICK_SHEET,
    sheetFlipPath: pack.flipSheetPath || PATRICK_SHEET_FLIP,
    posFile: PATRICK_POS_PATH, closeFile: PET_CLOSED_PATH,
    idleFile: path.join(RUNTIME_ROOT, 'patrick-idle.json'),
    idleMasksPath: pack.masksPath || '',
    idleSadMs: (studio.idleSadMinutes || 5) * 60000,
    idleAngryMs: (studio.idleAngryMinutes || 15) * 60000,
    sadLines: studio.sadLines,
    angryLines: studio.angryLines,
    actionCombos: studio.actionCombos,
    words: opts.words,
    statusUrl: 'http://127.0.0.1:' + CFG.port + '/pet-word-status.json',
    statusBubblePng: path.join(os.tmpdir(), `dw_status_bubble-${process.pid}.png`),
    speakUrl: 'http://127.0.0.1:' + CFG.port + '/pet-speak.php',
    speakShownUrl: 'http://127.0.0.1:' + CFG.port + '/pet-speak-shown.php',
    speakFinishedUrl: 'http://127.0.0.1:' + CFG.port + '/pet-speak-finished.php',
    morphUrl: 'http://127.0.0.1:' + CFG.port + '/pet-mode.php?mode=card',
    quizPng: CARD_PNG.quiz,
    quizW: PET_QUIZ_W, quizH: PET_QUIZ_H,
    quizBtnTop: QUIZ_BTN_TOP, quizBtnBottom: QUIZ_BTN_BOTTOM, quizBtnSkipX1: QUIZ_BTN_SKIP_X1,
    speakPng: CARD_PNG.speak,
    answerPng: CARD_PNG.answer,
    answerW: ANSWER_CARD_W, answerH: ANSWER_CARD_H,
    keys: opts.keys,
    roam: CFG.petRoam !== false && featureOn('betaCompanionRoam'),
    dark: opts.dark === true,
    exampleLines: opts.exampleLines || [],
    shortcuts: patrickShortcuts.normalize(CFG.patrickShortcuts),
  };
  return jxaTemplates.buildPatrickJXA(meta, { root: ROOT });
}

/* Render the pet card as SVG (rasterized to PNG later). The pet WINDOW is a
 * borderless draggable grip that just draws this image — no WKWebView, because
 * a web view swallows the mouse drag (movableByWindowBackground won't work). */
const {
  charWidth, measureText, fitFont, truncate, wrapText,
  CARD_PNG, PET_QUIZ_W, PET_QUIZ_H, QUIZ_CARD_MAX_H,
  QUIZ_BTN_TOP, QUIZ_BTN_BOTTOM, QUIZ_BTN_GAP,
  QUIZ_BTN_SKIP_X0, QUIZ_BTN_SKIP_X1, QUIZ_BTN_SENT_X0, QUIZ_BTN_SENT_X1,
  SPEAK_CARD_W, ANSWER_CARD_W, ANSWER_CARD_H,
  buildAnswerSVG, speakCardPosition, buildStatusBubbleSVG,
} = svgRender;
function buildPetSVG(words, reminders, uiTheme, W, H) {
  const deck = state.petDecksByLibrary[CFG.library] || { index: 0, pages: [] };
  return svgRender.buildPetSVG(words, reminders, uiTheme, W, H, { deck });
}
function buildSpeakSVG(word, example, dark, nativeText = false, exampleInfo = {}) {
  return svgRender.buildSpeakSVG(word, example, dark, nativeText, exampleInfo, { bindings: normalizedPatrickShortcuts() });
}
function buildQuizSVG(word, options, dark) {
  return svgRender.buildQuizSVG(word, options, dark, { bindings: normalizedPatrickShortcuts() });
}

function buildPetJXA(W, H) {
  const meta = { btn: PET_BTN, frame: PET_FRAME, footerH: PET_FOOTER_H, rsz: PET_RESIZE, minW: MIN_PET_W, minH: MIN_PET_H, max: MAX_PET, port: CFG.port, count: petWords.length, wordKeys: petWords.map(petWordKey), dark: petSkin(CFG.uiTheme).dark === true, morphUrl: 'http://127.0.0.1:' + CFG.port + '/pet-mode.php?mode=patrick' };
  return jxaTemplates.buildPetJXA(W, H, meta, CFG.petTransition || 'dissolve-pop');
}

let petChild = null;
let petGeneration = 0;
let petStarting = false;
let petVisible = false;   // whether the floating pet window is currently shown
let petWords = [];        // 当前小词灵实际展示的词，供点击命中和记忆事件使用
function stopPet() {
  petGeneration++;
  petStarting = false;
  petVisible = false;
  if (petChild) { try { petChild.kill(); } catch {} petChild = null; }
}

/* ---------------- 派大星漫游窗启动器 ---------------- */
let patrickChild = null;
let patrickGeneration = 0;
let patrickVisible = false;
let patrickBubbleTimer = null;
let patrickCrashCount = 0;
let patrickLastCrashAt = 0;
let patrickQuizState = null;   // {word, options, answerIndex, pickedIndex, lib, key, dueWordRef, askedAt}
let displayedQuiz = null;     // Includes the answer card until it is dismissed.
let quizSequence = 0;
let quizRenderSequence = 0;
function clearQuizCard() {
  if (speakCardState?.quizId) ttsStopNow();
  patrickQuizState = null;
  displayedQuiz = null;
  quizRenderSequence++;       // In-flight sips output may no longer publish.
  try { fs.unlinkSync(CARD_PNG.quiz); } catch {}
}
function stopPatrickPet() {
  ttsStopNow();
  patrickGeneration++;
  clearInterval(patrickBubbleTimer);
  patrickBubbleTimer = null;
  patrickCmds.length = 0;
  patrickVisible = false;
  clearQuizCard();
  pendingQuiz = null;
  if (patrickChild) { try { patrickChild.kill(); } catch {} patrickChild = null; }
  try { fs.unlinkSync(CARD_PNG.quiz); } catch {}
}
function stopPetAll() {
  stopPet();
  stopPatrickPet();
  // 2.4.6 的孤儿回收原则:宠物隐藏/关闭时,它派生的**所有**窗口都要一起收掉,
  // 否则主窗口没了、对话窗与造句窗还浮在桌面上(用户会当成关不掉的幽灵窗)。
  stopChatWindow();
  stopSentenceWindow();
}
function petWordsForPatrick() {
  return petFirstPassWords().map(w => ({
    word: w.word, phonetic: w.phonetic || '', pos: w.pos || '', meaning: w.meaning || '',
    example: (exampleForWord(CFG.library, w) || {}).en || '',
  }));
}
function startPatrickPet() {
  stopPetAll();
  // 崩溃风暴退避:连续崩 ≥3 次后按 1s×2^n 退避(上限 10 分钟),10 分钟无崩溃自动清零。
  if (patrickCrashCount >= 3) {
    const backoff = Math.min(600000, 1000 * Math.pow(2, patrickCrashCount));
    if (Date.now() - patrickLastCrashAt < backoff) {
      console.error('[companion] patrick 连续崩溃 ' + patrickCrashCount + ' 次,退避 ' + Math.round(backoff / 1000) + 's 后再试');
      return;
    }
  }
  const generation = patrickGeneration;
  if (!isMac || !CFG.petEnabled) return;
  if (process.env.WORDPAPER_TEST_MODE === '1') return;   // 测试模式不开真实窗口(端点/逻辑全在)
  if (!fs.existsSync(PATRICK_SHEET)) { console.error('[companion] 缺 assets/patrick/sheet.png,派大星形态不可用;回退卡片'); CFG.petMode = 'card'; saveConfig(); startPet(); return; }
  if (fs.existsSync(PET_CLOSED_PATH)) { console.log('[companion] 小窗已被关闭(点 ✕),重启伴侣后恢复'); return; }
  let saved = state.patrickSize && Number(state.patrickSize.w) ? state.patrickSize : PATRICK_DEFAULT;
  // 老版本默认 118×128 太小,未手动调过尺寸的用户自动升到新默认。
  if (saved && saved.w <= 130 && saved.h <= 140) { saved = PATRICK_DEFAULT; state.patrickSize = saved; saveState(); }
  const W = Math.max(PATRICK_MIN, Math.min(PATRICK_MAX, saved.w));
  const H = Math.max(PATRICK_MIN, Math.min(PATRICK_MAX, saved.h));
  const frameNames = PATRICK_FRAME;
  const exampleLines = petWordsForPatrick().map(w => w.example).filter(Boolean);
  const jxa = buildPatrickJXA({ W, H, words: petWordsForPatrick(), keys: currentPetKeys(), frameNames, roamInterval: CFG.petRoamInterval, dark: petSkin(CFG.uiTheme).dark === true, exampleLines });
  const scriptPath = path.join(os.tmpdir(), `dw_patrick-${process.pid}.jxa.js`);
  try { fs.writeFileSync(scriptPath, jxa); } catch (err) { console.error('[companion] patrick script failed:', err.message); return; }
  const { spawn } = require('child_process');
  patrickVisible = true;
  const child = patrickChild = spawn('osascript', ['-l', 'JavaScript', scriptPath], { stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', data => console.error('[companion] patrick window:', String(data).trim()));
  child.on('error', () => { if (patrickChild === child) { patrickChild = null; patrickVisible = false; } });
  child.on('exit', (code) => {
    if (patrickChild !== child) return;
    patrickChild = null; patrickVisible = false;
    if (code && !fs.existsSync(PET_CLOSED_PATH) && generation === patrickGeneration) {
      console.error(`[companion] patrick window exited (${code})`);
      // 崩溃风暴退避:窗口连续异常退出时记录次数,1s×2^n(上限 10 分钟)后才允许重启,
      // 避免「系统唤醒 → NSScreen 还没就绪 → 崩 → 立刻重拉 → 再崩」的循环空转。
      patrickCrashCount++;
      patrickLastCrashAt = Date.now();
    } else {
      patrickCrashCount = 0;   // 正常关闭(用户点 ✕ / 形态切换)不算
    }
  });
  patrickChild.unref();
  renderStatusBubble();
  patrickBubbleTimer = setInterval(() => {
    if (!patrickVisible) return;
    const now = Date.now();
    const hasLiveRem = activeReminders().some(r => !r.done && r.time);
    if (hasLiveRem || now - lastStatusBubbleAt >= 295000) renderStatusBubble();
  }, 60000).unref();
  console.log('[companion] 派大星已在桌面散步(单击选中，方向键走动，Enter 背词，C 聊天，? 快捷键；拖动可摆放)');
}


/* ── 常驻 AI 对话浮窗(独立 JXA 进程)──────────────────────────
 * 一个像 ChatGPT 侧栏的小窗口:上面是对话记录(NSTextView 只读),
 * 下面输入框 + 发送。双击派大星或菜单栏都能打开/收起。
 * 独立进程:不干扰派大星的 50ms 主循环。 */
/* 读出派大星当前窗口位置(它每 3s 落盘一次);拿不到返回 null。
 * 用来让浮窗「从派大星身上长出来」,而不是从屏幕角落凭空空降。 */
function readPatrickAnchor() {
  try {
    const p = JSON.parse(fs.readFileSync(PATRICK_POS_PATH, 'utf8'));
    if (typeof p.x === 'number' && typeof p.y === 'number') {
      const size = state.patrickSize || PATRICK_DEFAULT;
      return { x: p.x, y: p.y, w: Number(size.w) || PATRICK_DEFAULT.w, h: Number(size.h) || PATRICK_DEFAULT.h };
    }
  } catch {}
  return null;
}

function buildChatWindowJXA() {
  return jxaTemplates.buildChatWindowJXA({
    port: CFG.port, ownerPid: process.pid,
    posFile: path.join(RUNTIME_ROOT, 'chat-position.json'),
    dark: petSkin(CFG.uiTheme).dark === true,
    anchor: readPatrickAnchor(),
  });
}

/* ── 造句练习浮窗(WebView,和对话浮窗同一条路线)──────────────
 * 抽查答完后点卡片底部「用它造个句子」→ 开一个小窗:
 *   上半是这个词(词/音标/释义),下半让用户用英文写一句话,
 *   提交后交 DeepSeek 批改(语法/用词/更自然的说法),结果直接显示在窗里。
 * 用 WebView 的理由和对话窗一样:原生 NSTextField 在 launchd 派生的
 * osascript 里拿不到输入法,中文/长英文都打不进去。 */
function buildSentenceWindowJXA() {
  return jxaTemplates.buildSentenceWindowJXA({
    port: CFG.port, ownerPid: process.pid,
    posFile: path.join(RUNTIME_ROOT, 'sentence-position.json'),
    anchor: readPatrickAnchor(),
  });
}

/* ── 输入法切换(造句时自动用英文)────────────────────────────
 * 造句窗一打开就把输入法切到英文键盘,用户不用自己按 Ctrl+空格;
 * 关窗时**切回原来那个**输入源,不改变用户平时的习惯。
 * 用 TIS(Carbon)API,不依赖 AppleScript 的 System Events(那个还需要额外授权)。
 * JXA 的坑:TISGetInputSourceProperty 返回 CFTypeRef,必须
 * ObjC.castRefToObject() 之后才能 unwrap/TISSelectInputSource。 */
const { TIS_JXA } = jxaTemplates;
/* 当前输入源 ID(同步拿不到,包成回调;失败返回 '')。 */
function currentInputSource(cb) {
  if (!isMac) return cb && cb('');
  const tmp = path.join(os.tmpdir(), `dw_tis-${process.pid}.jxa.js`);
  try { fs.writeFileSync(tmp, TIS_JXA); } catch { return cb && cb(''); }
  execFile('osascript', ['-l', 'JavaScript', tmp, '--current'], { timeout: 6000 }, (err, stdout) => {
    try { fs.unlinkSync(tmp); } catch {}
    cb && cb(err ? '' : String(stdout || '').trim());
  });
}
/* 切到指定输入源;返回切换前的那个(供稍后恢复)。 */
function selectInputSource(id, cb) {
  if (!isMac || !id) return cb && cb('');
  const tmp = path.join(os.tmpdir(), `dw_tis-${process.pid}.jxa.js`);
  try { fs.writeFileSync(tmp, TIS_JXA); } catch { return cb && cb(''); }
  execFile('osascript', ['-l', 'JavaScript', tmp, id], { timeout: 6000 }, (err, stdout) => {
    try { fs.unlinkSync(tmp); } catch {}
    cb && cb(err ? '' : String(stdout || '').trim());
  });
}
/* 造句期间用的英文键盘。优先 ABC(纯英文,不会弹候选词)。 */
const EN_INPUT_SOURCE = 'com.apple.keylayout.ABC';
let imeRestoreTo = '';        // 造句前用户的输入源,关窗时切回

let sentenceWinChild = null;
function stopSentenceWindow() {
  const hadWindow = Boolean(sentenceWinChild);
  if (sentenceWinChild) { try { sentenceWinChild.kill(); } catch {} sentenceWinChild = null; }
  // 切回用户原来的输入法(只有造句窗真的开过才恢复,避免无谓地打断输入)
  if (hadWindow && imeRestoreTo) {
    const back = imeRestoreTo;
    imeRestoreTo = '';
    selectInputSource(back);
  }
  // 只有**真的关掉了一个开着的窗**才算"刚关窗",才进缓冲期。
  // 否则切形态 / 隐藏宠物时 stopPetAll 里这次调用会把整个抽查卡住 2.5s。
  if (!hadWindow) return;
  sentenceClosedAt = Date.now();
  setTimeout(() => { flushPendingQuiz(); }, SENTENCE_CLOSE_GRACE_MS + 50).unref?.();
}
function startSentenceWindow() {
  if (!isMac) return { ok: false, error: 'not mac' };
  if (sentenceWinChild) {
    let alive = false;
    try { process.kill(sentenceWinChild.pid, 0); alive = true; } catch {}
    if (alive) return { ok: true, already: true };
    sentenceWinChild = null;
  }
  const scriptPath = path.join(os.tmpdir(), `dw_sentence-${process.pid}.jxa.js`);
  try { fs.writeFileSync(scriptPath, buildSentenceWindowJXA()); }
  catch (err) {
    console.error('[companion] 造句窗脚本生成失败:', err && err.stack || err);
    return { ok: false, error: String(err && err.message || err) };
  }
  const { spawn } = require('child_process');
  const errPath = path.join(os.tmpdir(), `dw_sentence-${process.pid}.err.log`);
  let errFd = 'ignore';
  try { errFd = fs.openSync(errPath, 'a'); } catch {}
  const child = sentenceWinChild = spawn('osascript', ['-l', 'JavaScript', scriptPath], { stdio: ['ignore', 'ignore', errFd] });
  if (typeof errFd === 'number') { try { fs.closeSync(errFd); } catch {} }
  child.on('exit', (code, sig) => {
    if (sentenceWinChild === child) sentenceWinChild = null;
    sentenceClosedAt = Date.now();
    console.error('[companion] 造句窗退出 code=' + code + ' sig=' + sig);
    setTimeout(() => { flushPendingQuiz(); }, SENTENCE_CLOSE_GRACE_MS + 50).unref?.();
  });
  child.unref();
  return { ok: true, script: scriptPath, errLog: errPath };
}

let voicePreviewUntil = 0, voicePreviewId = '';
const voicePreviewClips = new Map();
function serveVoicePreview(req,res,id) {
  const audio=voicePreviewClips.get(id);
  if (!audio || audio.expires<Date.now()) {voicePreviewClips.delete(id);res.writeHead(404);return res.end();}
  let size;try{size=fs.statSync(audio.file).size;}catch{res.writeHead(404);return res.end();}
  let start=0,end=size-1;
  if(req.headers.range){
    const match=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if(match && (match[1] || match[2])) {
      start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2]));
      end=match[1] && match[2]?Math.min(size-1,Number(match[2])):size-1;
    }else start=-1;
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>end||start>=size){
      res.writeHead(416,{'Content-Range':`bytes */${size}`});return res.end();
    }
  }
  const headers={'Content-Type':audio.fallback?'audio/aiff':'audio/mpeg','Accept-Ranges':'bytes',
    'Content-Length':end-start+1,'Cache-Control':'private, no-store'};
  if(req.headers.range)headers['Content-Range']=`bytes ${start}-${end}/${size}`;
  res.writeHead(req.headers.range?206:200,headers);
  if(req.method==='HEAD')return res.end();
  const stream=fs.createReadStream(audio.file,{start,end});stream.on('error',()=>res.destroy());stream.pipe(res);
}

let chatWinChild = null;
function stopChatWindow() {
  if (chatWinChild) { try { chatWinChild.kill(); } catch {} chatWinChild = null; }
}
function startChatWindow() {
  if (!isMac) return { ok: false, error: 'not mac' };
  // 子进程可能已崩溃但引用还在 → 先探活,死了就清掉重开
  if (chatWinChild) {
    let alive = false;
    try { process.kill(chatWinChild.pid, 0); alive = true; } catch {}
    if (alive) return { ok: true, already: true };
    chatWinChild = null;
  }
  const scriptPath = path.join(os.tmpdir(), `dw_chat-${process.pid}.jxa.js`);
  try { fs.writeFileSync(scriptPath, buildChatWindowJXA()); }
  catch (err) {
    console.error('[companion] 对话浮窗脚本生成失败:', err && err.stack || err);
    return { ok: false, error: String(err && err.message || err) };
  }
  const { spawn } = require('child_process');
  const errPath = path.join(os.tmpdir(), `dw_chat-${process.pid}.err.log`);
  let errFd = 'ignore';
  try { errFd = fs.openSync(errPath, 'a'); } catch {}
  const child = chatWinChild = spawn('osascript', ['-l', 'JavaScript', scriptPath], { stdio: ['ignore', 'ignore', errFd] });
  if (typeof errFd === 'number') { try { fs.closeSync(errFd); } catch {} }
  child.on('exit', (code, sig) => {
    if (chatWinChild === child) chatWinChild = null;
    console.error('[companion] 对话浮窗退出 code=' + code + ' sig=' + sig);
  });
  child.unref();
  return { ok: true, script: scriptPath, errLog: errPath };
}

/* ---------------- 实时播客动态桌面壁纸（桌面底层 WKWebView，60fps 零闪烁） ---------------- */
let liveWallpaperChild = null;
let podcastActionSeq = Date.now();
let podcastActionCmd = '';
let podcastActionAt = 0;
const podcastLiveState = {
  active: false,
  channel: 'words', // 'words' | 'novel' | 'podcast'
  desktopWallpaper: true,
  patrickMode: true,
  podcastId: '',
  title: '',
  showTitle: '',
  playing: false,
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
  theme: null,
  bgPattern: 'soft',
  bgImage: '',
  bgVer: 0,
  cuesVer: 0,
  cues: [],
  vocabDict: {},
  vocabOrder: [],
  contentVer: 0,
  canvasVer: 0,
  fontScale: 1,
  layoutOffsetX: 0,
  layoutOffsetY: 0,
  translating: false,
  translateStatus: '',
  novelData: null,
  wordsData: null,
};
let translateSafetyTimer = null;
const liveCanvasFrame = {
  buf: null,
  mime: 'image/png',
  ver: 0,
  contentVer: 0,
  theme: null,
  themeExplicit: false,
  bgPattern: 'none',
  hasBgImage: false,
  photoBg: null,
};
const liveSseClients = new Set();

function safeCssColor(val) {
  const s = String(val || '').trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
  if (/^rgba?\(\s*[0-9]{1,3}\s*,\s*[0-9]{1,3}\s*,\s*[0-9]{1,3}(?:\s*,\s*(?:0|1|0?\.[0-9]+))?\s*\)$/.test(s)) return s;
  return '';
}

function sanitizeLiveThemeObject(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const bg = safeCssColor(raw.bg);
  if (!bg) return null;
  return {
    key: String(raw.key || '').slice(0, 32),
    name: String(raw.name || '').slice(0, 32),
    bg,
    bg2: safeCssColor(raw.bg2) || bg,
    ink: safeCssColor(raw.ink),
    sub: safeCssColor(raw.sub),
    accent: safeCssColor(raw.accent),
    accentSoft: safeCssColor(raw.accentSoft),
    line: safeCssColor(raw.line),
    patternInk: safeCssColor(raw.patternInk),
    dark: Boolean(raw.dark),
    liquid: Boolean(raw.liquid),
  };
}

function parseLiveCanvasThemeHeader(rawHeader) {
  if (!rawHeader) return null;
  const str = Array.isArray(rawHeader) ? rawHeader[0] : String(rawHeader);
  if (!str || str.length > 4096) return null;
  let parsed = null;
  try {
    parsed = JSON.parse(str.startsWith('{') ? str : decodeURIComponent(str));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const themeCandidate = parsed.theme && typeof parsed.theme === 'object' ? parsed.theme : parsed;
  const theme = sanitizeLiveThemeObject(themeCandidate);
  if (!theme) return null;
  let photoBg = null;
  if (parsed.photoBg && typeof parsed.photoBg === 'object') {
    const top = safeCssColor(parsed.photoBg.top);
    const bottom = safeCssColor(parsed.photoBg.bottom);
    if (top && bottom) photoBg = { top, bottom };
  }
  return {
    channel: ['words', 'novel'].includes(parsed.channel) ? parsed.channel : '',
    bgPattern: String(parsed.bgPattern || 'none').slice(0, 24),
    hasBgImage: Boolean(parsed.hasBgImage),
    photoBg,
    theme,
  };
}

function encodeLiveCanvasThemeHeader(frame) {
  try {
    return encodeURIComponent(JSON.stringify({
      ver: frame.ver,
      theme: frame.theme,
      bgPattern: frame.bgPattern || 'none',
      hasBgImage: Boolean(frame.hasBgImage),
      photoBg: frame.photoBg || null,
    }));
  } catch {
    return '';
  }
}

function broadcastLiveEvent(eventName, payload) {
  if (!liveSseClients.size) return;
  const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload || {})}\n\n`;
  for (const client of liveSseClients) {
    try { client.write(msg); } catch { liveSseClients.delete(client); }
  }
}

let _companionNovelStore = null;
let _companionNovelStoreDir = '';
function getCompanionNovelStore() {
  const dataDir = process.env.WORDPAPER_DATA_DIR || path.join(os.homedir(), '.wordpaper');
  if (_companionNovelStore && _companionNovelStoreDir === dataDir) return _companionNovelStore;
  _companionNovelStoreDir = dataDir;
  _companionNovelStore = novelStoreMod.createNovelStore(dataDir);
  return _companionNovelStore;
}

function clearTranslateSafetyTimer() {
  if (translateSafetyTimer) {
    clearTimeout(translateSafetyTimer);
    translateSafetyTimer = null;
  }
}

function armTranslateSafetyTimer() {
  clearTranslateSafetyTimer();
  translateSafetyTimer = setTimeout(() => {
    translateSafetyTimer = null;
    if (podcastLiveState.translating) {
      podcastLiveState.translating = false;
      podcastLiveState.translateStatus = '';
      broadcastLiveEvent('live', {
        channel: podcastLiveState.channel,
        contentVer: podcastLiveState.contentVer,
        canvasVer: podcastLiveState.canvasVer || 0,
        canvasContentVer: liveCanvasFrame.contentVer || 0,
        translating: false,
        translateStatus: '',
      });
    }
  }, 65000);
  if (translateSafetyTimer.unref) translateSafetyTimer.unref();
}

function turnNovelDirect(dir) {
  const step = Number(dir) < 0 ? -1 : 1;
  try {
    const store = getCompanionNovelStore();
    const prev = (podcastLiveState.novelData && typeof podcastLiveState.novelData === 'object') ? podcastLiveState.novelData : null;
    let novelId = (prev && prev.id) ? String(prev.id) : '';
    if (!novelId) {
      const list = store.list();
      if (list && list.length) {
        const byTitle = prev && prev.title ? list.find(it => it && it.title === prev.title) : null;
        novelId = String((byTitle || list[0]).id || '');
      }
    }
    if (!novelId) return null;
    let result = null;
    if (typeof store.turnPage === 'function') {
      result = store.turnPage(novelId, step);
    } else {
      const doc = store.get(novelId);
      if (!doc || !Array.isArray(doc.pages) || !doc.pages.length) return null;
      const prevIdx = Math.max(0, Math.min(doc.pages.length - 1, Number(doc.pageIndex) || 0));
      const nextIdx = Math.max(0, Math.min(doc.pages.length - 1, prevIdx + step));
      const changed = nextIdx !== prevIdx;
      doc.pageIndex = nextIdx;
      store.save(doc);
      result = { doc, novel: store.summarizeNovel(doc), page: doc.pages[nextIdx] || null, changed };
    }
    if (!result || !result.doc) return null;
    const doc = result.doc;
    const totalPages = Math.max(1, (doc.pages && doc.pages.length) || 1);
    const updatedPageIndex = Math.max(0, Math.min(totalPages - 1, Number(doc.pageIndex) || 0));
    const page = result.page || (doc.pages && doc.pages[updatedPageIndex]) || { chapterTitle: '', paragraphs: [], translations: {} };
    const targetLang = (prev && prev.targetLang) || doc.targetLang || podcastLiveState.targetLang || 'zh';
    const displayMode = (prev && prev.displayMode) || doc.displayMode || podcastLiveState.displayMode || 'original';
    const bilingualOrder = (prev && prev.bilingualOrder === 'target-top')
      ? 'target-top'
      : (podcastLiveState.bilingualOrder === 'target-top' ? 'target-top' : 'original-top');
    const translatedParagraphs = (page.translations && Array.isArray(page.translations[targetLang]))
      ? page.translations[targetLang]
      : [];
    const sameNovelPrev = Boolean(prev && (!prev.id || String(prev.id) === String(doc.id)));
    const keepFilteredPrevVocab = sameNovelPrev
      && Array.isArray(prev.vocabMatches)
      && (prev.vocabMatches.length > 0 || Boolean(prev.vocabFilterLabel || podcastLiveState.vocabFilterLabel));
    const vocabMatches = keepFilteredPrevVocab
      ? prev.vocabMatches
      : ((doc.vocabMatch && Array.isArray(doc.vocabMatch.matches) && doc.vocabMatch.matches.length)
        ? doc.vocabMatch.matches
        : ((sameNovelPrev && Array.isArray(prev.vocabMatches)) ? prev.vocabMatches : []));
    const showVocabPanel = (prev && typeof prev.showVocabPanel === 'boolean')
      ? prev.showVocabPanel
      : (podcastLiveState.showVocabPanel !== false);
    const rawPrevPos = (prev && prev.vocabPanelPosition) ? String(prev.vocabPanelPosition).trim() : '';
    const vocabPanelPosition = ['right', 'left', 'bottom'].includes(rawPrevPos)
      ? rawPrevPos
      : (podcastLiveState.vocabPanelPosition || 'right');
    const vocabFilterLabel = (prev && prev.vocabFilterLabel !== undefined)
      ? String(prev.vocabFilterLabel || '').slice(0, 64)
      : String(podcastLiveState.vocabFilterLabel || '');
    const vocabLibraryLabel = (prev && prev.vocabLibraryLabel)
      ? String(prev.vocabLibraryLabel)
      : (podcastLiveState.vocabLibraryLabel || '词书');
    const pageNotes = Array.isArray(result.pageNotes)
      ? result.pageNotes
      : (Array.isArray(doc.notes) ? doc.notes.filter(nt => nt && Number(nt.pageIndex) === updatedPageIndex) : []);

    podcastLiveState.active = true;
    podcastLiveState.channel = 'novel';
    podcastLiveState.novelData = {
      id: doc.id,
      title: doc.title || (prev && prev.title) || '小说阅读',
      chapterTitle: page.chapterTitle || '',
      pageIndex: updatedPageIndex,
      totalPages,
      paragraphs: Array.isArray(page.paragraphs) ? page.paragraphs : [],
      translatedParagraphs,
      displayMode,
      targetLang,
      bilingualOrder,
      vocabMatches,
      vocabLibraryLabel,
      showVocabPanel,
      vocabPanelPosition,
      vocabFilterLabel,
      pageNotes,
    };
    podcastLiveState.contentVer += 1;
    broadcastLiveEvent('live', {
      channel: 'novel',
      contentVer: podcastLiveState.contentVer,
      canvasVer: podcastLiveState.canvasVer || 0,
      canvasContentVer: liveCanvasFrame.contentVer || 0,
      bilingualOrder,
      showVocabPanel,
      vocabPanelPosition,
      vocabFilterLabel,
      translating: Boolean(podcastLiveState.translating),
      translateStatus: String(podcastLiveState.translateStatus || ''),
    });
    return { novelId: doc.id, pageIndex: updatedPageIndex, totalPages, changed: Boolean(result.changed) };
  } catch (err) {
    console.error('[companion] turnNovelDirect failed:', err && err.message || err);
    return null;
  }
}

function novelSummaryForPatrick() {
  if (!podcastLiveState.active || podcastLiveState.channel !== 'novel' || !podcastLiveState.novelData) {
    return { active: false };
  }
  const n = podcastLiveState.novelData;
  return {
    active: true,
    title: n.title || '',
    pageIndex: Number(n.pageIndex) || 0,
    totalPages: Math.max(1, Number(n.totalPages) || 1),
    translating: Boolean(podcastLiveState.translating),
    translateStatus: String(podcastLiveState.translateStatus || ''),
  };
}

function fmtPodTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = n => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

let podSummaryHighlightCache = { cuesVer: -1, cueIdx: -1, highlights: [] };
function podcastSummaryForPatrick() {
  if (!podcastLiveState.active || podcastLiveState.channel !== 'podcast' || !podcastLiveState.patrickMode) {
    return { active: false };
  }
  const elapsed = podcastLiveState.playing && podcastLiveState.updatedAt
    ? Math.max(0, (Date.now() - podcastLiveState.updatedAt) / 1000) * (Number(podcastLiveState.playbackRate) || 1)
    : 0;
  const audioLiveTime = Math.max(0, (Number(podcastLiveState.currentTime) || 0) + elapsed);
  const liveTime = Math.max(0, audioLiveTime + (Number(podcastLiveState.timeOffset) || 0));
  const cues = Array.isArray(podcastLiveState.cues) ? podcastLiveState.cues : [];
  let cue = null, cueIdx = -1;
  if (!podcastLiveState.adBreak && cues.length) {
    let lo = 0, hi = cues.length - 1, ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((cues[mid].startSec || 0) <= liveTime + 0.15) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    cueIdx = ans;
    cue = cues[ans] || null;
  }
  let primary = podcastLiveState.title || '播客播放中';
  let secondary = '';
  let highlights = [];
  if (podcastLiveState.adBreak) {
    primary = '📢 动态插播广告中';
    secondary = podcastLiveState.adSkipping
      ? '⚡ 正在精准定位广告终点并无缝衔接…'
      : '广告结束后将自动精准对齐下一句官方字幕';
  } else if (podcastLiveState.adSkipping) {
    primary = '📢 动态插播广告中';
    secondary = '⚡ 正在精准定位广告终点并无缝衔接…';
  } else if (cue) {
    const tr = (cue.translations && cue.translations[podcastLiveState.targetLang]) || '';
    const mode = podcastLiveState.displayMode || 'bilingual';
    const order = podcastLiveState.bilingualOrder === 'target-top' ? 'target-top' : 'original-top';
    if (mode === 'original' || mode === 'en') {
      primary = cue.text || '';
      secondary = '';
    } else if (mode === 'target' || mode === 'zh') {
      primary = tr || cue.text || '';
      secondary = '';
    } else if (order === 'target-top' && tr) {
      primary = tr;
      secondary = cue.text || '';
    } else {
      primary = cue.text || '';
      secondary = tr || '';
    }
    if (podSummaryHighlightCache.cuesVer === podcastLiveState.cuesVer && podSummaryHighlightCache.cueIdx === cueIdx) {
      highlights = podSummaryHighlightCache.highlights;
    } else {
      const dict = podcastLiveState.vocabDict || {};
      const seen = new Set();
      const re = /[A-Za-z][A-Za-z'-]{1,}/g;
      let m;
      while ((m = re.exec(String(cue.text || ''))) !== null) {
        const k = m[0].toLowerCase();
        if (dict[k] && !seen.has(k)) {
          seen.add(k);
          highlights.push(dict[k].word || m[0]);
          if (highlights.length >= 6) break;
        }
      }
      podSummaryHighlightCache = { cuesVer: podcastLiveState.cuesVer, cueIdx, highlights };
    }
  } else {
    secondary = '当前单集暂无字幕，可在 WordPaper 中一键提取或抓取字幕';
  }
  const lastEnd = cues.length ? (cues[cues.length - 1].endSec || 0) : 0;
  const dur = Math.max(Number(podcastLiveState.durationSec) || 0, lastEnd, audioLiveTime);
  return {
    active: true,
    podcastId: podcastLiveState.podcastId || '',
    playing: Boolean(podcastLiveState.playing),
    adBreak: Boolean(podcastLiveState.adBreak),
    adSkipping: Boolean(podcastLiveState.adSkipping),
    adSkipNotice: String(podcastLiveState.adSkipNotice || ''),
    translating: Boolean(podcastLiveState.translating),
    translateStatus: String(podcastLiveState.translateStatus || ''),
    title: podcastLiveState.title || '',
    showTitle: podcastLiveState.showTitle || '',
    primary: String(primary).slice(0, 220),
    secondary: String(secondary).slice(0, 220),
    highlights,
    timeLabel: dur > 0 ? `${fmtPodTime(audioLiveTime)} / ${fmtPodTime(dur)}` : fmtPodTime(audioLiveTime),
    progress: dur > 0 ? Math.max(0, Math.min(1, audioLiveTime / dur)) : 0,
  };
}

function buildLiveWallpaperJXA() {
  return jxaTemplates.buildLiveWallpaperJXA({ port: CFG.port, ownerPid: String(process.pid) });
}

function stopLiveWallpaperWindow() {
  if (liveWallpaperChild) { try { liveWallpaperChild.kill(); } catch {} liveWallpaperChild = null; }
}

function startLiveWallpaperWindow() {
  if (!isMac) return { ok: false, error: 'not mac' };
  if (process.env.WORDPAPER_TEST_MODE === '1' || CFG.autoSetWallpaper === false) return { ok: false, skipped: true };
  if (liveWallpaperChild) {
    let alive = false;
    try { process.kill(liveWallpaperChild.pid, 0); alive = true; } catch {}
    if (alive) return { ok: true, already: true };
    liveWallpaperChild = null;
  }
  const scriptPath = path.join(os.tmpdir(), `dw_live_wallpaper-${process.pid}.jxa.js`);
  try { fs.writeFileSync(scriptPath, buildLiveWallpaperJXA()); }
  catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  const { spawn } = require('child_process');
  const errPath = path.join(os.tmpdir(), `dw_live_wallpaper-${process.pid}.err.log`);
  let errFd = 'ignore';
  try { errFd = fs.openSync(errPath, 'a'); } catch {}
  const child = liveWallpaperChild = spawn('osascript', ['-l', 'JavaScript', scriptPath], { stdio: ['ignore', 'ignore', errFd] });
  if (typeof errFd === 'number') { try { fs.closeSync(errFd); } catch {} }
  child.on('exit', () => { if (liveWallpaperChild === child) liveWallpaperChild = null; });
  child.unref();
  return { ok: true, script: scriptPath };
}

/* ---------------- global hotkey (zero-dep, via a JXA event monitor) ------- */
/* A dedicated osascript listener stays alive while the companion runs. Global
 * key monitors need the host process to be Accessibility-trusted (System
 * Settings → 隐私与安全性 → 辅助功能 → add osascript / your terminal), else the
 * events never arrive — the pet click still works without it. */
const { FLAG_CTRL, FLAG_OPT, FLAG_SHIFT, FLAG_CMD, buildHotkeyJXA } = jxaTemplates;
let hotkeyChild = null;
let hotkeyAlive = false;
function hotkeyStatus() {
  let beat = { events: 0, fires: 0 };
  try { beat = Object.assign(beat, JSON.parse(fs.readFileSync('/tmp/dw_hotkey_beat.json', 'utf8'))); } catch {}
  return { enabled: CFG.hotkeyEnabled !== false, alive: hotkeyAlive, events: beat.events || 0, fires: beat.fires || 0 };
}
function startHotkey() {
  if (!isMac || !CFG.hotkeyEnabled) return;
  if (hotkeyChild) { try { hotkeyChild.kill(); } catch {} hotkeyChild = null; }
  const fwd = parseHotkey(CFG.hotkey || 'ctrl+alt+w');
  if (!fwd) { console.log('[companion] 快捷键配置无法识别，已跳过：' + CFG.hotkey); return; }
  const back = parseHotkey(CFG.hotkeyBack || 'ctrl+alt+shift+w');
  const combos = [{ keyCode: fwd.keyCode, mask: fwd.mask, dir: 1 }];
  if (back) combos.push({ keyCode: back.keyCode, mask: back.mask, dir: -1 });
  const scriptPath = path.join(os.tmpdir(), 'dw_hotkey.jxa.js');
  try { fs.writeFileSync(scriptPath, buildHotkeyJXA(combos, CFG.port)); } catch (err) { console.error('[companion] hotkey script failed:', err.message); return; }
  const { spawn } = require('child_process');
  hotkeyChild = spawn('osascript', ['-l', 'JavaScript', scriptPath], { stdio: 'ignore' });
  hotkeyChild.on('error', () => { hotkeyChild = null; hotkeyAlive = false; });
  hotkeyChild.unref();
  hotkeyAlive = true;
  const label = fwd.label + (back ? ' / ' + back.label : '');
  console.log(`[companion] 全局快捷键已开启：${label}（需在 系统设置→隐私与安全性→输入监控 里给 osascript 才生效，否则热键无响应）`);
}

/* ---------------- menu bar item (zero-dep, via a JXA status item) --------
 * 常驻菜单栏「词」图标 = App 正在运行的可见指示。菜单提供:
 *   召唤/隐藏小词灵 · 换一组词 · 记忆复习本 · 打开控制面板 ·
 *   检查更新/一键更新(独立版) · 退出 WordPaper
 * 点击经 127.0.0.1:PORT/menu.php 回到本进程执行;菜单内容 10s 刷新一次 +
 * 每次命令完成后立即刷新。菜单栏脚本随伴侣进程存活,server 死亡时伴侣
 * follow-server 自杀,图标随 App 一同消失(不再有「看不见的僵尸实例」)。 */
/* 把只读导出请求转给主服务(同机回环)。严格限定 GET/HEAD + 归一化精确白名单 + Origin 校验与透传。 */
// proxyToMainApi & EXPORT_PROXY_ALLOWLIST provided by lib/companion/security-http.js

function serverBase() {
  // 探测/内部调用一律 127.0.0.1,绝不用 localhost:Node 会先试 ::1,而主服务
  // 只听 127.0.0.1 —— 双栈解析差异曾让 followServer 连续拒连误判「主服务已死」,
  // 伴侣在主服务健康时自杀(小词灵消失、壁纸停更的真实事故)。
  const origin = localWebOrigin(CFG.webOrigin);
  if (origin) return origin.replace('//localhost:', '//127.0.0.1:');
  return `http://127.0.0.1:${new URL(CFG.webOrigin || 'http://localhost:8770').port || 8770}`;
}

const buildMenuBarJXA = jxaTemplates.buildMenuBarJXA;

let menuBarChild = null;
function stopMenuBar() {
  if (menuBarChild) {
    try { menuBarChild.kill(); } catch {}
    menuBarChild = null;
  }
  try { fs.unlinkSync(path.join(os.tmpdir(), `dw_menubar-${process.pid}.jxa.js`)); } catch {}
}
function startMenuBar() {
  if (!isMac || menuBarChild) return;
  // 每个伴侣写自己的脚本副本(PID 烙进去),不共用 /tmp 同名文件 —— 共享文件
  // 会让旧实例的菜单栏读到新 PORT,对着新实例显示幽灵图标(双图标 bug)。
  const scriptPath = path.join(os.tmpdir(), `dw_menubar-${process.pid}.jxa.js`);
  try { fs.writeFileSync(scriptPath, buildMenuBarJXA(CFG.port, process.pid)); } catch (err) { console.error('[companion] menubar script failed:', err.message); return; }
  const { spawn } = require('child_process');
  // stderr 丢弃('ignore')而非 pipe:父进程死后没人读管道,子进程写满 64KB
  // 缓冲会整体冻结(定时器停摆,失联自毁永远跑不到 → 幽灵图标)。
  // stdio 'ignore' 时 child.stderr 为 null —— 不能再 .on('data')(真实崩溃:
  // TypeError 阻断伴侣启动,小词灵直接消失)。
  const child = menuBarChild = spawn('osascript', ['-l', 'JavaScript', scriptPath], { stdio: ['ignore', 'ignore', 'ignore'] });
  const clear = () => { if (menuBarChild === child) menuBarChild = null; };
  child.on('error', clear);
  child.on('exit', clear);
  menuBarChild.unref();
  console.log('[companion] 菜单栏图标已显示:小词灵/换一组/记忆本/检查更新/退出 都在这里');
}

/* 菜单栏命令与状态(仅本机回环,见 /menu.php) */
let updateState = { current: BUNDLED_VERSION, applying: false, target: '', error: '', checked: false, available: false, latest: '', checkedAt: 0 };
function menuStatusPayload() {
  return {
    ok: true,
    ownerPid: process.pid,   // 菜单栏 JXA 靠它校验归属:对不上号 = 我是幽灵,自毁
    ...petWindowStatus(),
    appMode: APP_MODE,
    version: BUNDLED_VERSION,
    dark: petSkin(CFG.uiTheme).dark === true,
    selectedVoice: selectedVoice().id,
    web: localWebOrigin(CFG.webOrigin) || `http://localhost:${serverWebPort()}`,
    update: updateState,
  };
}
function serverWebPort() {
  try { return Number(new URL(CFG.webOrigin).port) || 8770; } catch { return 8770; }
}
/* Shared server state keeps menu updates in sync with browser installs. */
function fetchServerJson(endpoint, cb, timeout = 15000) {
  let settled = false;
  const done = (error, value) => { if (!settled) { settled = true; cb(error, value); } };
  const req = http.get(`${serverBase()}${endpoint}`, {
    timeout, headers: { 'X-WordPaper-Local': '1' },
  }, res => {
    let body = '';
    res.on('data', c => { body += c; });
    res.on('error', done);
    res.on('end', () => {
      if (res.statusCode !== 200) return done(new Error('主服务返回 ' + res.statusCode));
      let data;
      try { data = JSON.parse(body); } catch (e) { return done(e); }
      done(null, data);
    });
  });
  req.on('error', done);
  req.on('timeout', () => req.destroy(new Error('超时')));
}
// Release discovery may fall back from a rate-limited API to official asset
// checks. Do not time out the local menu request before that bounded work ends.
function fetchServerUpdate(cb) { fetchServerJson('/api/update/check?refresh=1', cb, 90000); }
let menuUpdatePending = false;
let menuStatusPending = false;
function syncMenuUpdate() {
  if (!APP_MODE || menuStatusPending || menuUpdatePending) return;
  menuStatusPending = true;
  fetchServerJson('/api/update/status-local', (err, info) => {
    menuStatusPending = false;
    if (!err && !menuUpdatePending) Object.assign(updateState, info);
  });
}
function handleMenuCommand(cmd, res) {
  const jsonOut = (value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  switch (cmd) {
    case 'workspace-home':
    case 'workspace-memory':
      return openWorkspace(cmd === 'workspace-memory' ? '/?openMemory=1' : '/', (error, opened) => {
        if (error) console.error('[companion] workspace navigation failed:', error.message);
        jsonOut(error ? { ok: false, error: '无法打开 WordPaper，请重新启动 App' } : { ok: true, opened }, error ? 500 : 200);
      });
    case 'pet-open':
      try { fs.unlinkSync(PET_CLOSED_PATH); } catch {}
      if (!petWindowStatus().pet) startPet();
      return jsonOut({ ok: true, ...petWindowStatus() });
    case 'pet-close':
      try { fs.writeFileSync(PET_CLOSED_PATH, '1'); } catch {}
      stopPetAll();
      return jsonOut({ ok: true, ...petWindowStatus() });
    case 'pet-mode':   // 菜单栏:两种形态互切
      return setPetMode(CFG.petMode === 'patrick' ? 'card' : 'patrick', err => jsonOut(err ? { ok: false, error: err.message } : { ok: true, ...petWindowStatus() }, err ? 500 : 200));
    case 'next': {
      const now = Date.now();
      if (now - lastAdvanceAt >= 500) { lastAdvanceAt = now; bumpDelta(1); if (advancing) pendingDir = 1; else runAdvance(1); }
      return jsonOut({ ok: true });
    }
    case 'update-check': {
      if (!APP_MODE || !BUNDLED_VERSION) return jsonOut({ ok: false, error: '开发模式不支持检查更新' });
      fetchServerUpdate((err, info) => {
        if (err) { updateState.error = '无法连接主服务'; }
        else {
          updateState.error = '';
          updateState.available = info.available; updateState.latest = info.latest;
          updateState.current = info.current || BUNDLED_VERSION; updateState.checked = !!info.checked; updateState.checkedAt = Date.now();
          if (!info.checked) updateState.error = '暂时无法检查更新，请稍后重试';
        }
      });
      return jsonOut({ ok: true, checking: true });
    }
    case 'update-apply': {
      if (!APP_MODE || !BUNDLED_VERSION) return jsonOut({ ok: false, error: '开发模式不支持内置更新' });
      if (updateState.applying || menuUpdatePending) return jsonOut({ ok: true, applying: true });
      menuUpdatePending = true;
      fetchServerUpdate((err, info) => {
        if (err || !info.available) {
          menuUpdatePending = false;
          updateState.error = err ? '无法连接主服务' : '没有可用的新版本';
          return;
        }
        updateState.applying = true; updateState.error = ''; updateState.target = info.latest;
        const req = http.request(`${serverBase()}/api/update/apply-local`, { method: 'POST', timeout: 15000, headers: { 'X-WordPaper-Local': '1' } }, resp => {
          resp.resume();
          resp.on('end', () => {
            menuUpdatePending = false;
            if (resp.statusCode !== 200) { updateState.applying = false; updateState.error = '主服务拒绝更新(' + resp.statusCode + ')'; }
            syncMenuUpdate();
          });
        });
        req.on('error', () => { menuUpdatePending = false; updateState.applying = false; updateState.error = '更新请求失败'; });
        req.on('timeout', () => req.destroy(new Error('更新请求超时')));
        req.end();
      });
      return jsonOut({ ok: true, applying: true });
    }
    case 'quit': {
      console.log('[companion] 收到菜单栏退出命令:请求主服务一同退出');
      const req = http.request(`${serverBase()}/api/quit`, { method: 'POST', timeout: 8000, headers: { 'X-WordPaper-Local': '1' } }, resp => resp.resume());
      req.on('error', () => {});
      req.end();
      // server 会自行 shutdown;无论如何本进程稍后自杀,避免孤儿图标
      setTimeout(stopCompanion, 1500).unref();
      return jsonOut({ ok: true, quitting: true });
    }
    default:
      res.writeHead(400); return res.end();
  }
}

/* follow-server:主服务一旦死亡,伴侣在 3 个探测周期内跟随退出 —— 服务链
 * 的生命周期由 server 决定(launcher wait server)。这也是应用内更新重启链
 * 得以在**旧 launcher**上成立的关键:更新后 server 退出 → 伴侣退出 → 旧
 * launcher 的 wait 返回 → 看到重启旗标 → 重入拉起新版本。
 * 的生命周期由 server 决定(launcher wait server)。这也是应用内更新重启链
 * 得以在**旧 launcher**上成立的关键:更新后 server 退出 → 伴侣退出 → 旧
 * launcher 的 wait 返回 → 看到重启旗标 → 重入拉起新版本。
 * 闸门:独立版(APP_MODE)恒开;开发目录手动跑伴侣不开(防误杀)。 */
let serverMissCount = 0;
function followServer() {
  if (!APP_MODE && process.env.WORDPAPER_FOLLOW_SERVER !== '1') return;
  const req = http.get(`${serverBase()}/healthz`, { timeout: 4000 }, res => {
    res.resume();
    serverMissCount = 0;
  });
  req.on('error', () => {
    serverMissCount++;
    if (serverMissCount >= 3) {
      console.log('[companion] 主服务已退出,伴侣跟随退出(服务链由 launcher 接管)');
      stopCompanion();
    }
  });
  req.on('timeout', () => req.destroy(new Error('healthz 超时')));
}

function stopCompanion() {
  stopLiveWallpaperWindow();
  stopPetAll();
  if (autoQuizTimer) { clearInterval(autoQuizTimer); autoQuizTimer = null; }
  stopMenuBar();
  if (hotkeyChild) { try { hotkeyChild.kill(); } catch {} }
  closeSharedSrsDb();
  process.exit(0);
}

/* Render the pet card PNG at a given size (shared by spawn + live resize +
 * shape change). sips is fast (~50ms), so it can run during a resize drag.
 * Serialized: concurrent POSTs during a fast drag would otherwise race on the
 * same /tmp/dw_pet.png and leave a half-written (blank / partial) image. */
let petRenderBusy = false;
let petRenderPending = null;   // {W,H,cbs:[]} — only the latest size is kept
let lastPetSig = '';
function petContentSig(words, w, h) {
  const keys = (words || []).map(petWordKey).join('\n');
  const rems = (CFG.reminders || []).map(r => (r && r.text) + '\t' + (r && r.time)).join('\n');
  return w + 'x' + h + '|' + (CFG.uiTheme || '') + '|' + keys + '|' + rems;
}
function renderPetPng(W, H, cb) {
  if (petRenderBusy) {
    if (!petRenderPending) petRenderPending = { W, H, cbs: [] };
    else { petRenderPending.W = W; petRenderPending.H = H; }
    if (cb) petRenderPending.cbs.push(cb);
    return;
  }
  petRenderBusy = true;
  const doOne = (w, h, cbs) => {
    const picked = petFirstPassWords();
    petWords = picked;
    const pngPath = path.join(os.tmpdir(), `dw_pet-${process.pid}.png`);
    const sig = petContentSig(picked, w, h);
    const done = (err) => {
      if (!err) lastPetSig = sig;
      for (const c of cbs) { try { c(err); } catch {} }
      if (petRenderPending) {
        const p = petRenderPending; petRenderPending = null;
        doOne(p.W, p.H, p.cbs);
      } else {
        petRenderBusy = false;
      }
    };
    // Same words and size already on disk: skip sips. Resize and word clicks
    // change the signature, so they still rasterize.
    if (sig === lastPetSig && fs.existsSync(pngPath)) return done(null);
    const svg = buildPetSVG(picked, CFG.reminders || [], CFG.uiTheme, w, h);
    rasterizeSVG(svg, pngPath, w * 2, h * 2, done);
  };
  doOne(W, H, cb ? [cb] : []);
}

function resolvePetSize() {
  const saved = state.petSize;
  const defH = Math.min(MAX_PET, 90 + petSlotCount() * 46 + (CFG.reminders && CFG.reminders.length ? 90 : 0) + PET_FOOTER_H);
  const oversized = saved && (saved.w > MAX_PET || saved.h > MAX_PET);
  const w = oversized ? 360 : ((saved && saved.w) ? Math.max(MIN_PET_W, Math.min(MAX_PET, saved.w)) : 320);
  const h = oversized ? Math.min(MAX_PET, defH) : ((saved && saved.h) ? Math.max(MIN_PET_H, Math.min(MAX_PET, saved.h)) : defH);
  if (oversized) { state.petSize = { w, h }; saveState(); }
  return { w, h };
}

/* 形态切换:card ⇄ patrick。config 持久化(CFG.petMode);重启伴侣保持上次形态。 */
function setPetMode(mode, cb) {
  if (!PET_MODES.has(mode)) return cb && cb(new Error('bad mode'));
  const previous = CFG.petMode;
  if (previous !== mode) {
    CFG.petMode = mode;
    if (!saveConfig()) { CFG.petMode = previous; return cb && cb(new Error('无法保存桌面形态')); }
    stopPetAll();
  }
  if (mode === 'patrick' && (petChild || petStarting)) stopPet();
  if (mode === 'card' && patrickChild) stopPetAll();
  if (!petWindowStatus().pet && !fs.existsSync(PET_CLOSED_PATH)) startPet();
  if (cb) cb(null, previous !== mode);
}

/* 伴侣 → 派大星窗命令队列(单向;窗口 0.8s 轮询 /pet-patrick.json)。 */
let patrickCmdSeq = 0;
const patrickCmds = [];
function pushPatrickCmd(cmd) {
  patrickCmdSeq++;
  patrickCmds.push(Object.assign({ seq: patrickCmdSeq }, cmd));
  if (patrickCmds.length > 20) patrickCmds.splice(0, patrickCmds.length - 20);
}
/* 朗读气泡与题卡共存。会话 id 贯穿渲染、上屏确认、音频回调和收起,
 * 连点重播/换题时,旧的 sips、TTS 或完成回调都不能影响新气泡。 */
let speakCardState = null;
let speakSequence = 0;
function finishSpeakCard(reason = 'done') {
  const speech = speakCardState;
  if (!speech) return;
  speakCardState = null;
  clearTimeout(speech.timer);
  const resumeQuizMs = speech.resultHeld && displayedQuiz?.id === speech.quizId && !displayedQuiz.hold ? QUIZ_RESULT_DWELL_MS : 0;
  if (resumeQuizMs) scheduleQuizResultDismiss(displayedQuiz, resumeQuizMs);
  pushPatrickCmd({ cmd: 'speak-end', id: speech.id, reason, resumeQuizMs });
  try { fs.unlinkSync(CARD_PNG.speak); } catch {}
}
function patrickSpeakWord(index, quizId, options = {}) {
  const q = patrickQuizState || displayedQuiz;
  if (quizId && (!q || q.id !== quizId)) return { ok: false, error: 'stale-quiz' };
  if (!featureOn('betaPatrickVoice')) return { ok: false, error: 'voice-disabled' };
  const words = q ? [] : petFirstPassWords();
  const word = q ? q.word : words[Math.max(0, Math.min(index || 0, words.length - 1))];
  if (!word) return { ok: false, error: 'no-word' };
  const library = q ? q.library : CFG.library;
  const userId = q?.srsUserId || modelAccount();
  if (q?.srsUserId && modelAccount() !== userId) return { ok: false, error: 'stale-account' };
  const examples = examplesForWord(library, word, userId);
  const previousIndex = q ? q.exampleIndex || 0 : Number.isInteger(options.exampleIndex) ? options.exampleIndex : 0;
  const canGenerate = wordExamples.supports(library,word);
  const lastIndex = Math.max(0,examples.length - (canGenerate ? 0 : 1));
  const exampleIndex = examples.length ? Math.max(0,Math.min(lastIndex,previousIndex+(options.exampleDelta||0))) : 0;
  const choice = canGenerate && examples.length>0 && exampleIndex===examples.length;
  const generate = canGenerate && (!examples.length || (choice && (options.generate || options.exampleDelta>0 && previousIndex>=examples.length)));
  const example = examples[exampleIndex] || null;
  if (q) q.exampleIndex = exampleIndex;
  ttsStopNow();
  const speech = speakCardState = {
    id: `${process.pid}-speech-${++speakSequence}`, word, example,
    voiceId: selectedVoice().id, part: -1, audioIssued: false,
    quizId: q ? q.id : null, ready: false, started: false,
    library, wordIndex: index || 0, wordKey: petWordKey(word), exampleIndex, exampleCount: examples.length,
    userId, examplePending: generate && !!userId, exampleChoice: choice && !generate,
    exampleError: generate && !userId ? '请先登录并绑定模型接口，再生成例句。' : '',
    examples, canGenerate,
    exampleShown: !!example, wordFinished: false,
    resultHeld: !!q && q.pickedIndex >= 0 && !q.hold,
  };
  if (speech.resultHeld) quizResultUntil = Date.now() + 120000;
  // 只作进程失联/异常的兜底;正常收起完全由 afplay 的完成回调驱动。
  speech.timer = setTimeout(() => { if (speakCardState === speech) ttsStopNow('error'); }, 120000);
  speech.timer.unref?.();
  renderSpeakCard(speech);
  prewarmEdge(word.word, speech.voiceId);
  if (example?.en) prewarmEdge(example.en, speech.voiceId);
  if (speech.examplePending) fillSpeakExample(speech);
  return { ok: true, id: speech.id, word: word.word, hasExample: !!example?.en, exampleIndex, exampleCount: examples.length, examplePending: speech.examplePending, exampleChoice:speech.exampleChoice };
}
async function fillSpeakExample(speech) {
  let example, error;
  try { example = await generatedExamples.ensure(speech.userId, speech.library, speech.word,
    {additional:speech.examples.length>0,avoid:speech.examples.map(value=>value.en)}); }
  catch (failure) { error = failure.message; }
  // Saving is useful even after navigation; displaying or speaking a stale result is not.
  if (speakCardState !== speech) return;
  if (modelAccount() !== speech.userId) { ttsStopNow(); return; }
  speech.examplePending = false;
  speech.exampleError = error || '';
  if (example) {
    const existing=speech.examples.findIndex(value=>value.en===example.en);
    if(existing<0)speech.examples.push(example);
    speech.example = example; speech.exampleCount = speech.examples.length;
    speech.exampleIndex = existing<0 ? speech.examples.length-1 : existing; speech.exampleShown = false;
    if(displayedQuiz?.id===speech.quizId)displayedQuiz.exampleIndex=speech.exampleIndex;
    prewarmEdge(example.en, speech.voiceId);
    if (patrickVisible) pushPatrickCmd({ cmd: 'words', words: petWordsForPatrick(), keys: currentPetKeys() });
  }
  renderSpeakCard(speech, true);
}
function startSpeakCardAudio(id, version) {
  const speech = speakCardState;
  if (!speech || speech.id !== id || !speech.ready || (version != null && version !== speech.renderVersion)) return false;
  if(speech.exampleChoice || speech.exampleError && speech.wordFinished){
    speech.started=true;
    pushPatrickCmd({cmd:'speak-phase',id:speech.id,phase:speech.exampleChoice?'choice':'error'});
    return true;
  }
  if (speech.example && !speech.exampleShown) {
    if (version !== speech.renderVersion) return false;
    speech.exampleShown = true;
  }
  if (speech.started) {
    if (speech.wordFinished && speech.part === 0 && !speech.audioIssued) {
      if (speech.example?.en) { prepareSpeakPart(speech, 1); return true; }
      if (!speech.examplePending) finishSpeakCard('done');
    }
    return false;
  }
  if (speech.quizId && displayedQuiz?.id !== speech.quizId) { ttsStopNow(); return false; }
  speech.started = true;
  prepareSpeakPart(speech,0);
  return true;
}
function prepareSpeakPart(speech,part) {
  speech.part = part; speech.audioIssued = false;
  const text = part ? speech.example.en : speech.word.word;
  prepareSpeech(text,speech.voiceId,(err,audio)=>{
    if (speakCardState !== speech || speech.part !== part) return;
    if (err) { ttsStopNow('error'); return; }
    speech.audioIssued = true;
    pushPatrickCmd({cmd:'speak-audio',id:speech.id,part,phase:part?'example':'word',
      file:audio.file,cues:audio.cues,fallback:audio.fallback});
  });
}
function completeSpeakPart(id,part,error) {
  const speech = speakCardState;
  if (!speech || speech.id !== id || speech.part !== part || !speech.audioIssued) return false;
  speech.audioIssued = false;
  if (error) ttsStopNow('error');
  else if (part === 0) {
    speech.wordFinished = true;
    if (speech.example?.en && speech.exampleShown) prepareSpeakPart(speech,1);
    else if (speech.examplePending || speech.example?.en) pushPatrickCmd({cmd:'speak-phase', id:speech.id, phase:'generating'});
    else if(speech.exampleError)pushPatrickCmd({cmd:'speak-phase',id:speech.id,phase:'error'});
    else finishSpeakCard();
  } else finishSpeakCard();
  return true;
}
let answerCardState = null;
function renderAnswerCard() {
  if (!answerCardState) return;
  const svg = buildAnswerSVG(answerCardState.word, answerCardState.answer, petSkin(CFG.uiTheme).dark === true);
  const svgPath = CARD_PNG.answer.replace(/\.png$/, '.svg');
  const pngPath = CARD_PNG.answer;
  try { fs.writeFileSync(svgPath, svg); } catch { return; }
  execFile('sips', ['-s', 'format', 'png', svgPath, '--out', pngPath], { timeout: 20000 }, (err) => {
    try { fs.unlinkSync(svgPath); } catch {}
    if (err) console.error('[companion] 回答卡渲染失败:', err.message);
  });
}
function renderSpeakCard(speech, refreshOnly = false) {
  const revision = speech.renderVersion = (speech.renderVersion || 0) + 1;
  const update = refreshOnly && speech.ready;
  const out = buildSpeakSVG(speech.word, speech.example, petSkin(CFG.uiTheme).dark === true, true,
    { index: speech.exampleIndex, count: speech.exampleCount, pending: speech.examplePending, error: speech.exampleError,
      choice:speech.exampleChoice, canGenerate:speech.canGenerate });
  const pngPath = CARD_PNG.speak.replace(/\.png$/, `-${speakSequence}-${revision}.png`);
  const svgPath = pngPath.replace(/\.png$/, '.svg');
  try { fs.writeFileSync(svgPath, out.svg); } catch { finishSpeakCard('error'); return; }
  execFile('sips', ['-s', 'format', 'png', svgPath, '--out', pngPath], { timeout: 20000 }, (err) => {
    try { fs.unlinkSync(svgPath); } catch {}
    if (err || speakCardState !== speech || speech.renderVersion !== revision) {
      try { fs.unlinkSync(pngPath); } catch {}
      if (err && speakCardState === speech && speech.renderVersion === revision) finishSpeakCard('error');
      return;
    }
    try {
      fs.renameSync(pngPath, CARD_PNG.speak);
      speech.ready = true;
      pushPatrickCmd({ cmd: update ? 'speak-update' : 'speak-card', id: speech.id, version: revision, quizId: speech.quizId, holdResult: speech.resultHeld,
        wordKey: speech.wordKey, wordIndex: speech.wordIndex, exampleIndex: speech.exampleIndex, exampleCount: speech.exampleCount, ...out.geom });
    } catch { finishSpeakCard('error'); }
  });
}



/* Models are selected by the account captured at request start. Never fall
 * back to another user's key or the old machine-wide magpie.json. */
const accountAI = require('./lib/ai-model');
const modelRequests = new Set();
function modelAccount(req) {
  const db = openSrsDb();
  if (!db) return null;
  try {
    const header = Number(req?.headers['x-wordpaper-user-id']);
    return Number.isSafeInteger(header) && header > 0
      ? (db.prepare('SELECT id FROM users WHERE id=?').get(header)?.id || null) : activeUserId(db);
  } finally { db.close(); }
}
async function accountCompletion(messages, options = {}) {
  const db = openSrsDb();
  if (!db) throw accountAI.failure('model_not_configured', '请先登录账号并在「模型接口」中绑定模型或连接 Magpie。', 409);
  let userId, config, connection;
  try {
    userId = Object.hasOwn(options, 'userId') ? options.userId : activeUserId(db);
    if (!userId || !db.prepare('SELECT id FROM users WHERE id=?').get(userId)) throw accountAI.failure('account_required', '请先登录当前账号。', 401);
    const raw = db.prepare("SELECT value FROM app_meta WHERE key='upstream_pairing'").get()?.value;
    if (raw) connection = JSON.parse(raw);
    if (connection && connection.localUserId !== userId) throw accountAI.failure('account_mismatch', '请重新登录当前同步账号。', 403);
    const store = accountAI.createModelStore(db, process.env.WORDPAPER_DATA_DIR || path.join(os.homedir(), '.wordpaper'));
    if (store.summary(userId).configured) {
      config = store.get(userId);
    } else if (!connection) {
      config = store.get(userId);
    }
  } finally { db.close(); }
  if (modelRequests.has(userId)) throw accountAI.failure('model_busy', '上一个模型请求仍在处理中，请稍候。', 429);
  modelRequests.add(userId);
  try {
    return config
      ? await accountAI.complete(config, messages, { allowPrivate: true, maxTokens: options.maxTokens || 1000 })
      : await require('./lib/model-pairing').pairedCompletion(connection, messages, options.maxTokens || 1000);
  } finally { modelRequests.delete(userId); }
}
/* 提问建议:针对当前在背的词,给几个「一问就学到东西」的角度。
 * 固定模板 × 当前词,离线生成(不耗 API);点击即填入输入框。
 * 用户要的是「不知道怎么问」时的引导,所以每条都带具体角度而不是泛泛的「什么意思」。 */
function chatSuggestions() {
  const words = petFirstPassWords().slice(0, 6);
  const first = words[0] && words[0].word ? words[0].word : '';
  if (!first) return [];
  const out = [];
  const add = (label, q) => { if (!out.some(o => o.q === q)) out.push({ label, q }); };
  add('怎么记住它', `"${first}" 有什么好记的记忆法？拆词根或者联想都行`);
  add('常见搭配', `"${first}" 最常用的搭配有哪些？给两三个例子`);
  add('区别', `"${first}" 和意思相近的词有什么区别？容易在哪儿用错`);
  add('造个句子', `用 "${first}" 造三个不同场景的英文句子，附中文`);
  if (words[1]) add('串起来造句', `用 "${first}" 和 "${words[1].word}" 一起造一句英文`);
  if (words[2]) add('一起记', `"${first}"、"${words[1] ? words[1].word + '”、' : ''}"${words[2].word}" 这三个词怎么一起记？`);
  return out;
}

/* ── 对话管理(多会话)──────────────────────────────────────
 * 结构:state.chatSessions = [{ id, title, createdAt, updatedAt, messages:[{role,content,at}] }]
 *  - 按日期分组由前端做(用 updatedAt),服务端只保证顺序与上限。
 *  - 老数据(state.chatHistory 单条数组)在读取时自动迁移成第一个会话,不丢历史。
 *  - 上限:每个会话 200 条,总共 100 个会话(超出丢最旧的)。
 *  - state.chatSessionId 记住「上次在聊的那个」,重开浮窗接着聊。 */
const CHAT_MAX_MESSAGES = 200;
const CHAT_MAX_SESSIONS = 100;
function chatSessions() {
  if (!Array.isArray(state.chatSessions)) {
    const legacy = Array.isArray(state.chatHistory) ? state.chatHistory : [];
    state.chatSessions = legacy.length ? [{
      id: 's' + Date.now().toString(36),
      title: chatTitleFrom(legacy),
      createdAt: Number(legacy[0] && legacy[0].at) || Date.now(),
      updatedAt: Number(legacy[legacy.length - 1] && legacy[legacy.length - 1].at) || Date.now(),
      messages: legacy.map(m => ({ role: m.role, content: m.content, at: Number(m.at) || Date.now() })),
    }] : [];
    if (state.chatSessions.length && !state.chatSessionId) state.chatSessionId = state.chatSessions[0].id;
    delete state.chatHistory;      // 迁移完就删掉旧字段,避免两份数据打架
    saveState();
  }
  return state.chatSessions;
}
/* 用第一条用户消息给会话起个默认名字(和大多数聊天软件一致)。 */
function chatTitleFrom(messages) {
  const first = (messages || []).find(m => m && m.role === 'user' && m.content);
  if (!first) return '新对话';
  const t = String(first.content).replace(/\s+/g, ' ').trim();
  return t.length > 24 ? t.slice(0, 23) + '…' : (t || '新对话');
}
function activeChatSession(create) {
  const list = chatSessions();
  let s = list.find(x => x.id === state.chatSessionId);
  if (!s && create) {
    s = { id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: '新对话', createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
    list.push(s);
    state.chatSessionId = s.id;
    trimChatSessions();
    saveState();
  }
  return s || null;
}
function trimChatSessions() {
  const list = chatSessions();
  list.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  if (list.length > CHAT_MAX_SESSIONS) list.length = CHAT_MAX_SESSIONS;
  state.chatSessions = list;
}
function chatSessionSummary(s) {
  const msgs = Array.isArray(s.messages) ? s.messages : [];
  return {
    id: s.id,
    title: s.title || chatTitleFrom(msgs),
    createdAt: Number(s.createdAt) || 0,
    updatedAt: Number(s.updatedAt) || 0,
    count: msgs.length,
    preview: (msgs.filter(m => m.role === 'user').pop() || {}).content || '',
  };
}
/* 会话导出:Markdown(好读、好贴)或 JSON(完整、可再导入)。 */
function chatExportMarkdown(sessions) {
  const lines = [];
  sessions.forEach(s => {
    const when = new Date(Number(s.updatedAt) || Date.now());
    lines.push(`# ${s.title || '新对话'}`);
    lines.push('');
    lines.push(`> ${when.toLocaleString('zh-CN')} · ${(s.messages || []).length} 条消息`);
    lines.push('');
    (s.messages || []).forEach(m => {
      lines.push(`**${m.role === 'user' ? '我' : '派大星'}**：`);
      lines.push('');
      lines.push(String(m.content || ''));
      lines.push('');
    });
    lines.push('---');
    lines.push('');
  });
  return lines.join('\n');
}

/* 多轮对话(带历史)。历史存在 state.chatHistory,最多保留 40 条。
 * 系统提示里带上当前单词,让它知道用户在背什么。 */
function chatWithMagpie(userMessage, cb, userId) {
  if (!userId) return cb('', '请先登录当前账号。');
  const sess = activeChatSession(true);
  if (!sess) return cb && cb('', 'no-session');
  if (!Array.isArray(sess.messages)) sess.messages = [];
  const words = petFirstPassWords();
  const cur = words[0] || {};
  const sys = [
    '你是派大星,一个陪用户背单词的桌面宠物,说话轻松口语化,中文回答,通常不超过三句话。',
    cur.word ? '用户当前在背的词是「' + cur.word + '」(' + (cur.meaning || '') + ')。' : '',
    '如果用户问单词,解释要简短好记;可以给记忆法或常见搭配。',
  ].filter(Boolean).join('');

  sess.messages.push({ role: 'user', content: String(userMessage), at: Date.now(), userId });
  if (sess.messages.length > CHAT_MAX_MESSAGES) sess.messages = sess.messages.slice(-CHAT_MAX_MESSAGES);
  // 第一条用户消息自动成为会话标题(用户没手动改过才改)
  if (!sess.title || sess.title === '新对话') sess.title = chatTitleFrom(sess.messages);
  sess.updatedAt = Date.now();
  saveState();

  const messages = [{ role: 'system', content: sys }].concat(
    sess.messages.filter(m => m.userId === userId).slice(-12).map(m => ({ role: m.role, content: m.content }))
  );
  accountCompletion(messages, { userId, maxTokens: 600 }).then(({ text }) => {
    sess.messages.push({ role: 'assistant', content: text, at: Date.now(), userId });
    if (sess.messages.length > CHAT_MAX_MESSAGES) sess.messages = sess.messages.slice(-CHAT_MAX_MESSAGES);
    sess.updatedAt = Date.now(); saveState(); cb(text);
  }, error => cb('', error.message));
}

function askMagpie(prompt, cb, options = {}) {
  accountCompletion([
    { role: 'system', content: options.grading
      ? '你是英语老师。严格按用户给定的 JSON 格式批改句子，不要添加 Markdown。'
      : '你是派大星，一个陪用户背单词的桌面宠物。回答简短口语化，使用中文。' },
    { role: 'user', content: String(prompt) },
  ], options).then(({ text }) => cb(text), error => cb('', error));
}

/* ── 内置 SRS 引擎(独立 App 用)────────────────────────────────
 * 与网页 js/review.js 完全相同的间隔与推进规则,直接读写 user_state.review,
 * 不再依赖浏览器轮询。这样派大星自己就能出题、自己推进艾宾浩斯。
 * 账号:单机单账号模式取「最近活跃」的那个 user(通常是本人)。 */
const SRS_INTERVALS_MIN = srsPolicy.INTERVALS_MIN;

let _sharedSrsDb = null;
let _sharedSrsMeta = null;
let _sharedSrsWrapper = null;
let _srsIndexCache = null;

function closeSharedSrsDb() {
  if (_sharedSrsDb) {
    try { _sharedSrsDb.close(); } catch {}
  }
  _sharedSrsDb = null;
  _sharedSrsMeta = null;
  _sharedSrsWrapper = null;
  _srsIndexCache = null;
}

function openSrsDb() {
  const dbPath = path.join(process.env.WORDPAPER_DATA_DIR || path.join(os.homedir(), '.wordpaper'), 'wordpaper.sqlite');
  if (process.env.WORDPAPER_TEST_MODE === '1' && !process.env.WORDPAPER_DATA_DIR) return null;
  let stat;
  try { stat = fs.statSync(dbPath); } catch { closeSharedSrsDb(); return null; }
  if (!_sharedSrsDb || !_sharedSrsWrapper || !_sharedSrsMeta
    || _sharedSrsMeta.dbPath !== dbPath
    || _sharedSrsMeta.dev !== stat.dev
    || _sharedSrsMeta.ino !== stat.ino) {
    closeSharedSrsDb();
    try {
      const { DatabaseSync } = require('node:sqlite');
      const raw = new DatabaseSync(dbPath);
      raw.exec('PRAGMA busy_timeout=5000');
      _sharedSrsDb = raw;
      _sharedSrsMeta = { dbPath, dev: stat.dev, ino: stat.ino };
      _sharedSrsWrapper = {
        get isTransaction() { return raw.isTransaction; },
        prepare(sql) { return raw.prepare(sql); },
        exec(sql) { return raw.exec(sql); },
        close() {},
      };
    } catch { return null; }
  }
  return _sharedSrsWrapper;
}

function getCachedSrsIndex(db, userId, library) {
  const reconciled = reviewPolicyStore.reconcile(db, userId);
  const row = db.prepare("SELECT value_json, revision FROM user_state WHERE user_id=? AND namespace='review'").get(userId);
  const raw = row ? String(row.value_json || '') : '';
  const revision = row ? Number(row.revision) || 0 : 0;
  if (reconciled.changes.length === 0
    && _srsIndexCache
    && _srsIndexCache.db === db
    && _srsIndexCache.userId === userId
    && _srsIndexCache.library === library
    && _srsIndexCache.raw === raw
    && _srsIndexCache.revision === revision) {
    return _srsIndexCache.index;
  }
  const srsIndex = new Map();
  const libState = reconciled.all[library];
  Object.values((libState && libState.words) || {}).forEach(item => {
    if (item && item.word && item.word.word) srsIndex.set(String(item.word.word).toLowerCase(), item);
  });
  _srsIndexCache = { db, userId, library, raw, revision, index: srsIndex };
  return srsIndex;
}
/* Use the account last selected through the authenticated local server. */
function activeUserId(db) {
  try {
    let candidate = CFG.srsUserId;
    if (!candidate) {
      candidate = db.prepare('SELECT user_id FROM sessions WHERE expires_at>? ORDER BY created_at DESC LIMIT 1').get(Date.now())?.user_id;
      if (!candidate) {
        const users = db.prepare('SELECT id FROM users LIMIT 2').all();
        if (users.length === 1) candidate = users[0].id;
      }
    }
    if (!candidate) return null;
    // A cached quiz or old session may still name a former desktop mirror.
    // Only the actively paired mirror can drive account-bound desktop work.
    const selected = db.prepare(`SELECT id FROM users WHERE id=?
      AND NOT EXISTS(SELECT 1 FROM app_meta WHERE key='desktop_inactive_mirror:' || users.id)`).get(candidate);
    return selected?.id || null;
  } catch { return null; }
}
let patrickIdleCache = { at: 0, value: null };
function notePatrickStudy(at, userId) {
  const db = userId ? null : openSrsDb();
  try {
    const id = userId || (db && activeUserId(db));
    if (id) {
      if (!state.patrickStudyByUser) state.patrickStudyByUser = {};
      state.patrickStudyByUser[id] = Math.max(Number(state.patrickStudyByUser[id]) || 0, Number(at) || 0);
    }
    patrickIdleCache.at = 0;
  } finally { if (db) db.close(); }
}
function patrickIdleContext() {
  const now = Date.now();
  const idleCacheTtl = (podcastLiveState.active && podcastLiveState.channel === 'podcast' && podcastLiveState.patrickMode) ? 10000 : 4000;
  if (patrickIdleCache.value && patrickIdleCache.at > 0 && now - patrickIdleCache.at < idleCacheTtl) return patrickIdleCache.value;
  const value = { userKey: '', studyAt: 0, eligible: false };
  const db = openSrsDb();
  try {
    const userId = db && activeUserId(db);
    if (userId) {
      value.userKey = String(userId);
      value.studyAt = Number(state.patrickStudyByUser?.[userId]) || 0;
      const review = readReviewState(db, userId);
      const studyEvents = new Set(['learn', 'legacy', 'review-pass', 'mastered', 'forgot', 'fuzzy']);
      for (const bucket of Object.values(review)) {
        for (const item of Object.values(bucket?.words || {})) {
          value.studyAt = Math.max(value.studyAt, Number(item.lastSeenAt) || 0, Number(item.learnedAt) || 0, Number(item.petQuiz?.lastAt) || 0);
          // Maintenance is not practice: automatic demotion must not cool the pet.
          for (const event of item.events || []) if (studyEvents.has(event.type)) value.studyAt = Math.max(value.studyAt, Number(event.at) || 0);
        }
      }
      const activityRow = db.prepare("SELECT value_json FROM user_state WHERE user_id=? AND namespace='learningActivity'").get(userId);
      const activity = activityRow ? JSON.parse(activityRow.value_json) : {};
      for (const day of Object.values(activity.days || {})) {
        for (const event of Object.values(day || {})) {
          if (!event.canceled && ['learn', 'quiz', 'review', 'sentence'].includes(event.kind)) value.studyAt = Math.max(value.studyAt, Number(event.at) || 0);
        }
      }
      const words = review[CFG.library]?.words || {};
      const due = Object.values(words).some(item => Number(item.stage) < SRS_INTERVALS_MIN.length && Number(item.due) > 0 && Number(item.due) <= now);
      const fresh = petFirstPassWords().some(word => !words[wordKey(word)]);
      const settingsRow = db.prepare("SELECT value_json FROM user_state WHERE user_id=? AND namespace='settings'").get(userId);
      const settings = settingsRow ? JSON.parse(settingsRow.value_json) : {};
      value.eligible = settings.srsEnabled !== false && CFG.quizAutoStart !== false && featureOn('betaPetQuiz') && Boolean(due || fresh || patrickQuizState);
    }
  } catch (error) { value.eligible = false; }
  finally { if (db) db.close(); }
  patrickIdleCache = { at: now, value };
  return value;
}
function syncQuizUser(req) {
  const userId = Number(req.headers['x-wordpaper-user-id']);
  if (!Number.isSafeInteger(userId) || userId <= 0 || CFG.srsUserId === userId) return;
  const db = openSrsDb();
  if (!db) return;
  try {
    if (!db.prepare('SELECT id FROM users WHERE id=?').get(userId)) return;
    resetSpeechPlayback();
    CFG.srsUserId = userId;
    patrickIdleCache.at = 0;
    saveConfig();
    clearQuizCard(); pendingQuiz = null; quizResultUntil = 0;
    pushPatrickCmd({ cmd: 'quiz-end' });
  } finally { db.close(); }
}
// Persist practice independently of SRS and the 160-event UI replay buffer.
// The account is captured when the action happens, including sentence grading.
function persistLearningActivity(event) {
  event.activityId = learningActivity.eventId(event, state.petMemoryStreamId);
  const db = openSrsDb();
  if (!db) return;
  try {
    event.userId = event.userId || activeUserId(db) || undefined;
    if (!event.userId) return;
    db.exec('BEGIN IMMEDIATE');
    const review = reviewPolicyStore.reconcile(db, event.userId).all;
    const key = wordKey(event.word);
    if (event.action === 'learn' && !review[event.library]?.words?.[key]) {
      const bucket = review[event.library] || (review[event.library] = { words: {} });
      if (!bucket.words) bucket.words = {};
      const item = { word: event.word, learnedAt: event.at, lastSeenAt: event.at, stage: 0,
        learnedCount: 1, reviewCount: 0, successCount: 0, failCount: 0, events: [{ at: event.at, type: 'learn' }] };
      srsPolicy.scheduled(item, event.at, SRS_INTERVALS_MIN[0]);
      bucket.words[key] = item;
      if (!writeReviewState(db, event.userId, review)) throw new Error('first-pass review write failed');
      event.srsApplied = true;
    }
    const item = review[event.library]?.words?.[key];
    if (item) event.nextDue = item.due;
    const row = db.prepare("SELECT value_json FROM user_state WHERE user_id=? AND namespace='learningActivity'").get(event.userId);
    const value = learningActivity.record(row ? JSON.parse(row.value_json) : null, event);
    const ok = writeReviewState(db, event.userId, value, 'learningActivity');
    db.exec(ok ? 'COMMIT' : 'ROLLBACK');
    if (ok && !event.canceled) notePatrickStudy(event.at, event.userId);
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    console.error('[companion] 学习次数保存失败:', error.message);
  } finally { db.close(); }
}
function readReviewState(db, userId) {
  try {
    return reviewPolicyStore.reconcile(db, userId).all;
  } catch (error) { console.error('[companion] 复习记录读取失败:', error.message); throw error; }
}
function writeReviewState(db, userId, all, namespace = 'review') {
  try {
    // Can be called inside answerQuiz's read/modify/write transaction.
    db.exec('SAVEPOINT quiz_review_write');
    if (db.prepare("SELECT 1 FROM app_meta WHERE key=?").get('desktop_inactive_mirror:' + userId)) {
      db.exec('RELEASE quiz_review_write');
      return false;
    }
    const json = JSON.stringify(all);
    const now = Date.now();
    const existing = db.prepare('SELECT revision, value_json FROM user_state WHERE user_id=? AND namespace=?').get(userId, namespace);
    if (existing) {
      db.prepare('UPDATE user_state SET value_json=?, revision=revision+1, updated_at=? WHERE user_id=? AND namespace=?')
        .run(json, now, userId, namespace);
    } else {
      db.prepare("INSERT INTO user_state (user_id, namespace, value_json, revision, updated_at) VALUES (?,?,?,1,?)")
        .run(userId, namespace, json, now);
    }
    // Native quiz answers can happen while the workspace is closed. Record
    // their cloud write in the same transaction so a pull cannot erase them.
    const paired = db.prepare("SELECT value FROM app_meta WHERE key='upstream_pairing'").get();
    const pairing = paired ? JSON.parse(paired.value) : null;
    if (pairing && Number(pairing.localUserId) === Number(userId)) {
      const queued = db.prepare("SELECT value FROM app_meta WHERE key='upstream_queue'").get();
      const queue = queued ? JSON.parse(queued.value) : {};
      const entry = queue[namespace] || { baseRevision: Number(existing?.revision || 0), baseValue: existing ? JSON.parse(existing.value_json) : null };
      queue[namespace] = { ...entry, value: all };
      db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES ('upstream_queue', ?)").run(JSON.stringify(queue));
    }
    db.exec('RELEASE quiz_review_write');
    return true;
  } catch (e) {
    try { db.exec('ROLLBACK TO quiz_review_write; RELEASE quiz_review_write'); } catch {}
    console.error('[companion] SRS 写回失败:', e.message); return false;
  }
}
/* 当前词库里所有到期词(按 due 升序)。 */
function srsDueWords(db, userId, library) {
  const all = readReviewState(db, userId);
  const bucket = all[library];
  if (!bucket || !bucket.words) return [];
  const now = Date.now();
  return Object.keys(bucket.words)
    .map(k => ({ key: k, item: bucket.words[k] }))
    .filter(({ item }) => item && item.word && item.due && item.due <= now && (Number(item.stage) || 0) < SRS_INTERVALS_MIN.length)
    .sort((a, b) => (a.item.due || 0) - (b.item.due || 0));
}
/* 推进/重置一个词,规则与 review.js 的 reviewWord 一致:
 * 记住了 → stage+1,下次间隔取 SRS_INTERVALS_MIN[stage];
 * 忘了   → stage 归零,20 分钟后再来。 */
function srsApplyAnswer(db, userId, library, key, correct, word) {
  const all = readReviewState(db, userId);
  const bucket = all[library] || { words: {} };
  if (!bucket.words) bucket.words = {};
  let item = bucket.words[key];
  const now = Date.now();
  const first = !item;
  if (first) {
    if (!word) return { ok: false, reason: 'missing' };
    item = { word, learnedAt: now, stage: 0, due: now + SRS_INTERVALS_MIN[0] * 60000, learnedCount: 1, reviewCount: 0, events: [{ at: now, type: 'learn' }] };
  } else if (!item.due || item.due > now || item.stage >= SRS_INTERVALS_MIN.length) {
    return { ok: false, reason: 'not-due' };
  }
  if (!first) {
    item.reviewCount = (Number(item.reviewCount) || 0) + 1;
    item.events = Array.isArray(item.events) ? item.events : [];
    if (correct) {
      item.stage = Math.min((Number(item.stage) || 0) + 1, SRS_INTERVALS_MIN.length);
      item.successCount = (Number(item.successCount) || 0) + 1;
      item.due = item.stage < SRS_INTERVALS_MIN.length ? now + SRS_INTERVALS_MIN[item.stage] * 60000 : null;
      item.events.push({ at: now, type: item.due ? 'review-pass' : 'mastered' });
    } else {
      item.stage = 0;
      item.failCount = (Number(item.failCount) || 0) + 1;
      item.due = now + SRS_INTERVALS_MIN[0] * 60000;
      item.events.push({ at: now, type: 'forgot' });
    }
    item.lastSeenAt = now;
  }
  srsPolicy.scheduled(item, now, item.stage < SRS_INTERVALS_MIN.length ? SRS_INTERVALS_MIN[item.stage] : null);
  item.petQuiz = Object.assign({ count: 0, firstAt: now }, item.petQuiz || {});
  item.petQuiz.count++;
  item.petQuiz.lastAt = now;
  item.petQuiz.lastCorrect = correct;
  item.events = item.events.slice(-64);
  bucket.words[key] = item;
  all[library] = bucket;
  const ok = writeReviewState(db, userId, all);
  return { ok, stage: item.stage, due: item.due };
}

/* 伴侣自主抽查:定时检查到期词,自动弹卡。不需要浏览器。 */
let autoQuizTimer = null;
let autoQuizLastAt = 0;

/* ── 抽查排队机制 ────────────────────────────────────────────
 * 用户在「有事做」的时候绝不出下一题,把要出的题攒进队列,等空下来再出:
 *   1. 刚作答完,卡片还停在屏上(给时间看对错/点造句)      → quizResultUntil
 *   2. 造句窗开着(正在打字)                                → sentenceWinChild
 *   3. 刚关掉造句窗的收尾缓冲                              → sentenceClosedAt
 * 队列只留最近一次请求(同一时刻只需一道题),空下来立刻补出。
 * 这样就不会出现「来不及造句,下一题突然冒出来」的情况。 */
const QUIZ_RESULT_DWELL_MS = 4500;        // 作答后卡片停留(够看对错/点造句,又不拖慢连续抽查)
const SENTENCE_CLOSE_GRACE_MS = 2500;     // 关掉造句窗后再等一会儿
let quizResultUntil = 0;
let sentenceClosedAt = 0;
let pendingQuiz = null;                   // { words, library, srsUserId, at }; never holds an open database

/* 现在能不能出题?返回原因字符串(空串 = 可以)。 */
function quizBusyReason() {
  if (podcastLiveState.active && podcastLiveState.channel === 'podcast' && podcastLiveState.patrickMode) return 'podcast-listening';
  if (patrickQuizState) return 'quiz-in-progress';
  if (Date.now() < quizResultUntil) return 'showing-result';
  if (sentenceWinChild) return 'sentencing';
  if (Date.now() - sentenceClosedAt < SENTENCE_CLOSE_GRACE_MS) return 'sentence-closing';
  return '';
}
/* 把一次出题请求排进队列(后来的覆盖先来的:只保留最新一批到期词)。 */
function queueQuiz(words, library, srsUserId) {
  pendingQuiz = { words, library, srsUserId, at: Date.now() };
}
/* 空下来时把排队的题出掉。由 autoQuizTick 与各处「空闲」事件调用。 */
function flushPendingQuiz() {
  const p = pendingQuiz;
  if (!p) return false;
  if (!featureOn('betaPetQuiz')) { pendingQuiz = null; return false; }
  // 与 /pet-quiz.php 的 offer 闸保持一致:TEST_MODE 放行(端点测试没有真窗口)。
  const gateOpen = patrickVisible || process.env.WORDPAPER_TEST_MODE === '1';
  if (CFG.petMode !== 'patrick' || !gateOpen) return false;
  if (quizBusyReason()) return false;      // 还在忙 → 继续等
  pendingQuiz = null;
  let words = p.words;
  if (p.srsUserId) {
    const db = openSrsDb();
    if (!db) return false;
    try { words = refreshQuizCandidates(db, p.srsUserId, p.library, p.words); }
    finally { db.close(); }
  }
  if (!words.length) return false;
  autoQuizLastAt = Date.now();
  return offerQuiz(words, p.library, p.srsUserId);
}
/* 供网页/测试查询:当前是否在等、在等什么。 */
function quizQueueState() {
  return {
    queued: Boolean(pendingQuiz),
    reason: quizBusyReason(),
    queuedAt: pendingQuiz ? pendingQuiz.at : 0,
    sentenceOpen: Boolean(sentenceWinChild),
    resultUntil: quizResultUntil,
  };
}
function quizDueCandidates(db, userId, library) {
  return srsDueWords(db, userId, library).slice(0, 8).map(({ item }) =>
    Object.assign({}, item.word, { stage: Number(item.stage) || 0, due: Number(item.due) }));
}
function refreshQuizCandidates(db, userId, library, fallback) {
  const due = quizDueCandidates(db, userId, library);
  if (due.length) return due;
  const bucket = readReviewState(db, userId)[library];
  return fallback.filter(w => !(bucket && bucket.words && bucket.words[wordKey(w)]))
    .map(w => Object.assign({}, w, { stage: null, due: null }));
}
function autoQuizTick() {
  if (!featureOn('betaPetQuiz') || CFG.quizAutoStart === false) return;
  if (CFG.petMode !== 'patrick' || !patrickVisible) return;
  const db = openSrsDb();
  if (!db) return;
  try {
    const userId = activeUserId(db);
    if (!userId) return;
    const picks = quizDueCandidates(db, userId, CFG.library);
    if (!picks.length) {
      if (flushPendingQuiz() || quizBusyReason()) return;
      const interval = Math.max(60, Number(CFG.quizIntervalSec) || 300) * 1000;
      if (Date.now() - autoQuizLastAt < interval) return;
      const fresh = refreshQuizCandidates(db, userId, CFG.library, petFirstPassWords());
      autoQuizLastAt = Date.now();
      if (fresh.length) offerQuiz(fresh, CFG.library, userId);
      return;
    }
    // stage=0 is the first scheduled review, not an unlearned word. A click
    // sent from the replaced card carries its id and cannot answer the new one.
    if (patrickQuizState && patrickQuizState.pickedIndex < 0 && patrickQuizState.category !== 'review' && !sentenceWinChild) {
      console.log('[companion] 复习到期 → 抢占新词卡:', patrickQuizState.word.word);
      clearQuizCard();
      pendingQuiz = null;
      offerQuiz(picks, CFG.library, userId);
      return;
    }
    if (quizBusyReason()) { queueQuiz(picks, CFG.library, userId); return; }
    pendingQuiz = null;
    autoQuizLastAt = Date.now();
    offerQuiz(picks, CFG.library, userId);
  } catch (e) { console.error('[companion] 抽查检查失败:', e.message); }
  finally { db.close(); }
}
function startAutoQuiz() {
  if (autoQuizTimer) return;
  setTimeout(autoQuizTick, 3000);
  autoQuizTimer = setInterval(autoQuizTick, 15000);
  if (autoQuizTimer.unref) autoQuizTimer.unref();
  console.log('[companion] 桌面抽查已启动(每 15s 检查到期词)');
}

// Runs independently of quiz mode and workspace visibility. Notifications are
// deduplicated per account, word, schedule and warning phase across restarts.
function reviewMaintenanceTick() {
  const db = openSrsDb(); if (!db) return;
  try {
    const userId = activeUserId(db); if (!userId) return;
    const all = readReviewState(db, userId), now = Date.now();
    const current = patrickQuizState;
    const live = current && all[current.library]?.words?.[current.key];
    if (live && current.srsUserId === userId && current.stage !== live.stage) { current.stage = live.stage; renderQuizCard(); }
    const settingsRow = db.prepare("SELECT value_json FROM user_state WHERE user_id=? AND namespace='settings'").get(userId);
    if (settingsRow && JSON.parse(settingsRow.value_json)?.srsEnabled === false) return;
    // An unanswered card must not suppress warnings forever. Avoid disturbing
    // active composition or the short answer-result dwell, then deliver them.
    if (sentenceWinChild || now < quizResultUntil || now - sentenceClosedAt < SENTENCE_CLOSE_GRACE_MS) return;
    const seen = state.reviewNoticeKeys || (state.reviewNoticeKeys = {}), notices = [];
    for (const [library, bucket] of Object.entries(all)) {
      for (const [key, item] of Object.entries(bucket?.words || {})) {
        const info = srsPolicy.status(item, now);
        if (!info || (!info.handled && !info.warning)) continue;
        const phase = info.handled ? 'handled' : info.urgent ? 'urgent' : 'due';
        const id = JSON.stringify([userId, library, key, info.due, phase]);
        if (seen[id]) continue;
        const note = info.handled ? (info.demoted ? `已从第 ${info.fromStage + 1} 轮降到第 ${info.toStage + 1} 轮，请复习` : '首轮已超时，请复习')
          : info.fromStage ? `还有 ${srsPolicy.duration(info.remaining)}降到第 ${info.toStage + 1} 轮` : `首轮已到期，宽限期剩 ${srsPolicy.duration(info.remaining)}`;
        notices.push({ id, info, word: item.word?.word || '单词', note, text: `${item.word?.word || '单词'}：${note}` });
      }
    }
    if (!notices.length) return;
    notices.sort((a, b) => Number(a.info.handled) - Number(b.info.handled) || a.info.deadline - b.info.deadline);
    const body = notices.slice(0, 3).map(n => n.text).join('\n') + (notices.length > 3 ? `\n另有 ${notices.length - 3} 个词待复习` : '');
    if (patrickVisible) {
      const status = notices.slice(0, 3).map(n => ({ word: n.word, kind: 'due', overdueNote: n.note }));
      renderStatusBubble(status, () => pushPatrickCmd({ cmd: 'bubble', lines: notices.slice(0, 3).map(n => ({ text: n.text, size: 11 })), ms: 9000 }));
    }
    if (isMac && process.env.WORDPAPER_TEST_MODE !== '1') {
      execFile('osascript', ['-e', 'on run argv\ndisplay notification (item 1 of argv) with title "WordPaper · 复习提醒"\nend run', body], { timeout: 5000 }, () => {});
    }
    notices.forEach(n => { seen[n.id] = now; });
    Object.keys(seen).forEach(id => { if (seen[id] < now - 90 * 86400000) delete seen[id]; });
    saveState();
  } catch (error) { console.error('[companion] 逾期提醒失败:', error.message); }
  finally { db.close(); }
}

/* ---------------- 抽查(quiz)核心 ----------------
 * 从网页推来的到期词里选一个,再从同词库抽 3 个干扰项组成 4 选 1。
 * 题目渲染成 CARD_PNG.quiz(按 PID 分离),由派大星窗加载显示(quiz 子窗);
 * 作答 → /pet-quiz.php?action=answer → petMemoryEvents(action:'quiz') → 网页
 * Review.reviewWord 同一条艾宾浩斯链:记住了=推进一档,忘了=回到 20 分钟档。 */
function pickQuizDistractors(library, answer, excludeKeys) {
  const pool = loadWords(library).filter(w => {
    const k = petWordKey(w);
    if (k === petWordKey(answer)) return false;
    if (excludeKeys.has(k)) return false;
    return (w.meaning || '') !== (answer.meaning || '');
  });
  const out = [];
  const seen = new Set();
  const rand = rng(hash(`quiz:${dateKey(new Date())}:${wordKey(answer)}:${Date.now()}`));
  for (let guard = 0; guard < 200 && out.length < 3; guard++) {
    const w = pool[Math.floor(rand() * pool.length)];
    if (!w) break;
    const m = w.meaning || '';
    if (seen.has(m)) continue;
    seen.add(m);
    out.push(withPos(w));
  }
  while (out.length < 3) out.push('（想不起来了）');
  return out;
}
function wordKey(word) { return String((word && word.word) || '') + '|' + String((word && word.meaning) || ''); }
/* 悬停状态气泡渲染:buildStatusBubbleSVG → sips → /tmp/dw_status_bubble-<pid>.png。
 * 桌面词变化(bumpPetWordEpoch)与 SRS 写回后都会触发;另有 5 分钟兜底刷新。 */
let statusBubbleTimer = null;
let statusBubbleRenderSeq = 0;
let lastStatusBubbleAt = 0;
let remindersSyncedFromUi = false;
function activeReminders() {
  const fromCfg = patrickReminders.normalizeReminders(CFG.reminders);
  if (remindersSyncedFromUi || fromCfg.length) return fromCfg;
  let db = null;
  try {
    db = openSrsDb();
    const userId = db && activeUserId(db);
    if (db && userId) {
      const row = db.prepare("SELECT value_json FROM user_state WHERE user_id=? AND namespace='reminders'").get(userId);
      if (row && row.value_json) return patrickReminders.normalizeReminders(JSON.parse(row.value_json));
    }
  } catch {}
  finally { try { if (db) db.close(); } catch {} }
  return [];
}
function reminderDueTick() {
  const now = Date.now();
  const list = activeReminders();
  if (!list.length) return;
  const { alerts, nextSeen } = patrickReminders.collectDueAlerts(list, now, state.reminderNoticeKeys, dateKey(new Date()));
  const prevCount = Object.keys(state.reminderNoticeKeys || {}).length;
  state.reminderNoticeKeys = nextSeen;
  if (!alerts.length) {
    if (Object.keys(nextSeen).length !== prevCount) saveState();
    return;
  }
  saveState();
  const lines = alerts.slice(0, 3).map(a => ({ text: `⏰ ${a.time} · ${a.text}`, size: 11, bold: true }));
  const body = alerts.slice(0, 3).map(a => `${a.time} · ${a.text}`).join('\n')
    + (alerts.length > 3 ? `\n另有 ${alerts.length - 3} 条到点提醒` : '');
  if (patrickVisible) {
    const status = alerts.slice(0, 3).map(a => ({ kind: 'reminder-due', text: a.text, time: a.time, note: a.note }));
    renderStatusBubble(status, () => pushPatrickCmd({ cmd: 'bubble', lines, ms: 10000 }));
  }
  if (isMac && process.env.WORDPAPER_TEST_MODE !== '1') {
    execFile('osascript', ['-e', 'on run argv\ndisplay notification (item 1 of argv) with title "WordPaper · 派大星提醒"\nend run', body], { timeout: 5000 }, () => {});
  }
}
function renderStatusBubble(statusOverride, onReady) {
  try {
    const seq = ++statusBubbleRenderSeq;
    if (!statusOverride) lastStatusBubbleAt = Date.now();
    const st = statusOverride || currentWordStatus();
    const svg = buildStatusBubbleSVG(st, petSkin(CFG.uiTheme).dark === true);
    const png = path.join(os.tmpdir(), `dw_status_bubble-${process.pid}.png`);
    const output = png.replace(/\.png$/, `-${seq}.png`);
    const svgPath = output.replace(/\.png$/, '.svg');
    fs.writeFileSync(svgPath, svg);
    execFile('sips', ['-s', 'format', 'png', svgPath, '--out', output], { timeout: 20000 }, (err) => {
      try { fs.unlinkSync(svgPath); } catch {}
      if (err || seq !== statusBubbleRenderSeq) {
        try { fs.unlinkSync(output); } catch {}
        if (err) console.error('[companion] 状态气泡渲染失败:', err.message);
        return;
      }
      try { fs.renameSync(output, png); }
      catch (error) { console.error('[companion] 状态气泡保存失败:', error.message); return; }
      if (onReady) onReady();
      if (statusOverride) setTimeout(() => { if (seq === statusBubbleRenderSeq) renderStatusBubble(); }, 9500).unref();
    });
  } catch (e) { console.error('[companion] 状态气泡异常:', e.message); }
}
function currentWordStatus(opts) {
  const includeReminders = !opts || opts.includeReminders !== false;
  let srsIndex = new Map();
  try {
    const db = openSrsDb();
    const userId = db && activeUserId(db);
    if (db && userId) srsIndex = getCachedSrsIndex(db, userId, CFG.library);
    try { if (db) db.close(); } catch {}
  } catch {}
  const now = Date.now();
  const wordItems = petFirstPassWords().map(w => {
    const rec = srsIndex.get(String(w.word || '').toLowerCase());
    if (!rec) return { word: w.word, kind: 'new' };
    const due = Number(rec.due) || 0;
    if ((Number(rec.stage) || 0) >= SRS_INTERVALS_MIN.length) return { word: w.word, kind: 'mastered' };
    if (!due || due <= now) return { word: w.word, kind: 'due', stage: Number(rec.stage) || 0 };
    return { word: w.word, kind: 'countdown', stage: Number(rec.stage) || 0, dueInMs: due - now };
  });
  if (!includeReminders) return wordItems;
  const remSummary = patrickReminders.summarizeReminders(activeReminders(), now);
  const remItems = [
    ...remSummary.due.map(r => ({ kind: 'reminder-due', text: r.text, time: r.time, note: r.note })),
    ...remSummary.upcoming.map(r => ({ kind: 'reminder-countdown', text: r.text, time: r.time, countdownText: r.countdownText, dueInMs: r.dueInMs })),
    ...remSummary.untimed.map(r => ({ kind: 'reminder-todo', text: r.text })),
  ];
  return wordItems.concat(remItems);
}
/* 词页变化/SRS 写回后延迟 2s 重渲(等 sips 空闲),5 分钟兜底 */
function scheduleStatusBubble() {
  if (statusBubbleTimer) return;
  statusBubbleTimer = setTimeout(() => { statusBubbleTimer = null; if (patrickVisible) renderStatusBubble(); }, 2000);
  if (statusBubbleTimer.unref) statusBubbleTimer.unref();
}

/* 把 SRS 间隔(分钟)转成人话:"20 分钟" / "9 小时" / "2 天" */
function fmtIntervalMin(min) {
  const m = Number(min) || 0;
  if (m < 60) return m + ' 分钟';
  if (m < 1440) return Math.round(m / 60) + ' 小时';
  return Math.round(m / 1440) + ' 天';
}

function isQuizReviewDue(word) {
  const due = Number(word && word.due);
  return Number.isFinite(due) && due > 0 && due <= Date.now() && (Number(word.stage) || 0) < SRS_INTERVALS_MIN.length;
}
function quizRoundInfo(stage) {
  stage = Math.max(0, Math.min(SRS_INTERVALS_MIN.length - 1, Number(stage) || 0));
  return { stage, total: SRS_INTERVALS_MIN.length,
    nextIn: stage + 1 < SRS_INTERVALS_MIN.length ? fmtIntervalMin(SRS_INTERVALS_MIN[stage + 1]) : null };
}
function offerQuiz(dueWords, library, srsUserId, keyboard = false) {
  // Due reviews (including stage zero), then visible new words, then other new words.
  dueWords = dueWords.filter(w => !Number(w.due) || isQuizReviewDue(w));
  let visibleKeys = new Set();
  try { visibleKeys = new Set(petFirstPassWords().map(petWordKey)); } catch {}
  const isReviewDue = isQuizReviewDue;
  const reviewDue = dueWords.filter(isReviewDue);                                  // ① 复习到期
  const visibleNew = dueWords.filter(w => !isReviewDue(w) && visibleKeys.has(petWordKey(w)));  // ② 屏上新词
  const others = dueWords.filter(w => !isReviewDue(w) && !visibleKeys.has(petWordKey(w)));     // ③ 其它
  const pool = reviewDue.length ? reviewDue : (visibleNew.length ? visibleNew : others);
  if (!pool.length) return false;
  const answer = pool[Math.floor(Math.random() * pool.length)];
  autoQuizLastAt = Date.now();
  const options = pickQuizDistractors(library, answer, new Set(dueWords.map(wordKey)));
  const answerIndex = Math.floor(Math.random() * 4);
  options.splice(answerIndex, 0, withPos(answer));
  patrickQuizState = {
    id: `${process.pid}-${++quizSequence}`, word: answer, options, answerIndex, pickedIndex: -1, library,
    key: wordKey(answer), stage: Number(answer.stage) || 0, askedAt: Date.now(), expand: false,
    // 类别:复习到期(进入艾宾浩斯记忆本)还是桌面新词(还没背第一遍)
    category: isReviewDue(answer) ? 'review' : (visibleKeys.has(petWordKey(answer)) ? 'fresh' : 'other'),
    // 复习类:第几轮 + 答对后的下次间隔(给卡片显示)
    roundInfo: isReviewDue(answer) ? quizRoundInfo(answer.stage) : null,
    srsUserId: srsUserId || null,
    hold: keyboard,
  };
  // 上一题的朗读、点击派大星时在念的词/例句 —— 全部立刻掐断。
  // 用户要求:抽查弹出时**只有**这张卡上的这个词可以出声。
  ttsStopNow();
  displayedQuiz = patrickQuizState;
  const isReview = isReviewDue(answer);
  const catLabel = isReview
    ? '⏰ 复习到期（已进艾宾浩斯记忆本）'
    : (visibleKeys.has(petWordKey(answer)) ? '🆕 桌面新词（还没背第一遍）' : '📚 词库新词（还没背第一遍）');
  renderQuizCard(() => pushPatrickCmd({ cmd: 'quiz', lines: [
    { text: catLabel, size: 10, color: 'sub' },
    { text: '「' + answer.word + '」还记得吗？', size: 12, bold: true },
  ], ms: 26000, keyboard }));
  // 先把考题词的音频**预合成**好(缓存);等卡片真正滑入上屏、派大星窗回报
  // 'quiz-shown' 的那一刻再播 —— 声音与弹卡同步,且只读这一个词。
  prewarmEdge(answer.word, selectedVoice().id);
  return true;
}
function renderQuizCard(onReady) {
  const q = patrickQuizState || displayedQuiz;
  if (!q) return;
  const out = buildQuizSVG({
    word: q.word.word, phonetic: q.word.phonetic || '', options: q.options,
    answerIndex: q.answerIndex,
    pickedIndex: q.pickedIndex,
    done: q.pickedIndex >= 0 || !!q.manualMastered,
    manualMastered: !!q.manualMastered,
    correct: q.pickedIndex === q.answerIndex,
    category: q.category || '',      // 'review' 复习到期 / 'fresh' 桌面新词
    roundInfo: q.roundInfo || null,  // {stage,total,nextIn} 仅复习类
    expand: q.expand === true,       // 超长释义点击展开后为 true
  }, q.options, petSkin(CFG.uiTheme).dark === true);
  const revision = ++quizRenderSequence;
  const pngPath = CARD_PNG.quiz.replace(/\.png$/, `-${revision}.png`);
  const svgPath = pngPath.replace(/\.png$/, '.svg');
  fs.writeFileSync(svgPath, out.svg);
  execFile('sips', ['-s', 'format', 'png', svgPath, '--out', pngPath], { timeout: 20000 }, (err) => {
    try { fs.unlinkSync(svgPath); } catch {}
    if (err || revision !== quizRenderSequence || displayedQuiz !== q) {
      try { fs.unlinkSync(pngPath); } catch {}
      if (err) console.error('[companion] quiz render failed:', err.message);
      return;
    }
    try {
      fs.renameSync(pngPath, CARD_PNG.quiz);
      q.geom = Object.assign(out.geom, { id: q.id, revision, hold: !!q.hold });
      if (onReady) onReady();
    } catch (e) { console.error('[companion] quiz publish failed:', e.message); }
  });
}
function scheduleQuizResultDismiss(q, delay) {
  quizResultUntil = q.hold ? Number.MAX_SAFE_INTEGER : Date.now() + delay;
  const deadline = q.dismissAt = quizResultUntil;
  setTimeout(() => {
    if (q.dismissAt !== deadline || patrickQuizState || displayedQuiz !== q || q.hold || speakCardState?.quizId === q.id || sentenceWinChild) return;
    clearQuizCard();
    if (!flushPendingQuiz()) autoQuizTick();
  }, delay).unref?.();
}
function answerQuiz(picked, res) {
  const q = patrickQuizState;
  if (!q) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: 'no-quiz' })); }
  if (!Number.isInteger(picked) || picked < 0 || picked >= q.options.length) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: false, error: 'invalid-option' }));
  }
  const correct = picked === q.answerIndex;
  q.pickedIndex = picked;
  q.hold = q.hold === true || q.expand === true;
  renderQuizCard();
  const now = Date.now();
  state.petMemorySeq = Math.max(0, Number(state.petMemorySeq) || 0) + 1;
  const event = {
    id: state.petMemorySeq, at: now, library: q.library, word: q.word,
    action: 'quiz', correct, stage: Number.isFinite(Number(q.stage)) ? Number(q.stage) : null,
    page: 0, refilled: false,
    userId: q.srsUserId || undefined,
  };
  // 本地 SRS:伴侣自己推进艾宾浩斯(独立 App 模式,网页没开也生效)。
  if (q.srsUserId) {
    const db = openSrsDb();
    try {
      if (db) db.exec('BEGIN IMMEDIATE');
      const r = db && srsApplyAnswer(db, q.srsUserId, q.library, q.key, correct, q.word);
      if (db) db.exec(r && r.ok ? 'COMMIT' : 'ROLLBACK');
      if (r && (r.ok || r.reason === 'not-due')) {
        event.srsApplied = true;
        event.userId = q.srsUserId;
        if (r.ok) { console.log('[companion] 抽查已写回 SRS:', q.word.word, '→ stage', r.stage); scheduleStatusBubble(); }
      }
    } catch (e) {
      try { if (db) db.exec('ROLLBACK'); } catch {}
      console.error('[companion] SRS 写回异常:', e.message);
    }
    finally { if (db) db.close(); }
  }
  persistLearningActivity(event);
  state.petMemoryEvents.push(event);
  state.petMemoryEvents = state.petMemoryEvents.slice(-160);
  saveState();
  // 作答只放对/错音效,**不念任何词**:这个单词在弹卡时已经读过一遍了。
  // (之前会念 "Nice!/Oops." + 再念一次单词,听起来像多余的声音。)
  ttsStopNow();
  const word = q.word;
  patrickQuizState = null;
  // 桌面联动:考完的这个词从桌面当前页**原位换成新词**(与点词卡补位同一套逻辑)。
  // SRS 记忆照旧走数据库——忘了的词 20 分钟后还会回来考,不丢;但桌面空间
  // 永远留给「正要记」的词。换完推新词到派大星窗 + 重渲壁纸(同步开启时)。
  try {
    const deck = ensurePetDeck(q.library);
    const page = deck.pages[deck.index];
    const key = petWordKey(word);
    const idx = page.words.findIndex(item => petWordKey(item) === key);
    if (idx >= 0) {
      const inUse = new Set();
      deck.pages.forEach(p => (p.words || []).forEach(w => inUse.add(petWordKey(w))));
      inUse.delete(key);   // 被换掉的词自己不占坑
      const candidate = drawPetWords(q.library, deck, 1, inUse)[0];
      if (candidate) page.words[idx] = candidate;
      else { page.words.splice(idx, 1); refillPetPage(q.library, deck, page); }
      bumpPetWordEpoch();
      saveState();
      syncWallpaperToPet();
      pushPatrickCmd({ cmd: 'words', words: petWordsForPatrick(), keys: currentPetKeys(), exampleLines: petWordsForPatrick().map(x => x.example).filter(Boolean) });
      console.log('[companion] 桌面已换词:', word.word, '→', candidate ? candidate.word : '(补位)');
    }
  } catch (e) { console.error('[companion] 桌面换词失败:', e.message); }
  // 结果卡要在屏上停留几秒让用户看到对错标记:quiz 子窗轮询 quiz.png 的 mtime,
  // sips 写完新 PNG 自动重绘;2.6s 后撤卡。气泡走 quiz-end 但**不**立刻藏子窗
  // (JXA 侧 quiz-end 只清 st.quiz,子窗由 hideQuizCardTimer 撤)。
  // 作答后把这次考的题记下来:造句窗要用它(词 + 释义 + 这次的对错)。
  state.lastQuiz = {
    word: word.word, meaning: word.meaning || '', pos: word.pos || '',
    phonetic: word.phonetic || '', library: q.library, correct, at: Date.now(), userId: event.userId,
  };
  saveState();
  pushPatrickCmd({
    cmd: 'quiz-result',
    effect: correct ? 'correct' : 'wrong',   // JXA 侧据此播放对/错动画
    ms: 4500,
    hold: q.hold,
    lines: [{ text: correct ? '答对了！' + q.word.word + ' 已进入下一轮复习' : '没关系，"' + q.word.word + '" 会再回来找你', size: 11 }],
  });
  // 作答后卡片停留一段时间:让用户看对错,并决定「下一个」还是「造个句子」。
  // 停留期间不算空,排队的题不会冒出来(quizBusyReason 会挡住)。
  scheduleQuizResultDismiss(q, QUIZ_RESULT_DWELL_MS);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  return res.end(JSON.stringify({ ok: true, correct, word: word.word, meaning: word.meaning, queue: quizQueueState() }));
}

// Explicit keyboard navigation bypasses the automatic quiz interval, while
// keeping the same account, due-review priority and SRS write path.
function nextPatrickQuiz(excludeKey) {
  let userId = null, candidates = [];
  const db = openSrsDb();
  try {
    userId = db && activeUserId(db);
    if (userId) {
      candidates = quizDueCandidates(db, userId, CFG.library).filter(w => petWordKey(w) !== excludeKey);
      if (!candidates.length) {
        const known = readReviewState(db, userId)[CFG.library]?.words || {};
        candidates = petFirstPassWords().filter(w => petWordKey(w) !== excludeKey && !known[wordKey(w)]);
      }
    } else candidates = petFirstPassWords().filter(w => petWordKey(w) !== excludeKey);
  } finally { if (db) db.close(); }
  clearQuizCard(); pendingQuiz = null; quizResultUntil = 0; ttsStopNow();
  pushPatrickCmd({ cmd: 'quiz-end' });
  return candidates.length > 0 && offerQuiz(candidates, CFG.library, userId, true);
}
function markPatrickMastered(word, library, userId) {
  const db = openSrsDb();
  if (!db || !userId) { if(db)db.close(); throw new Error('请先登录后标熟单词'); }
  let duplicate = false;
  const now = Date.now(), key = wordKey(word);
  try {
    if(activeUserId(db)!==userId)throw new Error('账号已切换，请重新打开词卡');
    db.exec('BEGIN IMMEDIATE');
    const all=readReviewState(db,userId), bucket=all[library] || (all[library]={words:{}});
    bucket.words ||= {};
    const item=bucket.words[key] || {word,learnedAt:now,learnedCount:0,reviewCount:0,successCount:0,failCount:0,events:[]};
    duplicate=item.manualMastered===true && item.stage>=SRS_INTERVALS_MIN.length;
    if(!duplicate){
      item.stage=SRS_INTERVALS_MIN.length; item.manualMastered=true; item.masteredAt=now;
      srsPolicy.scheduled(item,now,null);
      item.events=[...(item.events || []),{at:now,type:'manual-mastered'}].slice(-64);
      bucket.words[key]=item;
      if(!writeReviewState(db,userId,all))throw new Error('标熟保存失败');
    }
    db.exec('COMMIT');
  } catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
  finally{db.close();}
  learnedFor(library)[petWordKey(word)]={word,at:now,userId,mastered:true};
  if(!duplicate){
    state.petMemorySeq=Math.max(0,Number(state.petMemorySeq)||0)+1;
    state.petMemoryEvents.push({id:state.petMemorySeq,at:now,word,library,userId,action:'mastered',srsApplied:true});
    state.petMemoryEvents=state.petMemoryEvents.slice(-160);
  }
  bumpPetWordEpoch(); saveState(); patrickIdleCache.at=0;
  return {duplicate};
}
function handlePatrickShortcut(payload, res) {
  const reply = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(value)); };
  const action = payload?.action;
  if (!['start', 'next', 'remember', 'answer', 'replay', 'example-prev', 'example-next', 'example-generate', 'expand', 'sentence', 'dismiss'].includes(action)) {
    return reply(400, { ok: false, error: 'invalid-action' });
  }
  if (CFG.petMode !== 'patrick' || (!patrickVisible && process.env.WORDPAPER_TEST_MODE !== '1') || !featureOn('betaPetQuiz')) return reply(409, { ok: false, error: 'patrick-unavailable' });
  // Keep the answer being used by the sentence editor stable until it closes.
  // Chat can stay open while the user selects Patrick again; its own WebView
  // never dispatches pet shortcuts.
  if (sentenceWinChild) return reply(409, { ok: false, error: 'editing' });
  const q = displayedQuiz;
  if (q?.srsUserId) {
    const db = openSrsDb();
    try { if (!db || activeUserId(db) !== q.srsUserId) return reply(409, { ok: false, error: 'stale-account' }); }
    finally { if (db) db.close(); }
  }
  if (action === 'start' && q) {
    pushPatrickCmd({ cmd: 'quiz', keyboard: true });
    return reply(200, { ok: true });
  }
  // Every modifying shortcut carries the identity printed on the visible card.
  // A queued Delete/Enter from the previous card can never act on the next one.
  if (q ? payload.quizId !== q.id : !!payload.quizId) return reply(409, { ok: false, error: 'stale-quiz' });
  const index = Number.isInteger(payload.index) ? payload.index : -1;
  const word = q?.word || petFirstPassWords()[index];
  if (!q && action !== 'start' && (!word || !payload.wordKey || petWordKey(word) !== payload.wordKey)) {
    return reply(409, { ok: false, error: 'stale-word' });
  }
  if (action === 'start' || action === 'next') {
    const offered = nextPatrickQuiz(word && petWordKey(word));
    return reply(200, { ok: true, offered, empty: !offered });
  }
  if (action === 'dismiss') {
    clearQuizCard(); pendingQuiz = null; quizResultUntil = 0; ttsStopNow();
    autoQuizLastAt = Date.now(); pushPatrickCmd({ cmd: 'quiz-end' });
    return reply(200, { ok: true });
  }
  if (action === 'remember') {
    const userId=q?.srsUserId || modelAccount(), library=q?.library || CFG.library;
    const result=markPatrickMastered(word,library,userId);
    ttsStopNow();
    if(q){q.manualMastered=true;q.hold=true;patrickQuizState=null;quizResultUntil=Number.MAX_SAFE_INTEGER;renderQuizCard();}
    syncWallpaperToPet();
    const size=resolvePetSize(); renderPetPng(size.w,size.h,()=>{});
    pushPatrickCmd({cmd:'words',words:petWordsForPatrick(),keys:currentPetKeys()});
    return reply(200,{ok:true,mastered:true,word:word.word,...result});
  }
  if (action === 'answer') {
    if (q) {
      if (q.manualMastered || q.pickedIndex >= 0) return reply(200, { ok: true, duplicate: true });
      const picked = payload.picked;
      if (!Number.isInteger(picked) || picked < 0 || picked >= q.options.length) return reply(400, { ok: false, error: 'invalid-option' });
      // A shortened option expands first, matching pointer behavior.
      if (action === 'answer' && q.geom?.collapsedOptions?.[picked]) {
        q.expand = true; renderQuizCard(); return reply(200, { ok: true, expanded: true });
      }
      q.hold = true;
      return answerQuiz(picked, res);
    }
    return reply(409, { ok: false, error: 'no-quiz' });
  }
  if (action === 'replay' || action === 'example-prev' || action === 'example-next' || action === 'example-generate') {
    return reply(200, patrickSpeakWord(index, q?.id, {
      exampleIndex: payload.exampleIndex,
      exampleDelta: action === 'example-prev' ? -1 : action === 'example-next' ? 1 : 0,
      generate: action === 'example-generate',
    }));
  }
  if (action === 'expand' && q) {
    q.expand = !q.expand; q.hold = true;
    if (q.pickedIndex >= 0) quizResultUntil = Number.MAX_SAFE_INTEGER;
    renderQuizCard(); return reply(200, { ok: true, expanded: q.expand });
  }
  if (action === 'sentence' && !q?.manualMastered && q?.pickedIndex >= 0 && state.lastQuiz?.word === q.word.word) {
    q.hold = true; quizResultUntil = Number.MAX_SAFE_INTEGER;
    const result = startSentenceWindow();
    return reply(result.ok ? 200 : 503, result);
  }
  return reply(409, { ok: false, error: 'unavailable-for-card' });
}

/* 按形态分发:CFG.petMode = 'card' | 'patrick'。所有「召唤小词灵」入口都走这里。 */
function petWindowStatus() {
  const mode = CFG.petMode === 'patrick' ? 'patrick' : 'card';
  return { pet: mode === 'patrick' ? patrickVisible : petVisible || petStarting, mode, petMode: mode };
}

function startPet() {
  if (CFG.petMode === 'patrick') { startPatrickPet(); return; }
  if (patrickChild) stopPetAll();
  startCardPet();
}

function startCardPet() {
  stopPet();
  const generation = petGeneration;
  if (!isMac || !CFG.petEnabled) return;
  const closeFile = PET_CLOSED_PATH;
  if (fs.existsSync(closeFile)) { console.log('[companion] 小窗已被关闭（点 ✕），重启伴侣后恢复'); return; }
  // 用上次拉伸保存的尺寸；没有就用默认（紧凑卡片）。旧版本允许
  // 900×900 的巨型面板，自动迁移回舒服的桌面尺寸，用户仍可再手动放大。
  const { w: W, h: H } = resolvePetSize();
  // remember where the user last dragged the pet window
  const posFile = PET_POSITION_PATH;
  let savedPos = '';
  try {
    const p = JSON.parse(fs.readFileSync(posFile, 'utf8'));
    if (p && typeof p.x === 'number' && typeof p.y === 'number') savedPos = JSON.stringify({ x: p.x, y: p.y });
  } catch {}
  petStarting = true;
  renderPetPng(W, H, (err) => {
    if (generation !== petGeneration) return;
    petStarting = false;
    if (CFG.petMode !== 'card' || fs.existsSync(closeFile)) return;
    if (err) { console.error('[companion] pet render failed:', err.message); return; }
    const pngPath = path.join(os.tmpdir(), `dw_pet-${process.pid}.png`);
    const jxa = buildPetJXA(W, H);
    const scriptPath = path.join(os.tmpdir(), `dw_pet-${process.pid}.jxa.js`);
    fs.writeFileSync(scriptPath, jxa);
    const { spawn } = require('child_process');
    petVisible = true;
    const child = petChild = spawn('osascript', ['-l', 'JavaScript', scriptPath, pngPath, CFG.petCorner || 'top-right', posFile, savedPos, closeFile, String(process.pid)], { stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', data => console.error('[companion] pet window:', String(data).trim()));
    child.on('error', () => { if (petChild === child) { petChild = null; petVisible = false; } });
    child.on('exit', (code, signal) => {
      if (petChild !== child) return;
      petChild = null; petVisible = false;
      if (code && !fs.existsSync(closeFile)) console.error(`[companion] pet window exited (${code}${signal ? ', ' + signal : ''})`);
    });
    petChild.unref();
    console.log(`[companion] 桌面小词灵已显示（词卡展示中文；点击词卡＝记住；按住空白处可拖动，右下角圆形把手可调大小；每 ${Math.max(5, CFG.intervalMinutes)} 分钟刷新）`);
  });
}

/* 词卡点击 / 翻页后刷新小词灵，但**不重启窗口**：只在原位重渲 PNG，窗口自带的
 * mtime 轮询（buildPetJXA 里 0.6s 定时器）发现文件变了就原地换图。这样点击
 * 标熟时新词直接顶替旧词、窗口纹丝不动——没有 kill+重开带来的闪屏和位置跳动。
 * 仅当可见词数真的变化（词库见底补不满、翻页词数不同）时才重启窗口，因为原生
 * 命中网格的词数 COUNT 是写死的，词数变了不重启就会点到已消失的卡片。 */
function refreshPetInPlace(prevCount, nextCount, done) {
  if (CFG.petMode === 'patrick') {
    // 派大星:词变了推送新词表(气泡/朗读目标立即更新),无命中网格无需重开。
    pushPatrickCmd({ cmd: 'words', words: petWordsForPatrick(), keys: currentPetKeys(), exampleLines: petWordsForPatrick().map(x => x.example).filter(Boolean) });
    return renderPetPng(resolvePetSize().w, resolvePetSize().h, done);   // 同步壁纸词源照旧
  }
  const { w, h } = resolvePetSize();
  if (!petVisible || !petChild) return renderPetPng(w, h, done);
  if (typeof nextCount === 'number' && nextCount !== prevCount) {
    // 词数变了 → 命中网格要按新词数重建，这一扇必须重开。
    startPet();
    if (done) done();
    return;
  }
  renderPetPng(w, h, done);
}

/* 当前小词灵可见词的命中 key 表(与 PNG 同源 petFirstPassWords)。原位换图后窗口
 * 不重开,但窗口里的 KEYS 是创建时写死的静态表;必须随响应回传最新表,让 JXA 更新
 * 自己的 KEYS,否则第二次点击 key 对不上 → stale 拒判 → “点不动”。 */
function currentPetKeys() { return petFirstPassWords().map(petWordKey); }

/* ---------------- set the REAL macOS desktop wallpaper ---------------- */
/* Read-only. setDesktopImageURL is a different script, used only when the
 * desktop is not already one of our stable files. */
// JXA ships with macOS; invoking swift would require developer tools.
const { READ_WALLPAPER_JXA, SET_WALLPAPER_JXA } = jxaTemplates;
function readDesktopImagePath(cb) {
  execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', READ_WALLPAPER_JXA], { timeout: 20000 }, (err, stdout) => {
    if (err) return cb(err);
    cb(null, String(stdout || '').trim());
  });
}
function reloadWallpaperAgent() {
  if (process.env.WORDPAPER_TEST_MODE === '1') return;
  // Same-path setDesktopImageURL does not redraw, and calling it again copies
  // a new UUID into the image extension. Relaunching the agent re-reads the
  // file Index.plist already points at.
  execFile('/usr/bin/killall', ['WallpaperAgent'], () => {});
}
function rememberWallpaperCache(applied, setPath) {
  if (!applied || applied === setPath || !wallpaperFiles.isWallpaperExtensionCachePath(applied)) return;
  if (state.wallpaperCachePath === applied) return;
  state.wallpaperCachePath = applied;
  saveState();
}
function setMacWallpaper(pngPath, cb) {
  if (!isMac) return cb && cb(new Error('not macOS'));
  readDesktopImagePath((err, current) => {
    if (err) return cb && cb(err);
    if (!current) return cb && cb(new Error('could not read the current desktop image'));
    let plan;
    try {
      plan = wallpaperFiles.resolveWallpaperPublish({
        currentPath: current,
        targetPath: pngPath,
        ownedCachePath: state.wallpaperCachePath || '',
        cacheExists: !wallpaperFiles.isWallpaperExtensionCachePath(current) || fs.existsSync(current),
      });
    } catch (e) { return cb && cb(e); }
    const finishReuse = () => {
      reloadWallpaperAgent();
      cb && cb(null, plan.updatePath || pngPath);
    };
    if (plan.mode === 'reuse') {
      if (plan.updatePath && wallpaperFiles.isWallpaperExtensionCachePath(plan.updatePath)
          && (!/\.png$/i.test(plan.updatePath) || !fs.existsSync(plan.updatePath))) {
        // Never create a cache file, and never overwrite a HEIC cache with PNG bytes.
        plan = { mode: 'reuse', setPath: null, updatePath: null };
      }
      if (plan.updatePath) {
        try { wallpaperFiles.writeBufferInPlace(fs, plan.updatePath, fs.readFileSync(pngPath)); }
        catch (e) {
          // The extension cache is TCC-protected. The stable slot already has
          // the new bytes; reloading the agent still shows that file.
          if (!wallpaperFiles.isWallpaperExtensionCachePath(plan.updatePath)) return cb && cb(e);
          console.error('[companion] in-place cache update skipped:', e.message);
        }
      }
      return finishReuse();
    }
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SET_WALLPAPER_JXA], {
      timeout: 45000,
      env: { ...process.env, WP_TARGET: plan.setPath },
    }, (setErr, stdout) => {
      if (setErr) return cb && cb(setErr);
      const applied = String(stdout || '').trim();
      const ok = applied === plan.setPath || wallpaperFiles.isWallpaperExtensionCachePath(applied);
      if (!ok) {
        return cb && cb(new Error(`wallpaper path mismatch (wanted ${path.basename(plan.setPath)}, got ${path.basename(applied || 'empty')})`));
      }
      rememberWallpaperCache(applied, plan.setPath);
      cb && cb(null, plan.setPath);
    });
  });
}

/* push one fresh wallpaper to the desktop */
let lastWallpaperSig = '';
let lastWallpaperPath = '';
function wallpaperSignature(picked, W, H) {
  const words = (picked || []).map(w => [w && w.word, w && w.phonetic, w && w.pos, w && w.meaning].join('\t')).join('\n');
  const s = buildSettings();
  const rems = (CFG.reminders || []).map(r => [r && r.text, r && r.time, r && r.done].join('\t')).join('\n');
  const epoch = CFG.petWallpaperSync ? (state.petWordEpoch || 0) : 0;
  return [W, H, CFG.theme, CFG.layout, CFG.bgPattern, s.fontStyle, s.fontScale, s.fontWeight, s.inkOverride,
    s.showPhonetic, JSON.stringify(s.custom), bgPhotoMtime(), s.bgImageZoom, s.bgImagePos.x, s.bgImagePos.y,
    s.anchorWords, s.anchorReminders, s.offWords.x, s.offWords.y, s.offReminders.x, s.offReminders.y,
    s.showReminders, epoch, words, rems].join('|');
}
/* ── 跨进程壁纸互斥(双伴侣保险丝)────────────────────────────────
 * 正常情况下这台机器只有一个伴侣;但误启动/测试残留/看门狗竞态可能同时跑两份,
 * 各持一份内存 state 轮流推壁纸 → 「点了词又被旧词盖回去」。macOS 桌面壁纸是
 * 物理共享资源,这里用 O_EXCL 锁文件保证同一时刻只有一个进程在推:
 * 锁 30s 自动过期(渲染一般 <3s;持锁进程崩溃也不会永久卡死),拿不到锁的
 * 调用直接跳过 —— 正主会推最新状态,跳过者不必补。 */
const WALLPAPER_LOCK_PATH = path.join(os.tmpdir(), 'dw_wallpaper.lock');
const WALLPAPER_LOCK_MS = 30000;
function acquireWallpaperLock() {
  const now = Date.now();
  try {
    fs.writeFileSync(WALLPAPER_LOCK_PATH, JSON.stringify({ pid: process.pid, at: now }), { flag: 'wx' });
    return true;
  } catch (e) {
    if (e && e.code === 'EEXIST') {
      try {
        const holder = JSON.parse(fs.readFileSync(WALLPAPER_LOCK_PATH, 'utf8'));
        const holderAlive = holder.pid !== process.pid && (() => { try { process.kill(holder.pid, 0); return true; } catch { return false; } })();
        if (now - holder.at > WALLPAPER_LOCK_MS || !holderAlive) {   // 过期锁/持锁进程已死:接管
          try { fs.unlinkSync(WALLPAPER_LOCK_PATH); } catch {}
          try { fs.writeFileSync(WALLPAPER_LOCK_PATH, JSON.stringify({ pid: process.pid, at: now }), { flag: 'wx' }); return true; } catch { return false; }
        }
        if (holder.pid === process.pid) {   // 自己持有(串行渲染队列可重入)
          try { fs.writeFileSync(WALLPAPER_LOCK_PATH, JSON.stringify({ pid: process.pid, at: now })); return true; } catch {}
          return true;
      }
      } catch {}
      return false;
    }
    return false;
  }
}
function releaseWallpaperLock() {
  try {
    const holder = JSON.parse(fs.readFileSync(WALLPAPER_LOCK_PATH, 'utf8'));
    if (holder.pid === process.pid) fs.unlinkSync(WALLPAPER_LOCK_PATH);
  } catch {}
}

function pushWallpaper(cb, opts) {
  const force = !!(opts && opts.force);
  // 双伴侣保险丝:拿不到锁 = 另一个伴侣正在/刚刚推过壁纸,跳过本次,
  // 避免两份内存 state 互相覆盖(用户看到「点了词又被旧词盖回去」)。
  if (!acquireWallpaperLock()) {
    console.error('[companion] 另一个伴侣进程正在推壁纸,本次跳过(双实例保护)');
    return cb && cb(null, null);
  }
  const today = dateKey(new Date());
  // 同步开启时壁纸 = 小词灵当前页词（单一事实源）；否则回退原有按日期/种子随机。
  let picked;
  if (CFG.petWallpaperSync) {
    picked = petFirstPassWords();
  } else {
    const words = loadWords(CFG.library);
    picked = pickForDate(words, CFG.wordsPerGroup, todaySeed(), 'random');
  }
  const [W, H] = resolveWallpaperDims();
  const sig = wallpaperSignature(picked, W, H);
  // Identical content is already on the stable file. Skip sips and avoid
  // another desktop import — that import is what fills 你的照片.
  // Pet-click sync still forces a render when the epoch changes.
  if (!force && sig === lastWallpaperSig && lastWallpaperPath && fs.existsSync(lastWallpaperPath)) {
    releaseWallpaperLock();
    return cb && cb(null, lastWallpaperPath);
  }
  const settings = buildSettings();
  const svg = buildSVG({
    width: W, height: H, layout: CFG.layout, theme: THEMES[CFG.theme] || THEMES.cream,
    words: picked, reminders: CFG.reminders || [], settings, dateStr: today,
  });
  // Always the same slot file. A new path on each refresh is what made
  // macOS keep a new 你的照片 card.
  const out = freshWallpaperFile('wallpaper');
  rasterizeSVG(svg, out, W, H, (err, png) => {
    if (err) {
      releaseWallpaperLock();
      console.error('[companion] render failed:', err.message);
      return cb && cb(err);
    }
    if (!CFG.autoSetWallpaper) {
      releaseWallpaperLock();
      lastWallpaperSig = sig; lastWallpaperPath = out;
      console.log('[companion] rendered', out, '(autoSet off)');
      return cb && cb(null, out);
    }
    setMacWallpaper(out, (e2, appliedPath) => {
      releaseWallpaperLock();
      cleanupOldWallpapers('wallpaper', out, appliedPath);
      if (e2) console.error('[companion] set wallpaper failed:', e2.message);
      else {
        lastWallpaperSig = sig; lastWallpaperPath = out;
        console.log(`[companion] desktop wallpaper updated ${new Date().toLocaleTimeString()} (${picked.length} words)`);
      }
      cb && cb(e2, out);
    });
  });
}
/* One stable file per kind. slot1 is kept only so an older desktop that
 * already points at it is overwritten in place instead of imported again. */
function freshWallpaperFile(prefix) {
  return wallpaperFiles.slotFile(RUNTIME_ROOT, prefix);
}
function cleanupOldWallpapers(prefix, keepPath, activePath) {
  try {
    // Keep strictly the single active wallpaper PNG on disk (never leave a
    // second 8MB sibling slot like custom-slot0.png alongside wallpaper-slot0.png).
    const keepNames = new Set();
    if (activePath && path.dirname(activePath) === RUNTIME_ROOT) {
      keepNames.add(path.basename(activePath));
    } else if (keepPath && path.dirname(keepPath) === RUNTIME_ROOT) {
      keepNames.add(path.basename(keepPath));
    }
    const files = fs.readdirSync(RUNTIME_ROOT).filter(f => /^(wallpaper|custom)-.+\.png(?:\.partial)?$/.test(f));
    for (const f of files) {
      if (keepNames.has(f)) continue;
      try { fs.unlinkSync(path.join(RUNTIME_ROOT, f)); } catch {}
    }
  } catch {}
  const foldTarget = (activePath && path.dirname(activePath) === RUNTIME_ROOT) ? activePath : keepPath;
  if (foldTarget) pruneMacWallpaperIndex(foldTarget);
}
/* Point leftover WordPaper picture paths in the system wallpaper index at the
 * file we just set, so 你的照片 does not grow a new card on every refresh. */
const PRUNE_WALLPAPER_PY = `
import os, plistlib, sys
from pathlib import Path
from urllib.parse import unquote, urlparse
index_path, keep = sys.argv[1], sys.argv[2]
keep_url = Path(keep).as_uri()
root = plistlib.load(open(index_path, "rb"))
changed = 0
STABLE = {
    "wallpaper-slot0.png", "wallpaper-slot1.png",
    "custom-slot0.png", "custom-slot1.png",
}
def ours(url):
    if not isinstance(url, str) or not url.startswith("file:"):
        return False
    path = unquote(urlparse(url).path)
    base = os.path.basename(path)
    if base in STABLE:
        return False
    return "/WordPaper/companion/" in path and base.endswith(".png") and (base.startswith("wallpaper-") or base.startswith("custom-"))
def walk(obj):
    global changed
    if isinstance(obj, dict):
        cfg = obj.get("Configuration")
        if isinstance(cfg, (bytes, bytearray)) and bytes(cfg).startswith(b"bplist"):
            try:
                inner = plistlib.loads(bytes(cfg))
            except Exception:
                inner = None
            if isinstance(inner, dict) and inner.get("type") == "imageFile":
                url = (inner.get("url") or {}).get("relative")
                if ours(url) and url != keep_url:
                    inner["url"] = {"relative": keep_url}
                    obj["Configuration"] = plistlib.dumps(inner, fmt=plistlib.FMT_BINARY)
                    changed += 1
        for v in obj.values():
            walk(v)
    elif isinstance(obj, list):
        for v in obj:
            walk(v)
walk(root)
if changed:
    tmp = index_path + ".wordpaper-tmp"
    with open(tmp, "wb") as f:
        plistlib.dump(root, f, fmt=plistlib.FMT_BINARY)
    os.replace(tmp, index_path)
print(changed)
`;
let pruneQueued = '';
let pruneRunning = false;
let pruneState = { keep: '', mtimeMs: -1 };
const WP_INDEX_URL_RE = /file:\/\/[^\x00-\x1f\s"<>]+WordPaper\/companion\/(?:wallpaper|custom)-[^\x00-\x1f\s"<>]+\.png/g;
function wordpaperUrlsInWallpaperIndex(indexPath) {
  let buf;
  try { buf = fs.readFileSync(indexPath); } catch { return null; }
  return [...new Set(buf.toString('latin1').match(WP_INDEX_URL_RE) || [])];
}
function wallpaperIndexAlreadyFolded(indexPath, keepPath) {
  // Stable slot URLs are already the files we reuse. Only timestamped
  // wallpaper-YYYY… names need folding, and never onto a cache UUID.
  if (!wallpaperFiles.isOurWallpaperFile(keepPath)) return true;
  const urls = wordpaperUrlsInWallpaperIndex(indexPath);
  if (!urls || !urls.length) return true;
  return !urls.some(u => wallpaperFiles.isLegacyWallpaperUrl(u));
}
function pruneMacWallpaperIndex(keepPath) {
  if (!isMac || !keepPath) return;
  pruneQueued = keepPath;
  if (!pruneRunning) pumpWallpaperPrune();
}
function pumpWallpaperPrune() {
  const keep = pruneQueued;
  pruneQueued = '';
  if (!keep) { pruneRunning = false; return; }
  const index = path.join(os.homedir(), 'Library', 'Application Support', 'com.apple.wallpaper', 'Store', 'Index.plist');
  let st;
  try { st = fs.statSync(index); } catch { pruneRunning = false; return; }
  // Already folded onto this file, and WallpaperAgent has not rewritten the
  // index since. Skip the python spawn and the plist write entirely.
  if (pruneState.keep === keep && pruneState.mtimeMs === st.mtimeMs) {
    pruneRunning = false;
    if (pruneQueued) pumpWallpaperPrune();
    return;
  }
  if (wallpaperIndexAlreadyFolded(index, keep)) {
    pruneState = { keep, mtimeMs: st.mtimeMs };
    pruneRunning = false;
    if (pruneQueued) pumpWallpaperPrune();
    return;
  }
  pruneRunning = true;
  execFile('python3', ['-c', PRUNE_WALLPAPER_PY, index, keep], { timeout: 8000 }, (err, stdout) => {
    pruneRunning = false;
    if (err) console.error('[companion] prune wallpaper history failed:', err.message);
    else {
      let mtime = st.mtimeMs;
      try { mtime = fs.statSync(index).mtimeMs; } catch {}
      pruneState = { keep, mtimeMs: mtime };
      const n = String(stdout || '').trim();
      if (n && n !== '0') console.log(`[companion] folded ${n} old wallpaper paths onto ${path.basename(keep)}`);
    }
    if (pruneQueued) pumpWallpaperPrune();
  });
}
function rotationBucket() {
  const now = new Date();
  return Math.floor((now.getHours() * 60 + now.getMinutes()) / Math.max(1, CFG.intervalMinutes));
}

/* One-key advance: bump the pick seed, render + set a fresh wallpaper, and
 * refresh the pet window so it shows the same new group. Renders are serialized
 * (sips is single-threaded enough that overlapping pushes race) — rapid clicks
 * bump immediately and queue one trailing render. */
let advancing = false;
let pendingDir = 0;
let lastAdvanceAt = 0;   // 服务端安全阀：500ms 内重复推进直接吞掉，防幽灵连发
function runAdvance(dir) {
  // 「换一组」= 推动小词灵翻到下一页(pet-page.php 的同一原子操作)。
  // 旧实现只 bump 随机种子:petWallpaperSync 开启时壁纸词源是小词灵当前页,
  // 种子根本不参与选词 → 签名不变 → pushWallpaper 短路 → 热键/菜单点了毫无反应。
  // 翻页语义与网页「换一组」按钮完全一致;同步开启时壁纸跟着换;小词灵没开
  // (或已关闭)时退回旧的种子推进,至少壁纸要换一组。
  if ((petVisible || patrickVisible) && (petChild || patrickChild) && CFG.petEnabled) {
    const prevCount = petFirstPassWords().length;
    navigatePetPage(dir);
    syncWallpaperToPet();
    refreshPetInPlace(prevCount, petFirstPassWords().length);
    return;
  }
  if (petWallpaperTimer) { clearTimeout(petWallpaperTimer); petWallpaperTimer = null; }
  advancing = true;
  pushWallpaper(() => {
    if (!petVisible && !patrickVisible) startPet();
    else refreshPetInPlace(petWords.length, petFirstPassWords().length);
    finishWallpaperJob();
  });
}

/* 小词灵驱动的壁纸同步：点词立刻改小窗（调用方自己 refreshPetInPlace）。
 * 桌面 sips 最多约 1 秒一次，连点合并成一次，停手后再补一帧最终画面。
 * 与 runAdvance 共用 advancing，sips 本身再经 rasterizeSVG 串行。 */
const PET_WALLPAPER_MIN_MS = 1000;
let petWallpaperTimer = null;
let petWallpaperLastAt = 0;
let petWallpaperDirty = false;
let petWallpaperPending = false;
function syncWallpaperToPet() {
  if (!CFG.petWallpaperSync || !CFG.autoSetWallpaper) return;
  petWallpaperDirty = true;
  armPetWallpaperSync();
}
function armPetWallpaperSync() {
  if (advancing) { petWallpaperPending = true; return; }
  if (petWallpaperTimer) { clearTimeout(petWallpaperTimer); petWallpaperTimer = null; }
  const wait = Math.max(0, PET_WALLPAPER_MIN_MS - (Date.now() - petWallpaperLastAt));
  // setTimeout even for wait 0: the click handler queues the pet raster first.
  petWallpaperTimer = setTimeout(runPetWallpaperSync, wait);
  if (petWallpaperTimer.unref) petWallpaperTimer.unref();
}
function runPetWallpaperSync() {
  petWallpaperTimer = null;
  if (advancing) { petWallpaperPending = true; return; }
  if (!petWallpaperDirty && !petWallpaperPending) return;
  const hadPetSync = petWallpaperDirty || petWallpaperPending;
  petWallpaperDirty = false;
  petWallpaperPending = false;
  petWallpaperLastAt = Date.now();
  advancing = true;
  pushWallpaper(err => {
    if (err && hadPetSync) petWallpaperDirty = true;
    finishWallpaperJob();
  }, { force: hadPetSync });
}
function finishWallpaperJob() {
  advancing = false;
  if (pendingDir) { const d = pendingDir; pendingDir = 0; runAdvance(d); return; }
  if (petWallpaperDirty || petWallpaperPending) armPetWallpaperSync();
}
function enqueueWallpaper() {
  if (!CFG.autoSetWallpaper) return;
  if (advancing) { petWallpaperPending = true; return; }
  // Do not cancel a pending pet-click sync — interval refresh can wait.
  if (CFG.petWallpaperSync && (petWallpaperDirty || petWallpaperTimer)) {
    petWallpaperDirty = true;
    armPetWallpaperSync();
    return;
  }
  petWallpaperLastAt = Date.now();
  advancing = true;
  pushWallpaper(finishWallpaperJob);
}

/* ---------------- Apple Vision OCR (zero-dep, via JXA) ---------------- */
function ocrImage(pngPath, cb) {
  if (!isMac) return cb(new Error('OCR only on macOS'));
  execFile('osascript', ['-l', 'JavaScript', '-e', jxaTemplates.OCR_JXA, pngPath], { timeout: 30000 }, (err, stdout) => {
    if (err) return cb(err);
    cb(null, String(stdout || ''));
  });
}

/* ---------------- HTTP server: serve app + endpoints ---------------- */
let _companionRootPagesCache = null;
function loadCompanionRootPages() {
  if (_companionRootPagesCache) return _companionRootPagesCache;
  let pages = ['index.html', 'login.html', 'connect.html', 'pet-chat.html', 'pet-sentence.html', 'desktop-live-wallpaper.html'];
  try {
    const manifestPath = path.join(__dirname, 'lib', 'payload-manifest.json');
    if (fs.existsSync(manifestPath)) {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (Array.isArray(parsed && parsed.rootHtmlPages) && parsed.rootHtmlPages.length) {
        pages = parsed.rootHtmlPages.filter(p => typeof p === 'string' && p.endsWith('.html'));
      }
    }
  } catch {}
  _companionRootPagesCache = Array.from(new Set([...pages, 'pet-voices.html']));
  return _companionRootPagesCache;
}

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.csv': 'text/csv' };

function serveStatic(req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); res.end('Method Not Allowed'); return; }
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { res.writeHead(404); res.end('Not Found'); return; }
  if (decoded.includes('\0') || decoded.includes('\\')) { res.writeHead(404); res.end('Not Found'); return; }
  if (decoded === '/') decoded = '/index.html';
  const segments = decoded.split('/').filter(Boolean);
  // 根目录只放行白名单里的页面:站点首页 + AI 对话浮窗 + 实时播客桌面壁纸(WebView 加载)。
  const ROOT_PAGES = loadCompanionRootPages();
  const direct = segments.length === 1 && ROOT_PAGES.includes(segments[0]);
  const allowed = segments.length >= 2 && ['css', 'js', 'data'].includes(segments[0])
    && !segments.some(segment => segment === '.' || segment === '..' || segment.startsWith('.'));
  if (!direct && !allowed) { res.writeHead(404); res.end('Not Found'); return; }
  // Keep new pages inside a directory copied by already-released updaters.
  const pagePath = decoded === '/pet-voices.html'
    ? 'assets/pet-voices.html'
    : (decoded === '/desktop-live-wallpaper.html' && !fs.existsSync(path.join(ROOT, 'desktop-live-wallpaper.html'))
      ? 'assets/desktop-live-wallpaper.html'
      : segments[0]);
  const file = direct ? path.resolve(ROOT, pagePath) : path.resolve(ROOT, '.' + decoded);
  const allowedRoot = direct ? ROOT : path.resolve(ROOT, segments[0]);
  const rootPage = direct ? path.join(ROOT, pagePath) : null;
  if (file !== rootPage && !file.startsWith(allowedRoot + path.sep)) { res.writeHead(404); res.end('Not Found'); return; }
  const ext = path.extname(file).toLowerCase();
  const allowedExt = direct ? ['.html']
    : segments[0] === 'css' ? ['.css', '.woff', '.woff2', '.png', '.svg']
    : segments[0] === 'js' ? ['.js'] : segments[0] === 'data' ? ['.json'] : ['.html'];
  if (!allowedExt.includes(ext)) { res.writeHead(404); res.end('Not Found'); return; }
  const contentType = MIME[ext] || 'application/octet-stream';
  if (!direct) {
    fs.stat(file, (stErr, stat) => {
      if (stErr || !stat.isFile()) { res.writeHead(404); res.end('Not Found'); return; }
      const etag = 'W/"' + stat.size.toString(16) + '-' + Math.floor(stat.mtimeMs).toString(16) + '"';
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' });
        res.end();
        return;
      }
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); res.end('Not Found'); return; }
        sendCompressed(req, res, 200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache', ETag: etag }, data);
      });
    });
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not Found'); return; }
    sendCompressed(req, res, 200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' }, data);
  });
}

const securityHttp = createSecurityHttp({
  getListenPort: companionListenPort,
  getWebOrigin: () => CFG.webOrigin,
  getServerBase: serverBase,
});
const {
  EXPORT_PROXY_ALLOWLIST,
  MAX_BODY_BYTES,
  MAX_MEDIA_BODY_BYTES,
  applySecurityHeaders,
  sendCompressed,
  readBody,
  validCompanionHost,
  allowedLocalOrigins,
  isAllowedOrigin,
  isLoopbackRemote,
  hasTrustedLocalHeader,
  trustedLocalMutation,
  trustedHeadOrigin,
  trustedModelRequest,
  localWebOrigin,
  proxyToMainApi,
} = securityHttp;
function companionListenPort() {
  const addr = typeof server !== 'undefined' && server && typeof server.address === 'function' ? server.address() : null;
  return String((addr && addr.port) || CFG.port);
}

function validatedAppPath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || !value.endsWith('.app')) return '';
  try {
    const app = fs.realpathSync(value);
    if (!app.endsWith('.app') || !fs.statSync(path.join(app, 'Contents/Resources/server.js')).isFile()) return '';
    fs.accessSync(path.join(app, 'Contents/MacOS/WordPaper'), fs.constants.X_OK);
    return app;
  } catch { return ''; }
}
function nativeAppPath() {
  return validatedAppPath(CFG.desktopAppPath)
    || validatedAppPath(process.env.WORDPAPER_NATIVE_APP_PATH)
    || validatedAppPath(process.env.WORDPAPER_APP_BUNDLE)
    || (APP_MODE ? validatedAppPath(path.resolve(ROOT, '../..')) : '');
}
function openWorkspace(destination, callback = () => {}) {
  const app = nativeAppPath();
  if (!app && (CFG.desktopAppPath || process.env.WORDPAPER_NATIVE_APP_PATH || process.env.WORDPAPER_NATIVE_UI === '1' || APP_MODE)) {
    callback(new Error('找不到 WordPaper App，请从应用程序重新打开。'));
    return;
  }
  const args = app ? ['-a', app, 'wordpaper://open?path=' + encodeURIComponent(destination)]
    : [(localWebOrigin(CFG.webOrigin) || `http://localhost:${CFG.port}`) + destination];
  // Pin the receiving bundle: LaunchServices may know several old build copies.
  // Registered App navigation must never silently fall back to a browser.
  execFile('/usr/bin/open', args, error => callback(error, app ? 'app' : 'browser'));
}
const nativeLocalRequest = securityHttp.nativeLocalRequest;

/* Same one-click-enable + standalone-zip endpoints as server.js, so the desktop
 * card buttons work whether the page is served from the main site (8770) or
 * from here (8771, the page the companion auto-opens). */
function serveCompanionZip(req, res) {
  const script = path.join(ROOT, 'scripts', 'package_companion.py');
  execFile('python3', [script], { timeout: 30000 }, (err, stdout, stderr) => {
    if (err) { res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('打包失败：' + (stderr || err.message)); }
    const zipPath = path.join(ROOT, 'scripts', '每日壁纸伴侣.zip');
    fs.readFile(zipPath, (e2, data) => {
      if (e2) { res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('读取安装包失败'); }
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="daily-wallpaper-companion.zip"; filename*=UTF-8\'\'%E6%AF%8F%E6%97%A5%E5%A3%81%E7%BA%B8%E4%BC%B4%E4%BE%A3.zip',
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    });
  });
}

/* naive multipart/form-data parse (enough for a single file field) */
const parseMultipart = securityHttp.parseMultipart;

const server = http.createServer((req, res) => {
  applySecurityHeaders(res);
  if (!validCompanionHost(req.headers.host)) {
    res.writeHead(421, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ ok: false, error: 'invalid host' }));
  }
  const url = req.url.split('?')[0];

  if (url === '/pet-shortcuts.php') {
    const reply = (status, value) => {res.writeHead(status, {'Content-Type':'application/json', 'Cache-Control':'no-store'});res.end(JSON.stringify(value));};
    if (req.method === 'GET') return reply(200, {ok:true, bindings:patrickShortcuts.normalize(CFG.patrickShortcuts)});
    if (req.method !== 'POST') {res.writeHead(405);return res.end();}
    if (!trustedLocalMutation(req)) {res.writeHead(403);return res.end();}
    return readBody(req, res, body => {
      let payload;try {payload=JSON.parse(body.toString('utf8'));} catch {return reply(400,{ok:false,error:'快捷键设置格式不正确'});}
      const checked=patrickShortcuts.validate(payload?.bindings);
      if(!checked.ok)return reply(400,checked);
      const previous=CFG.patrickShortcuts;CFG.patrickShortcuts=checked.bindings;
      if(!saveConfig()){CFG.patrickShortcuts=previous;return reply(500,{ok:false,error:'保存失败，请重试'});}
      if(displayedQuiz)renderQuizCard();
      // Keep the speech/audio identity: refresh captions without restarting it.
      if(speakCardState)renderSpeakCard(speakCardState, true);
      return reply(200,{ok:true,bindings:checked.bindings});
    });
  }
  if (url === '/pet-shortcuts-window.php') {
    if(req.method!=='POST'){res.writeHead(405);return res.end();}
    if(!trustedLocalMutation(req)){res.writeHead(403);return res.end();}
    return openWorkspace('/#shortcuts', error=>{res.writeHead(error?503:200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:!error}));});
  }
  if (url === '/pet-model-settings.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedModelRequest(req)) { res.writeHead(403); return res.end(); }
    return openWorkspace('/#model', error => {
      res.writeHead(error ? 503 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: !error, error: error ? '无法打开主窗口，请在 WordPaper 顶部点击「模型接口」。' : undefined }));
    });
  }

  // The native launcher registers its actual bundle and selected server port,
  // including when it reuses an already-running companion. Browser pages must
  // not be able to retarget the machine's native workspace.
  if (url === '/desktop/register') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!nativeLocalRequest(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let appPath, webOrigin;
      try {
        if (body.length > 16384) throw new Error('registration-too-large');
        const payload = JSON.parse(body.toString());
        appPath = validatedAppPath(payload.appPath);
        const target = new URL(payload.webOrigin);
        webOrigin = localWebOrigin(payload.webOrigin);
        if (!appPath || !webOrigin || !target.port || target.pathname !== '/' || target.search || target.hash) throw new Error('invalid-registration');
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: 'invalid-registration' }));
      }
      const next = { ...CFG, desktopAppPath: appPath, webOrigin };
      const tmp = CONFIG_PATH + '.register-' + process.pid + '.tmp';
      try {
        fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
        fs.renameSync(tmp, CONFIG_PATH);
        Object.assign(CFG, next);
      } catch {
        try { fs.unlinkSync(tmp); } catch {}
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: 'registration-save-failed' }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ ok: true, nativeNavigation: 1 }));
    });
  }

  // OCR endpoint (browser posts an image -> Vision -> text)
  if (url === '/ocr.php') {
    if (req.method === 'HEAD') {
      if (!trustedHeadOrigin(req)) { res.writeHead(403); return res.end(); }
      res.writeHead(isMac ? 200 : 404); return res.end();
    }
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      const boundary = (req.headers['content-type'] || '').split('boundary=')[1];
      const img = boundary ? parseMultipart(body, boundary) : body;
      if (!img || !img.length) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'no image' })); }
      const tmp = path.join(os.tmpdir(), `dw_ocr-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.png`);
      try {
        fs.writeFileSync(tmp, img, { mode: 0o600, flag: 'wx' });
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'ocr-temp-write-failed' }));
      }
      ocrImage(tmp, (err, text) => {
        try { fs.unlinkSync(tmp); } catch {}
        if (err) { res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: err.message })); }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ text }));
      });
    }, MAX_MEDIA_BODY_BYTES);
  }

  // set-wallpaper endpoint (browser posts a rendered PNG -> set as desktop)
  if (url === '/set-wallpaper.php') {
    if (req.method === 'HEAD') {
      if (!trustedHeadOrigin(req)) { res.writeHead(403); return res.end(); }
      res.writeHead(isMac ? 200 : 404); return res.end();
    }
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      const boundary = (req.headers['content-type'] || '').split('boundary=')[1];
      const img = boundary ? parseMultipart(body, boundary) : body;
      if (!img) { res.writeHead(400); return res.end(JSON.stringify({ error: 'no image' })); }
      // Use the same single stable slot file as auto-wallpaper so disk never
      // keeps two duplicate 4K PNGs side by side.
      const out = freshWallpaperFile('wallpaper');
      try { wallpaperFiles.writeBufferInPlace(fs, out, img); }
      catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: e.message || 'wallpaper-write-failed' }));
      }
      if (petWallpaperTimer) { clearTimeout(petWallpaperTimer); petWallpaperTimer = null; }
      petWallpaperDirty = false;
      petWallpaperPending = false;
      setMacWallpaper(out, (err, appliedPath) => {
        cleanupOldWallpapers('wallpaper', out, appliedPath);
        if (!err) {
          const picked = CFG.petWallpaperSync ? petFirstPassWords() : [];
          const [W, H] = resolveWallpaperDims();
          lastWallpaperSig = wallpaperSignature(picked, W, H);
          lastWallpaperPath = (appliedPath && path.dirname(appliedPath) === RUNTIME_ROOT) ? appliedPath : out;
        }
        res.writeHead(err ? 500 : 200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(err ? { error: err.message } : { ok: true }));
      });
    }, MAX_MEDIA_BODY_BYTES);
  }

  // 网页把当前词库、每组数量和初筛结果同步给伴侣；各词库自己的页历史互不覆盖。
  if (url === '/pet-sync.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    syncQuizUser(req);
    return readBody(req, res, body => {
      let payload;
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch { res.writeHead(400); return res.end(JSON.stringify({ ok: false, error: 'invalid json' })); }
      const library = String(payload.library || '');
      if (!library) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, skipped: true, reason: 'unknown-library' }));
      }
      if (library === 'custom') {
        if (!saveCustomWords(payload.customWords)) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'custom-library-write-failed' }));
        }
      } else if (!loadWords(library).length) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, skipped: true, reason: 'unknown-library' }));
      }
      const oldDeck = state.petDecksByLibrary[library];
      const oldPage = oldDeck && oldDeck.pages && oldDeck.pages[oldDeck.index];
      const beforeKeys = (oldPage && oldPage.words || []).map(petWordKey);
      const changedLibrary = CFG.library !== library;
      CFG.library = library;
      const webOrigin = nativeAppPath() ? '' : localWebOrigin(payload.webOrigin);
      const changedWebOrigin = Boolean(webOrigin && webOrigin !== CFG.webOrigin);
      if (webOrigin) CFG.webOrigin = webOrigin;
      const requestedUITheme = String(payload.uiTheme || '');
      const changedUITheme = PET_UI_THEMES.has(requestedUITheme) && requestedUITheme !== CFG.uiTheme;
      if (PET_UI_THEMES.has(requestedUITheme)) CFG.uiTheme = requestedUITheme;
      const requestedWallpaperTheme = String(payload.wallpaperTheme || '');
      const changedWallpaperTheme = Object.prototype.hasOwnProperty.call(THEMES, requestedWallpaperTheme) && requestedWallpaperTheme !== CFG.theme;
      if (Object.prototype.hasOwnProperty.call(THEMES, requestedWallpaperTheme)) CFG.theme = requestedWallpaperTheme;
      const requestedPattern = String(payload.bgPattern || '');
      const allowedPatterns = new Set(['none', 'soft', 'dots', 'grid', 'diag', 'waves', 'blobs']);
      const changedPattern = allowedPatterns.has(requestedPattern) && requestedPattern !== CFG.bgPattern;
      if (allowedPatterns.has(requestedPattern)) CFG.bgPattern = requestedPattern;
      let changedStyle = false;
      const reqSize = String(payload.size || '');
      if ((reqSize === 'custom' || Object.prototype.hasOwnProperty.call(SIZES, reqSize)) && reqSize !== CFG.size) {
        CFG.size = reqSize; changedStyle = true;
      }
      if (Number.isFinite(Number(payload.customW))) {
        const cw = Math.max(100, Math.min(8000, Math.round(Number(payload.customW))));
        if (cw !== CFG.customW) { CFG.customW = cw; changedStyle = true; }
      }
      if (Number.isFinite(Number(payload.customH))) {
        const ch = Math.max(100, Math.min(8000, Math.round(Number(payload.customH))));
        if (ch !== CFG.customH) { CFG.customH = ch; changedStyle = true; }
      }
      if (typeof payload.showPhonetic === 'boolean' && payload.showPhonetic !== CFG.showPhonetic) {
        CFG.showPhonetic = payload.showPhonetic; changedStyle = true;
      }
      const reqFontStyle = String(payload.fontStyle || '');
      if (Object.prototype.hasOwnProperty.call(SVG_FONT_STACKS, reqFontStyle) && reqFontStyle !== CFG.fontStyle) {
        CFG.fontStyle = reqFontStyle; changedStyle = true;
      }
      if (Number.isFinite(Number(payload.fontScale))) {
        const fs = Math.max(0.7, Math.min(1.7, Number(payload.fontScale)));
        if (fs !== CFG.fontScale) { CFG.fontScale = fs; changedStyle = true; }
      }
      if (Number.isFinite(Number(payload.fontWeight))) {
        const fw = Math.max(400, Math.min(900, Math.round(Number(payload.fontWeight))));
        if (fw !== CFG.fontWeight) { CFG.fontWeight = fw; changedStyle = true; }
      }
      if (typeof payload.inkOverride === 'string') {
        const ink = /^#[0-9a-fA-F]{3,8}$/.test(payload.inkOverride) ? payload.inkOverride : '';
        if (ink !== CFG.inkOverride) { CFG.inkOverride = ink; changedStyle = true; }
      }
      if (payload.custom && typeof payload.custom === 'object') {
        const nextCustom = {
          enabled: Boolean(payload.custom.enabled),
          title: String(payload.custom.title || '').slice(0, 120),
          footer: String(payload.custom.footer || '').slice(0, 120),
          pos: payload.custom.pos && typeof payload.custom.pos === 'object' ? payload.custom.pos : {},
        };
        if (JSON.stringify(nextCustom) !== JSON.stringify(CFG.custom || {})) {
          CFG.custom = nextCustom; changedStyle = true;
        }
      }
      if (payload.bgImagePos && typeof payload.bgImagePos === 'object') {
        const bp = normOff(payload.bgImagePos);
        if (bp.x !== normOff(CFG.bgImagePos).x || bp.y !== normOff(CFG.bgImagePos).y) {
          CFG.bgImagePos = bp; changedStyle = true;
        }
      }
      if (Number.isFinite(Number(payload.bgImageZoom))) {
        const bz = Math.max(1, Math.min(3, Number(payload.bgImageZoom)));
        if (bz !== CFG.bgImageZoom) { CFG.bgImageZoom = bz; changedStyle = true; }
      }
      if (payload.hasBgImage === false) {
        if (fs.existsSync(BG_PHOTO_PATH)) {
          try { fs.unlinkSync(BG_PHOTO_PATH); changedStyle = true; } catch {}
        }
      } else if (typeof payload.bgImage === 'string' && payload.bgImage.startsWith('data:image/')) {
        const comma = payload.bgImage.indexOf(',');
        if (comma > 0) {
          try {
            const buf = Buffer.from(payload.bgImage.slice(comma + 1), 'base64');
            if (buf.length > 0 && buf.length <= 12 * 1024 * 1024) {
              fs.writeFileSync(BG_PHOTO_PATH, buf);
              changedStyle = true;
            }
          } catch {}
        }
      }
      // 版面位置(锚点+分数偏移):网页拖拽后同步过来,小词灵翻页/点词重渲壁纸时保持布局。
      const numOrNull = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
      const readOff = (o) => {
        if (!o || typeof o !== 'object') return null;
        const x = numOrNull(o.x), y = numOrNull(o.y);
        if (x === null && y === null) return null;
        return {
          x: Math.max(-0.5, Math.min(0.5, x === null ? 0 : x)),
          y: Math.max(-1.0, Math.min(1.0, y === null ? 0 : y)),
        };
      };
      const sameOff = (a, b) => normOff(a).x === normOff(b).x && normOff(a).y === normOff(b).y;
      let changedLayout = false;
      const reqAnchorWords = String(payload.anchorWords || '');
      if (['top', 'center', 'bottom'].includes(reqAnchorWords) && reqAnchorWords !== CFG.anchorWords) { CFG.anchorWords = reqAnchorWords; changedLayout = true; }
      const reqAnchorRem = String(payload.anchorReminders || '');
      if (['top', 'center', 'bottom'].includes(reqAnchorRem) && reqAnchorRem !== CFG.anchorReminders) { CFG.anchorReminders = reqAnchorRem; changedLayout = true; }
      const reqOffWords = readOff(payload.offWords);
      if (reqOffWords && !sameOff(reqOffWords, CFG.offWords)) { CFG.offWords = reqOffWords; changedLayout = true; }
      const reqOffRem = readOff(payload.offReminders);
      if (reqOffRem && !sameOff(reqOffRem, CFG.offReminders)) { CFG.offReminders = reqOffRem; changedLayout = true; }
      // 换词特效:网页下拉选择,pet-sync 同步过来。特效值嵌在小窗 JXA 里,变了必须重建
      // 窗口才生效(否则窗口还按创建时的旧特效跑 → 用户感觉“切换没生效”)。
      const allowedTransitions = new Set(['dissolve', 'pop', 'dissolve-pop', 'none']);
      const requestedTransition = String(payload.petTransition || '');
      const changedTransition = allowedTransitions.has(requestedTransition) && requestedTransition !== CFG.petTransition;
      if (allowedTransitions.has(requestedTransition)) CFG.petTransition = requestedTransition;
      // 壁纸/预览同步总闸：网页推送为准。关→壁纸回退独立随机、预览不跟随。
      if (typeof payload.petWallpaperSync === 'boolean') CFG.petWallpaperSync = payload.petWallpaperSync;
      let changedShowReminders = false;
      if (typeof payload.showReminders === 'boolean' && payload.showReminders !== CFG.showReminders) {
        CFG.showReminders = payload.showReminders;
        changedShowReminders = true;
      }
      let changedReminders = false;
      if (Array.isArray(payload.reminders)) {
        remindersSyncedFromUi = true;
        const nextRem = patrickReminders.normalizeReminders(payload.reminders);
        if (JSON.stringify(nextRem) !== JSON.stringify(patrickReminders.normalizeReminders(CFG.reminders))) {
          CFG.reminders = nextRem;
          changedReminders = true;
        }
      }
      CFG.wordsPerGroup = Math.max(1, Math.min(36, Number(payload.wordsPerGroup) || CFG.wordsPerGroup || 6));
      state.petKnownByLibrary[library] = Array.isArray(payload.knownWords) ? payload.knownWords.map(String).slice(0, 10000) : [];
      const deck = ensurePetDeck(library);
      refillPetPage(library, deck, deck.pages[deck.index]);
      const afterKeys = (deck.pages[deck.index].words || []).map(petWordKey);
      const changedPageKeys = beforeKeys.length !== afterKeys.length || beforeKeys.some((key, index) => key !== afterKeys[index]);
      if (changedPageKeys) bumpPetWordEpoch();
      saveConfig(); saveState();
      const result = { ok: true, library, uiTheme: CFG.uiTheme, page: deck.index + 1, words: deck.pages[deck.index].words.length, wordEpoch: state.petWordEpoch };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
      if (patrickVisible && (changedLibrary || changedWebOrigin || payload.refresh === true)) startPet();
      else if ((petVisible || petStarting) && (changedLibrary || changedWebOrigin || changedPageKeys || changedTransition || payload.refresh === true)) startPet();
      else {
        if (patrickVisible && (changedPageKeys || changedLibrary)) {
          pushPatrickCmd({ cmd: 'words', words: petWordsForPatrick(), keys: currentPetKeys(), exampleLines: petWordsForPatrick().map(x => x.example).filter(Boolean) });
        }
        if (patrickVisible && changedUITheme) {
          renderStatusBubble();
          pushPatrickCmd({ cmd: 'skin', dark: petSkin(CFG.uiTheme).dark === true });
        }
        if (petVisible && (changedUITheme || changedReminders)) {
          const size = resolvePetSize();
          renderPetPng(size.w, size.h);
        }
      }
      if (patrickVisible && changedReminders) {
        scheduleStatusBubble();
        reminderDueTick();
      }
      // 页词变了或主题/纹理/版面位置变了都要重推壁纸（同步开启时页词即壁纸词源）。
      // 提醒变更默认只更新派大星，不重刷静态壁纸（仅当壁纸开启显示提醒时才重渲）。
      if (changedPageKeys) syncWallpaperToPet();
      else if ((changedWallpaperTheme || changedPattern || changedLayout || changedStyle || changedShowReminders || (CFG.showReminders && changedReminders)) && CFG.autoSetWallpaper) enqueueWallpaper();
    }, MAX_MEDIA_BODY_BYTES);
  }

  // 小词灵点击词卡：登记首轮、立即补入一个新词；分组更新与同步事件一次原子保存。
  if (url === '/remember.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    let index = -1, expectedKey = '';
    try { const q = new URL(req.url, 'http://localhost').searchParams; index = parseInt(q.get('i') || '-1', 10); expectedKey = q.get('key') || ''; } catch {}
    const word = petWords[index];
    if (!word) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: 'word not found' })); }
    if (!expectedKey || expectedKey !== petWordKey(word)) { res.writeHead(409, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, stale: true, error: 'word changed' })); }
    const prevCount = petFirstPassWords().length;   // 点击前的可见词数（补位前）
    const firstPass = completePetFirstPass(word);
    if (firstPass.duplicate) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, duplicate: true }));
    }
    const event = firstPass.event;
    const respond = () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, event, page: firstPass.deck.index + 1, visibleWords: firstPass.page.words.length, refilled: event.refilled, keys: currentPetKeys(), wordEpoch: state.petWordEpoch }));
    };
    // 丝滑刷新：原位重渲 PNG，窗口原地换图不闪不动；仅词数变化时才重启窗口。
    // 同步开启时壁纸跟着小词灵换（throttle 防连击狂刷）。
    syncWallpaperToPet();
    return refreshPetInPlace(prevCount, firstPass.page.words.length, respond);
  }
  if (url === '/pet-page.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    let direction = 1;
    let skipWallpaper = false;
    try {
      const sp = new URL(req.url, 'http://localhost').searchParams;
      direction = Number(sp.get('dir')) < 0 ? -1 : 1;
      skipWallpaper = sp.get('skipWallpaper') === '1';
    } catch {}
    const prevCount = petFirstPassWords().length;   // 翻页前的可见词数
    const result = navigatePetPage(direction);
    const respond = () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, ...result, keys: currentPetKeys(), wordEpoch: state.petWordEpoch })); };
    // 翻页同样丝滑：原位换图，仅当新页词数不同（如最后一页没补满）才重启窗口。
    // skipWallpaper=1 表示由网页端直接用完整 Canvas 推送桌面壁纸，不与简化 SVG 竞态覆盖。
    if (!skipWallpaper) syncWallpaperToPet();
    return refreshPetInPlace(prevCount, result.words, respond);
  }
  if (url === '/pet-memory-events.json') {
    let after = 0, stream = '';
    try { const q = new URL(req.url, 'http://localhost').searchParams; after = Math.max(0, parseInt(q.get('after') || '0', 10) || 0); stream = q.get('stream') || ''; } catch {}
    const firstId = state.petMemoryEvents.length ? state.petMemoryEvents[0].id : (state.petMemorySeq || 0) + 1;
    const lastId = state.petMemorySeq || 0;
    const reset = stream !== state.petMemoryStreamId || after > lastId || (after > 0 && after < firstId - 1);
    // reset 时也回传事件(after=0 首拉 = 全量):快照只含首轮 learned,quiz/复习事件
    // 不在其中 —— 丢了它们网页记忆本就漏记抽查结果。app 端 snapshot.concat(events) 已幂等。
    const events = state.petMemoryEvents.filter(event => event.id > after);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ streamId: state.petMemoryStreamId, firstId, lastId, reset, events, snapshot: reset ? learnedSnapshot() : undefined }));
  }
  // 网页轮询：小词灵「当前页词」+ 代际。点词/翻页/补位 bump epoch，网页据此对齐预览。
  // 派大星:优先朗读可见题目;quizId 拒绝已被切走的题目。仅本机回环可触发。
  if (url === '/pet-speech-reset.php') {
    if (req.method !== 'POST' || !nativeLocalRequest(req)) { res.writeHead(403); return res.end(); }
    if (Number(req.headers['x-wordpaper-user-id']) === Number(CFG.srsUserId)) resetSpeechPlayback();
    res.writeHead(204); return res.end();
  }
  if (desktopSpeechRoutes.has(url)) {
    const requestingUser = req.headers['x-wordpaper-user-id'];
    if (!trustedModelRequest(req) || (requestingUser && CFG.srsUserId && Number(requestingUser) !== Number(CFG.srsUserId))) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: '请在当前桌面账号中使用语音。' }));
    }
  }
  if (url === '/pet-voices.json') {
    if(req.method!=='GET'){res.writeHead(405);return res.end();}
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
    const active = selectedVoice();
    return res.end(JSON.stringify({ok:true,voices:active.custom ? [active] : speechModule.VOICES,selected:active.id,dark:petSkin(CFG.uiTheme).dark===true}));
  }
  if (url === '/pet-voice.php' || url === '/pet-voice-preview.php') {
    if(req.method!=='POST'){res.writeHead(405);return res.end();}
    if(!trustedLocalMutation(req)){res.writeHead(403);return res.end();}
    const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
    return readBody(req,res,body=>{
      let payload;try{payload=JSON.parse(body.toString());}catch{return reply(400,{ok:false,error:'invalid-request'});}
      if(url==='/pet-voice-preview.php' && payload?.action==='stop') {
        if(payload.id===voicePreviewId){voicePreviewUntil=0;voicePreviewId='';}
        return reply(200,{ok:true});
      }
      const active = selectedVoice();
      const voice = active.custom ? (payload?.voiceId === active.id && active) : speechModule.voiceById(payload?.voiceId);
      if(!voice)return reply(400,{ok:false,error:'invalid-voice'});
      if(url==='/pet-voice.php') {
        if (voice.custom) return reply(200,{ok:true,selected:voice.id});
        const previous=CFG.speechVoice;CFG.speechVoice=voice.id;
        if(!saveConfig()){CFG.speechVoice=previous;return reply(500,{ok:false,error:'保存失败，请重试'});}
        resetSpeechPlayback();
        return reply(200,{ok:true,selected:voice.id});
      }
      ttsStopNow();
      const id=require('crypto').randomBytes(18).toString('hex');voicePreviewId=id;voicePreviewUntil=Date.now()+60000;
      res.on('close',()=>{if(!res.writableEnded && voicePreviewId===id){voicePreviewUntil=0;voicePreviewId='';}});
      for(const [key,clip] of voicePreviewClips)if(clip.expires<Date.now())voicePreviewClips.delete(key);
      while(voicePreviewClips.size>=8)voicePreviewClips.delete(voicePreviewClips.keys().next().value);
      prepareSpeech(speechModule.SAMPLE,voice.id,(err,audio)=>{
        if(voicePreviewId!==id)return reply(409,{ok:false,error:'preview-replaced'});
        if(err){voicePreviewUntil=0;voicePreviewId='';return reply(503,{ok:false,error:err.status ? err.message : '声音暂不可用'});}
        voicePreviewClips.set(id,{...audio,expires:Date.now()+600000});
        reply(200,{ok:true,id,url:'/pet-voice-audio.php?id='+id,cues:audio.cues,fallback:audio.fallback});
      });
    });
  }
  if (url === '/pet-voice-audio.php') {
    if(req.method!=='GET' && req.method!=='HEAD'){res.writeHead(405);return res.end();}
    return serveVoicePreview(req,res,new URL(req.url,'http://localhost').searchParams.get('id'));
  }
  if (url === '/pet-speak.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    let index = 0;
    try { const q = new URL(req.url, 'http://localhost').searchParams; index = parseInt(q.get('i') || '0', 10) || 0; } catch {}
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {}
      const result = patrickSpeakWord(index, payload.quizId);
      res.writeHead(result.error === 'stale-quiz' ? 409 : 200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(result));
    });
  }
  if (url === '/pet-key.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {}
      try { return handlePatrickShortcut(payload, res); }
      catch (error) {
        console.error('[companion] shortcut failed:', error.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'shortcut-failed' }));
      }
    });
  }
  // 图片发布且气泡完成入场后才开始音频,不靠估算时长决定收起。
  if (url === '/pet-speak-shown.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {}
      const spoken = startSpeakCardAudio(payload.id, payload.version);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, spoken }));
    });
  }
  if (url === '/pet-speak-finished.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req,res,body=>{
      let payload={}; try { payload=JSON.parse(body.toString('utf8') || '{}') || {}; } catch {}
      const accepted=completeSpeakPart(payload.id,payload.part,payload.error===true);
      res.writeHead(200,{'Content-Type':'application/json'}); res.end(JSON.stringify({ok:true,accepted}));
    });
  }
  // 开关 AI 对话浮窗(点击派大星 / 菜单栏 / 网页都能调)
  if (url === '/pet-chat-window.php') {
    console.error('[companion] chat-window 请求到达:', req.url);
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    let action = 'toggle';
    try { action = new URL(req.url, 'http://localhost').searchParams.get('action') || 'toggle'; } catch {}
    if (action === 'close') { stopChatWindow(); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, open: false })); }
    if (action === 'open') {
      const r = startChatWindow();
      console.error('[companion] startChatWindow ->', JSON.stringify(r));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(Object.assign({ open: true }, r)));
    }
    if (chatWinChild) { stopChatWindow(); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, open: false })); }
    const r = startChatWindow();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(Object.assign({ open: true }, r)));
  }
  // 抽查卡真正滑入上屏 → 这时才朗读考题词(只有这一个词,其它一律不响)。
  if (url === '/pet-quiz-shown.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    const q = patrickQuizState;
    if (!q || !patrickVisible || speakCardState || Date.now()<voicePreviewUntil) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, spoken: false })); }
    const word = q.word.word;
    // 到点播报:先让派大星喊一句「该复习了」,再念考题词(卡片此刻正印着它)。
    // 用户要的「到点了直接弹出来 + 播报」就是这条。
    pushPatrickCmd({ cmd: 'bubble', lines: [{ text: '⏰ 到点啦，考你一个词～', size: 11, bold: true }], ms: 3200 });
    // 卡片已上屏 → 现在正是出声的时刻。先确保音频就绪(命中缓存则同步返回),
    // 就绪后立刻入队;ttsSpeak 会直接从缓存 afplay,音画同步。
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, spoken: true, word }));
    ttsQueue.length = 0;
    ttsEnqueue([{ text: word }], { allow: [word] });
    return;
  }
  // 造句练习:开/关小窗;取当前考题词(网页用它渲染标题);提交句子交给 DeepSeek 批改。
  if (url === '/pet-sentence-window.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    let action = 'toggle';
    try { action = new URL(req.url, 'http://localhost').searchParams.get('action') || 'toggle'; } catch {}
    if (action === 'close') { stopSentenceWindow(); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, open: false })); }
    // 只有刚作答过的题才能造句(还没答题 → 没有题可造)
    const lq = state.lastQuiz;
    if (!lq || !lq.word) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, open: false, error: '还没有答过题' }));
    }
    if (action === 'open' || (action === 'toggle' && !sentenceWinChild)) {
      // 造句期间卡片要留在屏上当参考,而且绝不能出下一题。
      quizResultUntil = 0;          // 卡片不再按 8s 计时撤除(改由关窗流程处理)
      // 先立刻 spawn 窗口(感知优先);输入法切换并行做 —— 两次 osascript 启动
      // 各花 300–800ms,放在窗口前会白白挡住开窗。
      const r = startSentenceWindow();
      if (!imeRestoreTo) {
        currentInputSource(cur => { imeRestoreTo = cur || ''; });
        selectInputSource(EN_INPUT_SOURCE);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(Object.assign({ open: true, word: lq.word }, r)));
    }
    stopSentenceWindow();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, open: false }));
  }
  // 造句窗请求把输入法切成英文(页面 focus 时调用)。只切英文,不负责切回 ——
  // 切回由关窗流程统一处理,避免页面反复调用来回跳。
  if (url === '/pet-ime.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    let lang = 'en';
    try { lang = new URL(req.url, 'http://localhost').searchParams.get('lang') || 'en'; } catch {}
    if (!imeRestoreTo) currentInputSource(cur => { imeRestoreTo = cur || ''; });
    if (lang === 'en') selectInputSource(EN_INPUT_SOURCE);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, lang }));
  }
  /* 目标达成庆祝:派大星连跳+撒星星+欢呼音效。网页达标打卡时调。 */
  if (url === '/pet-celebrate.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    if (patrickVisible) {
      pushPatrickCmd({ cmd: 'celebrate', ms: 3500 });
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, celebrated: patrickVisible }));
  }
  /* 造句错题集:列表(GET) / 标星、删除、备注(POST) / 导出(md|json)。
   * 只收「有值得整理之处」的句子(非满分或没用上词),满分不入库。 */
  if (url === '/pet-sentence-notes.json') {
    const kind = (() => { try { return new URL(req.url, 'http://localhost').searchParams.get('kind') || ''; } catch { return ''; } })();
    let notes = state.sentenceNotes || [];
    if (kind) notes = notes.filter(n => n.kind === kind);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, notes, total: (state.sentenceNotes || []).length }));
  }
  if (url === '/pet-sentence-notes.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {}
      const reply = (obj) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const list = state.sentenceNotes || (state.sentenceNotes = []);
      const id = Number(payload.id) || 0;
      const note = list.find(n => Number(n.id) === id);
      if (payload.action === 'star') {
        if (!note) return reply({ ok: false, error: '条目不存在' });
        note.starred = payload.starred === undefined ? !note.starred : Boolean(payload.starred);
        saveState();
        return reply({ ok: true, id: note.id, starred: note.starred });
      }
      if (payload.action === 'delete') {
        const idx = list.findIndex(n => Number(n.id) === id);
        if (idx < 0) return reply({ ok: false, error: '条目不存在' });
        list.splice(idx, 1);
        saveState();
        return reply({ ok: true });
      }
      if (payload.action === 'note') {
        if (!note) return reply({ ok: false, error: '条目不存在' });
        note.memo = String(payload.memo || '').slice(0, 500);
        saveState();
        return reply({ ok: true, id: note.id, memo: note.memo });
      }
      return reply({ ok: false, error: 'action must be star|delete|note' });
    });
  }
  /* 错题集导出:md(整理成复习清单) / json(可再处理)。默认全部,?kind= 过滤,?starred=1 只要星标。 */
  if (url === '/pet-sentence-notes-export') {
    let kind = '', starredOnly = false, format = 'md';
    try {
      const q = new URL(req.url, 'http://localhost').searchParams;
      kind = q.get('kind') || '';
      starredOnly = q.get('starred') === '1';
      format = (q.get('format') || 'md').toLowerCase();
    } catch {}
    let notes = (state.sentenceNotes || []).slice();
    if (kind) notes = notes.filter(n => n.kind === kind);
    if (starredOnly) notes = notes.filter(n => n.starred);
    notes.sort((a, b) => (b.at || 0) - (a.at || 0));
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'json') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="wordpaper-sentence-notes-${stamp}.json"`,
        'Cache-Control': 'no-store',
      });
      return res.end(JSON.stringify({ format: 'wordpaper-sentence-notes', schemaVersion: 1, exportedAt: new Date().toISOString(), notes }, null, 2));
    }
    const KIND_LABEL = { error: '❌ 用法/语法问题', awkward: '⚠️ 不够地道', unused: '🚫 没用上这个词' };
    const lines = ['# 造句错题集', '', `> 导出于 ${new Date().toLocaleString('zh-CN')} · 共 ${notes.length} 条`, ''];
    notes.forEach((n, i) => {
      const when = n.at ? new Date(n.at).toLocaleString('zh-CN') : '';
      lines.push(`## ${i + 1}. ${n.word}${n.starred ? ' ⭐' : ''}`);
      lines.push('');
      lines.push(`- ${KIND_LABEL[n.kind] || n.kind}${n.score ? ` · ${n.score}/5` : ''} · ${when}`);
      if (n.meaning) lines.push(`- 释义：${n.pos ? n.pos + ' ' : ''}${n.meaning}`);
      lines.push('');
      lines.push(`**我写的**：${n.mine}`);
      if (n.fixed) lines.push(`**改成**：${n.fixed}`);
      if (n.feedback) lines.push(`**点评**：${n.feedback}`);
      if (n.example) lines.push(`**例句**：${n.example.replace(/\n/g, ' / ')}`);
      if (n.memo) lines.push(`**我的笔记**：${n.memo}`);
      lines.push('');
    });
    res.writeHead(200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="wordpaper-sentence-notes-${stamp}.md"`,
      'Cache-Control': 'no-store',
    });
    res.end(lines.join('\n'));
    return;
  }
  // 造句窗的数据源:当前词 + 本次对错
  if (url === '/pet-sentence.json') {
    const lq = state.lastQuiz || null;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ ok: !!lq, quiz: lq }));
  }
  // 提交造句 → DeepSeek 批改。返回 { ok, feedback, fixed, score }。
  if (url === '/pet-sentence.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedModelRequest(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {}
      const lq = { ...(state.lastQuiz || {}) };
      const userId = modelAccount(req);
      if (!userId || (lq.userId && lq.userId !== userId)) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, code: 'account_mismatch', error: '账号已切换，请在当前账号重新答题后造句。' }));
      }
      lq.userId = userId;
      const word = String(lq.word || '');
      const sentence = String(payload.sentence || '').trim();
      if (!word) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: '还没有答过题' })); }
      if (!sentence) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: '句子是空的' })); }
      if (sentence.length > 400) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: '句子太长了（400 字符以内）' })); }
      // 要求模型只回 JSON,前端好解析;判分维度固定,方便稳定显示。
      const grading = require('./lib/mini-sentence');
      const prompt = grading.gradingPrompt(word, lq.meaning, sentence);
      askMagpie(prompt, (reply, modelError) => {
        const text = String(reply || '').trim();
        if (!text) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, code: modelError?.code || 'invalid_response', error: modelError?.message || '模型没有返回有效批改，请重试。' }));
        }
        let parsed;
        try { parsed = grading.parseGrading(text); }
        catch (error) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, code: error.code, error: error.message }));
        }
        const score = parsed.score;
        // 例句:先用本地词典里这个词的原句(离线、可靠),再补模型新造的一句。
        let dictExample = '';
        try {
          const ex = exampleForWord(lq.library || CFG.library, lq, 0, userId);
          if (ex && ex.en) dictExample = ex.zh ? ex.en + '\n' + ex.zh : ex.en;
        } catch {}
        const modelExample = parsed && parsed.example ? String(parsed.example).trim() : '';
        const result = {
          ok: true, word, sentence,
          used: parsed ? parsed.used !== false : null,
          score,
          fixed: parsed && parsed.fixed ? String(parsed.fixed) : '',
          feedback: parsed && parsed.feedback ? String(parsed.feedback) : text,
          // 例句给两条:词典原句(权威)+ DeepSeek 新造(贴近当前语境)
          example: dictExample || modelExample,
          example2: dictExample && modelExample ? modelExample : '',
        };
        // 自动收录到「造句错题集」:只要这次不是满分(有错 / 不够地道 / 没用上词),
        // 就把原句、改好的句子、点评、例句一起存起来,方便日后集中复习。
        // 满分的不收录(没有值得整理的点),避免错题集被冲淡。
        const noteworthy = (score != null && score < 5) || result.used === false;
        if (noteworthy) {
          state.sentenceNoteSeq = Math.max(0, Number(state.sentenceNoteSeq) || 0) + 1;
          state.sentenceNotes.unshift({
            id: state.sentenceNoteSeq,
            at: Date.now(),
            word,
            meaning: lq.meaning || '',
            pos: lq.pos || '',
            library: lq.library || CFG.library,
            // 1 = 语法/用法错误(type: 'error'),2~4 = 不够地道('awkward'),未用上词('unused')
            kind: result.used === false ? 'unused' : (score <= 2 ? 'error' : 'awkward'),
            score,
            used: result.used,
            mine: sentence,
            fixed: result.fixed || '',
            feedback: result.feedback || '',
            example: result.example || '',
            example2: result.example2 || '',
            starred: false,
          });
          // 上限 500 条,超出丢最旧的;星标的不参与淘汰
          if (state.sentenceNotes.length > 500) {
            const starred = state.sentenceNotes.filter(n => n.starred);
            const rest = state.sentenceNotes.filter(n => !n.starred).slice(0, Math.max(0, 500 - starred.length));
            state.sentenceNotes = rest.concat(starred).sort((a, b) => b.at - a.at);
          }
          saveState();
        }
        // 记进事件流,网页记忆本能看到「造句」这条练习记录。
        state.petMemorySeq = Math.max(0, Number(state.petMemorySeq) || 0) + 1;
        const activityEvent = {
          id: state.petMemorySeq, at: Date.now(), library: lq.library || CFG.library,
          word: { word, meaning: lq.meaning || '' }, action: 'sentence',
          score, sentence: sentence.slice(0, 200), correct: null, page: 0, refilled: false, userId: lq.userId,
        };
        persistLearningActivity(activityEvent);
        state.petMemoryEvents.push(activityEvent);
        state.petMemoryEvents = state.petMemoryEvents.slice(-160);
        saveState();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      }, { userId, grading: true, maxTokens: 1200 });
    });
  }
  // 多轮 AI 对话(常驻浮窗用)
  if (url === '/pet-chat.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedModelRequest(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {}
      if (payload.reset) {
        const sess = activeChatSession(false);
        if (sess) { sess.messages = []; sess.updatedAt = Date.now(); saveState(); }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, reset: true }));
      }
      const msg = String(payload.message || '').trim();
      if (!msg) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: 'empty message' })); }
      chatWithMagpie(msg, (reply, err) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(reply ? { ok: true, reply } : { ok: false, error: err || 'no-reply' }));
      }, modelAccount(req));
    });
  }
  // 对话历史(浮窗打开时回填)
  if (url === '/pet-chat-history.json') {
    // 可选 ?session=<id> 取指定会话;不带则取当前会话。
    let wantId = '';
    try { wantId = new URL(req.url, 'http://localhost').searchParams.get('session') || ''; } catch {}
    const list = chatSessions();
    let sess = wantId ? list.find(x => x.id === wantId) : activeChatSession(false);
    // 会话被删/不存在 → 退回最近更新的那个
    if (!sess && list.length) sess = list.slice().sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))[0];
    if (sess && sess.id !== state.chatSessionId) { state.chatSessionId = sess.id; saveState(); }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({
      ok: true,
      sessionId: sess ? sess.id : '',
      sessionTitle: sess ? (sess.title || chatTitleFrom(sess.messages)) : '',
      history: sess && Array.isArray(sess.messages) ? sess.messages : [],
      sessions: list.slice()
        .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
        .map(chatSessionSummary),
      // 提问建议:按当前页的词生成(点一下就填进输入框,省得自己组织问题)
      suggestions: chatSuggestions(),
    }));
  }
  /* 对话管理:新建 / 切换 / 重命名 / 删除 / 导出。全部仅本机回环 + Origin 校验。 */
  if (url === '/pet-chat-session.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {}
      const action = String(payload.action || '');
      const list = chatSessions();
      const reply = (obj) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

      if (action === 'new') {
        // 必须**新建**一条,不能复用当前会话:复用会把正在聊的内容清空
        // (用户点「新对话」的预期是并存,不是销毁旧对话)。
        // 例外:当前会话本来就是空的新对话 → 直接复用它,避免刷出一堆空条目。
        const cur = activeChatSession(false);
        if (cur && Array.isArray(cur.messages) && cur.messages.length === 0) {
          cur.title = '新对话';
          cur.createdAt = cur.updatedAt = Date.now();
          state.chatSessionId = cur.id;
          saveState();
          return reply({ ok: true, sessionId: cur.id, sessions: list.map(chatSessionSummary), reused: true });
        }
        const sess = {
          id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          title: '新对话', createdAt: Date.now(), updatedAt: Date.now(), messages: [],
        };
        list.push(sess);
        state.chatSessionId = sess.id;
        trimChatSessions();
        saveState();
        return reply({ ok: true, sessionId: sess.id, sessions: list.map(chatSessionSummary) });
      }
      if (action === 'select') {
        const id = String(payload.id || '');
        const sess = list.find(x => x.id === id);
        if (!sess) return reply({ ok: false, error: '会话不存在' });
        state.chatSessionId = id;
        saveState();
        return reply({ ok: true, sessionId: id, sessionTitle: sess.title || chatTitleFrom(sess.messages), history: sess.messages || [] });
      }
      if (action === 'rename') {
        const sess = list.find(x => x.id === String(payload.id || ''));
        if (!sess) return reply({ ok: false, error: '会话不存在' });
        const title = String(payload.title || '').trim().slice(0, 60);
        if (!title) return reply({ ok: false, error: '标题不能为空' });
        sess.title = title;
        sess.updatedAt = Date.now();
        saveState();
        return reply({ ok: true, id: sess.id, title });
      }
      if (action === 'delete') {
        const id = String(payload.id || '');
        const idx = list.findIndex(x => x.id === id);
        if (idx < 0) return reply({ ok: false, error: '会话不存在' });
        list.splice(idx, 1);
        if (state.chatSessionId === id) {
          const next = list.slice().sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))[0];
          state.chatSessionId = next ? next.id : '';
        }
        saveState();
        return reply({ ok: true, sessions: list.map(chatSessionSummary), sessionId: state.chatSessionId || '' });
      }
      if (action === 'clear') {
        // 只清空当前会话的消息,保留会话本身(等价于「清屏重来」)
        const sess = activeChatSession(false);
        if (sess) { sess.messages = []; sess.updatedAt = Date.now(); saveState(); }
        return reply({ ok: true });
      }
      return reply({ ok: false, error: 'action must be new|select|rename|delete|clear' });
    });
  }
  /* 导出对话:md(默认,好读)或 json(完整)。?id=<sessionId> 导单个,不带导全部。 */
  if (url === '/pet-chat-export') {
    const list = chatSessions();
    let wantId = '', format = 'md';
    try {
      const q = new URL(req.url, 'http://localhost').searchParams;
      wantId = q.get('id') || '';
      format = (q.get('format') || 'md').toLowerCase();
    } catch {}
    const picked = wantId ? list.filter(x => x.id === wantId) : list.slice().sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    if (!picked.length) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: '没有可导出的对话' })); }
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'json') {
      const data = { format: 'wordpaper-chat', schemaVersion: 1, exportedAt: new Date().toISOString(), sessions: picked };
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="wordpaper-chat-${stamp}.json"`,
        'Cache-Control': 'no-store',
      });
      return res.end(JSON.stringify(data, null, 2));
    }
    const md = chatExportMarkdown(picked);
    res.writeHead(200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="wordpaper-chat-${stamp}.md"`,
      'Cache-Control': 'no-store',
    });
    res.end(md);
    return;
  }
  // 问 DeepSeek(本地 magpie)一个关于当前词的问题,回答显示在气泡里
  if (url === '/pet-ask.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedModelRequest(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {}
      const words = petFirstPassWords();
      const word = payload.word || (words[payload.index || 0] && words[payload.index || 0].word) || '';
      if (payload.clear) ttsClear();     // 提问时别再念旧词
      const question = String(payload.question || '').trim()
        || (word ? `用简单的话讲讲 "${word}" 这个词,怎么记、常见搭配是什么` : '');
      if (!question) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: 'empty question' })); }
      askMagpie(question, (answer, error) => {
        const text = String(answer || '').trim();
        if (text) {
          answerCardState = { word, answer: text, at: Date.now() };
          renderAnswerCard();
          pushPatrickCmd({ cmd: 'answer-card', ms: 15000 });
          // 不再自动朗读:用户没要求,且容易和卡片上的词不一致。
        } else {
          pushPatrickCmd({ cmd: 'bubble', lines: [{ text: error?.message || '模型暂时不可用', size: 11 }], ms: 6000 });
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: Boolean(text), answer: text, word, error: error?.message }));
      }, { userId: modelAccount(req) });
    });
  }
  // 桌宠工坊: 读取当前形象包、行为参数与动作组合
  if (url === '/pet-studio.json') {
    const studio = petStudio.loadStudioState();
    const packs = petStudio.listPacks().map(p => ({
      id: p.id, name: p.name, author: p.author, builtIn: p.builtIn,
      cols: p.cell.cols, rows: p.cell.rows, cellW: p.cell.w, cellH: p.cell.h,
      frameMap: p.frameMap,
      previewUrl: `pet-pack-asset.php?id=${encodeURIComponent(p.id)}&t=${p.createdAt || 1}`,
    }));
    const sz = state.patrickSize && Number(state.patrickSize.w) ? state.patrickSize : PATRICK_DEFAULT;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({
      ok: true,
      studio,
      packs,
      behavior: {
        petMode: CFG.petMode,
        petSize: Math.round(Number(sz.w) || PATRICK_DEFAULT.w),
        petRoam: CFG.petRoam !== false,
        petRoamInterval: Number(CFG.petRoamInterval) || 11,
        quizAutoStart: CFG.quizAutoStart !== false,
        quizIntervalSec: Number(CFG.quizIntervalSec) || 300,
      },
      frameKeys: Object.keys(petStudio.DEFAULT_FRAME_MAP),
    }));
  }
  if (url === '/pet-pack-asset.php') {
    let id = 'patrick';
    try { id = new URL(req.url, 'http://localhost').searchParams.get('id') || 'patrick'; } catch {}
    const pack = petStudio.getPack(id);
    if (!pack || !pack.sheetPath || !fs.existsSync(pack.sheetPath)) {
      res.writeHead(404); return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache' });
    return fs.createReadStream(pack.sheetPath).pipe(res);
  }
  if (url === '/pet-pack-export.json') {
    let id = 'patrick';
    try { id = new URL(req.url, 'http://localhost').searchParams.get('id') || 'patrick'; } catch {}
    const exported = petStudio.exportPackJson(id);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(exported, null, 2));
  }
  if (url === '/pet-studio-settings.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch { res.writeHead(400); return res.end(JSON.stringify({ ok: false, error: 'invalid json' })); }
      const studio = petStudio.saveStudioState(payload.resetCombos ? Object.assign({}, payload, { actionCombos: petStudio.DEFAULT_ACTION_COMBOS }) : payload);
      if (typeof payload.petRoam === 'boolean') CFG.petRoam = payload.petRoam;
      if (Number.isFinite(Number(payload.petRoamInterval))) CFG.petRoamInterval = Math.max(3, Math.min(60, Math.round(Number(payload.petRoamInterval))));
      if (typeof payload.quizAutoStart === 'boolean') CFG.quizAutoStart = payload.quizAutoStart;
      if (Number.isFinite(Number(payload.quizIntervalSec))) CFG.quizIntervalSec = Math.max(60, Math.min(1800, Math.round(Number(payload.quizIntervalSec))));
      if (Number.isFinite(Number(payload.petSize))) {
        const w = Math.max(PATRICK_MIN, Math.min(PATRICK_MAX, Math.round(Number(payload.petSize))));
        const pack = petStudio.getPack(studio.activePackId);
        const aspect = (pack.cell.h || 208) / Math.max(1, pack.cell.w || 192);
        state.patrickSize = { w, h: Math.max(PATRICK_MIN, Math.min(PATRICK_MAX, Math.round(w * aspect))) };
      }
      saveConfig(); saveState();
      if (patrickVisible) startPatrickPet();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, studio }));
    });
  }
  if (url === '/pet-studio-pack.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    let action = 'import', delId = '';
    try {
      const sp = new URL(req.url, 'http://localhost').searchParams;
      action = sp.get('action') || 'import';
      delId = sp.get('id') || '';
    } catch {}
    if (action === 'delete') {
      const deleted = petStudio.deletePack(delId);
      if (deleted && patrickVisible) startPatrickPet();
      res.writeHead(deleted ? 200 : 400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: deleted, error: deleted ? undefined : '内置形象无法删除' }));
    }
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch { res.writeHead(400); return res.end(JSON.stringify({ ok: false, error: 'invalid json' })); }
      try {
        const imported = petStudio.importPack(payload);
        if (patrickVisible) startPatrickPet();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, pack: imported.pack, studio: imported.studioState }));
      } catch (err) {
        res.writeHead(err.status || 400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message || '导入桌宠失败' }));
      }
    }, MAX_MEDIA_BODY_BYTES);
  }
  if (url === '/pet-studio-test.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {}
      const studio = petStudio.loadStudioState();
      const id = String(payload.comboId || 'onTap');
      const combo = payload.combo || (studio.actionCombos && studio.actionCombos[id]) || petStudio.DEFAULT_ACTION_COMBOS.onTap;
      if (patrickVisible) {
        pushPatrickCmd({
          cmd: 'combo',
          frames: combo.frames,
          intervalMs: combo.intervalMs,
          effect: combo.effect,
          lines: [{ text: `✨ 试播动作：${combo.label || id}`, size: 11, bold: true }],
          ms: 3600,
        });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, shown: Boolean(patrickVisible) }));
    });
  }
  // 派大星或外部触发小说翻页信号队列
  if (url === '/desktop-live-events') {
    req.setTimeout(0);
    res.setTimeout(0);
    if (req.socket && req.socket.setNoDelay) req.socket.setNoDelay(true);
    if (res.socket && res.socket.setNoDelay) res.socket.setNoDelay(true);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    // 2KB WebKit/CFNetwork initial padding forces immediate chunk flush for small SSE events
    res.write(': connected ' + ' '.repeat(2048) + '\n\n');
    liveSseClients.add(res);
    const keepalive = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
    if (keepalive.unref) keepalive.unref();
    req.on('close', () => {
      clearInterval(keepalive);
      liveSseClients.delete(res);
    });
    return;
  }
  if (url === '/pet-novel-page.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    let dir = 1, action = 'turn';
    try {
      const sp = new URL(req.url, 'http://localhost').searchParams;
      if (sp.get('action')) action = String(sp.get('action'));
      dir = Number(sp.get('dir')) < 0 ? -1 : 1;
    } catch {}
    state.novelPageSeq = Math.max(0, Number(state.novelPageSeq) || 0) + 1;
    state.novelPageDir = dir;
    state.novelPageAction = action;
    let turned = null;
    if (action === 'turn') {
      turned = turnNovelDirect(dir);
      state.novelPageId = turned ? turned.novelId : '';
      state.novelPageIndex = turned ? turned.pageIndex : null;
      state.novelTotalPages = turned ? turned.totalPages : null;
    } else if (action === 'translate') {
      state.novelPageIndex = null;
      podcastLiveState.translating = true;
      podcastLiveState.translateStatus = '✨ AI 正在翻译本页…';
      armTranslateSafetyTimer();
      broadcastLiveEvent('live', {
        channel: podcastLiveState.channel,
        contentVer: podcastLiveState.contentVer,
        canvasVer: podcastLiveState.canvasVer || 0,
        canvasContentVer: liveCanvasFrame.contentVer || 0,
        translating: true,
        translateStatus: podcastLiveState.translateStatus,
      });
    }
    const evPayload = Object.assign(
      { seq: state.novelPageSeq, dir, action },
      turned ? { novelId: turned.novelId, pageIndex: turned.pageIndex, totalPages: turned.totalPages } : {}
    );
    broadcastLiveEvent('novel-page', evPayload);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(Object.assign({ ok: true }, evPayload)));
  }
  if (url === '/pet-novel-page.json') {
    const out = {
      ok: true,
      seq: Number(state.novelPageSeq) || 0,
      dir: Number(state.novelPageDir) || 1,
      action: state.novelPageAction || 'turn',
    };
    if (out.action === 'turn' && Number.isInteger(state.novelPageIndex)) {
      out.novelId = state.novelPageId || '';
      out.pageIndex = state.novelPageIndex;
      out.totalPages = state.novelTotalPages || 1;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(out));
  }
  // 内存级实时壁纸帧上传/读取（单词与小说频道 1:1 保留用户调整的字号、拖拽位置、照片缩放，零磁盘写入）
  if (url === '/desktop-live-canvas.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      if (!body || !body.length) { res.writeHead(400); return res.end(JSON.stringify({ ok: false })); }
      const rawCt = String(req.headers['content-type'] || 'image/png');
      const parsedMeta = parseLiveCanvasThemeHeader(req.headers['x-wordpaper-theme']);
      liveCanvasFrame.buf = body;
      liveCanvasFrame.mime = /^image\/(png|jpeg|webp)/i.test(rawCt) ? rawCt.split(';')[0] : 'image/png';
      liveCanvasFrame.ver += 1;
      if (parsedMeta && parsedMeta.theme) {
        liveCanvasFrame.theme = parsedMeta.theme;
        liveCanvasFrame.themeExplicit = true;
        liveCanvasFrame.bgPattern = parsedMeta.bgPattern || podcastLiveState.bgPattern || 'none';
        liveCanvasFrame.hasBgImage = Boolean(parsedMeta.hasBgImage);
        liveCanvasFrame.photoBg = parsedMeta.photoBg || null;
        podcastLiveState.theme = parsedMeta.theme;
        if (parsedMeta.bgPattern) podcastLiveState.bgPattern = parsedMeta.bgPattern;
        if (parsedMeta.channel) podcastLiveState.channel = parsedMeta.channel;
      } else {
        liveCanvasFrame.theme = podcastLiveState.theme || null;
        liveCanvasFrame.themeExplicit = false;
        liveCanvasFrame.bgPattern = podcastLiveState.bgPattern || 'none';
        liveCanvasFrame.hasBgImage = Boolean(podcastLiveState.bgImage);
        liveCanvasFrame.photoBg = null;
      }
      liveCanvasFrame.contentVer = Number(podcastLiveState.contentVer) || 0;
      podcastLiveState.canvasVer = liveCanvasFrame.ver;
      if (podcastLiveState.active && podcastLiveState.desktopWallpaper) startLiveWallpaperWindow();
      broadcastLiveEvent('live', {
        channel: podcastLiveState.channel,
        contentVer: podcastLiveState.contentVer,
        canvasVer: liveCanvasFrame.ver,
        canvasContentVer: liveCanvasFrame.contentVer,
        theme: liveCanvasFrame.theme,
        bgPattern: liveCanvasFrame.bgPattern,
        hasBgImage: liveCanvasFrame.hasBgImage,
        photoBg: liveCanvasFrame.photoBg,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, canvasVer: liveCanvasFrame.ver }));
    }, MAX_MEDIA_BODY_BYTES);
  }
  if (url === '/desktop-live-canvas.png') {
    if (!liveCanvasFrame.buf) { res.writeHead(404); return res.end(); }
    const headers = {
      'Content-Type': liveCanvasFrame.mime || 'image/png',
      'Cache-Control': 'no-store',
      'Content-Length': liveCanvasFrame.buf.length,
      'X-WordPaper-Canvas-Ver': String(liveCanvasFrame.ver),
    };
    if (liveCanvasFrame.theme) {
      const encoded = encodeLiveCanvasThemeHeader(liveCanvasFrame);
      if (encoded) headers['X-WordPaper-Theme'] = encoded;
    }
    res.writeHead(200, headers);
    return res.end(liveCanvasFrame.buf);
  }
  // 实时播客桌面壁纸 + 派大星听播客专属态同步通道
  if (url === '/desktop-live-podcast.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {}
      const active = payload.active !== undefined ? Boolean(payload.active) : podcastLiveState.active;
      podcastLiveState.active = active;
      if (['words', 'novel', 'podcast'].includes(payload.channel)) podcastLiveState.channel = payload.channel;
      if (payload.desktopWallpaper !== undefined) podcastLiveState.desktopWallpaper = Boolean(payload.desktopWallpaper);
      if (payload.patrickMode !== undefined) podcastLiveState.patrickMode = Boolean(payload.patrickMode);
      if (!active) {
        podcastLiveState.playing = false;
        podcastLiveState.adBreak = false;
        podcastLiveState.adSkipping = false;
        podcastLiveState.adSkipNotice = '';
        podcastLiveState.translating = false;
        podcastLiveState.translateStatus = '';
        clearTranslateSafetyTimer();
        stopLiveWallpaperWindow();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, active: false, liveWallpaperAlive: false }));
      }
      const ackSeq = Number(payload.ackActionSeq) || 0;
      const inToggleGrace = podcastActionAt > 0 && (Date.now() - podcastActionAt < 1200) && ackSeq < podcastActionSeq;
      if (payload.podcastId !== undefined) podcastLiveState.podcastId = String(payload.podcastId || '');
      if (payload.title !== undefined) podcastLiveState.title = String(payload.title || '');
      if (payload.showTitle !== undefined) podcastLiveState.showTitle = String(payload.showTitle || '');
      if (payload.playing !== undefined && !inToggleGrace) podcastLiveState.playing = Boolean(payload.playing);
      if (payload.currentTime !== undefined && !inToggleGrace) podcastLiveState.currentTime = Math.max(0, Number(payload.currentTime) || 0);
      if (payload.timeOffset !== undefined) podcastLiveState.timeOffset = Number(payload.timeOffset) || 0;
      if (payload.adBreak !== undefined) podcastLiveState.adBreak = Boolean(payload.adBreak);
      if (payload.adSkipping !== undefined) podcastLiveState.adSkipping = Boolean(payload.adSkipping);
      if (payload.adSkipNotice !== undefined) podcastLiveState.adSkipNotice = String(payload.adSkipNotice || '').slice(0, 120);
      if (payload.translating !== undefined) {
        podcastLiveState.translating = Boolean(payload.translating);
        if (!podcastLiveState.translating) {
          clearTranslateSafetyTimer();
          if (payload.translateStatus === undefined) podcastLiveState.translateStatus = '';
        } else {
          armTranslateSafetyTimer();
        }
      }
      if (payload.translateStatus !== undefined) {
        podcastLiveState.translateStatus = String(payload.translateStatus || '').slice(0, 120);
      }
      if (payload.durationSec !== undefined) podcastLiveState.durationSec = Math.max(0, Number(payload.durationSec) || 0);
      if (payload.playbackRate !== undefined) podcastLiveState.playbackRate = Math.max(0.5, Math.min(3, Number(payload.playbackRate) || 1));
      podcastLiveState.updatedAt = Date.now();
      if (payload.displayMode) podcastLiveState.displayMode = String(payload.displayMode);
      if (payload.bilingualOrder !== undefined) {
        podcastLiveState.bilingualOrder = payload.bilingualOrder === 'target-top' ? 'target-top' : 'original-top';
      }
      if (payload.targetLang) podcastLiveState.targetLang = String(payload.targetLang);
      if (payload.vocabLibraryLabel !== undefined) podcastLiveState.vocabLibraryLabel = String(payload.vocabLibraryLabel || '词书');
      if (payload.showVocabPanel !== undefined) podcastLiveState.showVocabPanel = Boolean(payload.showVocabPanel);
      if (payload.vocabPanelPosition !== undefined) {
        const pos = String(payload.vocabPanelPosition || '').trim();
        if (['right', 'left', 'bottom'].includes(pos)) podcastLiveState.vocabPanelPosition = pos;
      }
      if (payload.vocabFilterLabel !== undefined) podcastLiveState.vocabFilterLabel = String(payload.vocabFilterLabel || '').slice(0, 64);
      if (payload.theme && typeof payload.theme === 'object') podcastLiveState.theme = payload.theme;
      if (payload.bgPattern !== undefined) podcastLiveState.bgPattern = String(payload.bgPattern || 'soft');
      if (payload.bgImage !== undefined) {
        const nextBgImage = String(payload.bgImage || '');
        if (nextBgImage !== podcastLiveState.bgImage) {
          podcastLiveState.bgImage = nextBgImage;
          podcastLiveState.bgVer += 1;
        }
      }
      if (payload.fontScale !== undefined) podcastLiveState.fontScale = Math.max(0.6, Math.min(2.0, Number(payload.fontScale) || 1));
      if (payload.layoutOffsetX !== undefined) podcastLiveState.layoutOffsetX = Math.max(-40, Math.min(40, Number(payload.layoutOffsetX) || 0));
      if (payload.layoutOffsetY !== undefined) podcastLiveState.layoutOffsetY = Math.max(-35, Math.min(35, Number(payload.layoutOffsetY) || 0));
      let bumpCuesVer = false;
      if (Array.isArray(payload.cues)) {
        podcastLiveState.cues = payload.cues;
        bumpCuesVer = true;
      }
      if (payload.vocabDict && typeof payload.vocabDict === 'object') {
        podcastLiveState.vocabDict = payload.vocabDict;
        bumpCuesVer = true;
      }
      if (Array.isArray(payload.vocabOrder)) {
        podcastLiveState.vocabOrder = payload.vocabOrder.slice(0, 30);
        bumpCuesVer = true;
      }
      if (bumpCuesVer) {
        podcastLiveState.cuesVer += 1;
      }
      if (payload.novelData !== undefined) {
        if (payload.novelData && typeof payload.novelData === 'object') {
          const nd = payload.novelData;
          const ndOrder = nd.bilingualOrder !== undefined
            ? nd.bilingualOrder
            : podcastLiveState.bilingualOrder;
          const ndShowVocab = nd.showVocabPanel !== undefined
            ? Boolean(nd.showVocabPanel)
            : (podcastLiveState.showVocabPanel !== false);
          const rawNdPos = nd.vocabPanelPosition !== undefined ? String(nd.vocabPanelPosition || '').trim() : '';
          const ndVocabPos = ['right', 'left', 'bottom'].includes(rawNdPos)
            ? rawNdPos
            : (podcastLiveState.vocabPanelPosition || 'right');
          const ndFilterLabel = nd.vocabFilterLabel !== undefined
            ? String(nd.vocabFilterLabel || '').slice(0, 64)
            : String(podcastLiveState.vocabFilterLabel || '');
          const ndLibLabel = nd.vocabLibraryLabel !== undefined
            ? String(nd.vocabLibraryLabel || '词书')
            : (podcastLiveState.vocabLibraryLabel || '词书');
          const ndPageNotes = Array.isArray(nd.pageNotes) ? nd.pageNotes : [];
          if (payload.showVocabPanel === undefined && nd.showVocabPanel !== undefined) {
            podcastLiveState.showVocabPanel = ndShowVocab;
          }
          if (payload.vocabPanelPosition === undefined && ['right', 'left', 'bottom'].includes(rawNdPos)) {
            podcastLiveState.vocabPanelPosition = ndVocabPos;
          }
          if (payload.vocabFilterLabel === undefined && nd.vocabFilterLabel !== undefined) {
            podcastLiveState.vocabFilterLabel = ndFilterLabel;
          }
          if (payload.vocabLibraryLabel === undefined && nd.vocabLibraryLabel !== undefined) {
            podcastLiveState.vocabLibraryLabel = ndLibLabel;
          }
          podcastLiveState.novelData = Object.assign({}, nd, {
            bilingualOrder: ndOrder === 'target-top' ? 'target-top' : 'original-top',
            showVocabPanel: ndShowVocab,
            vocabPanelPosition: ndVocabPos,
            vocabFilterLabel: ndFilterLabel,
            vocabLibraryLabel: ndLibLabel,
            pageNotes: ndPageNotes,
          });
        } else {
          podcastLiveState.novelData = payload.novelData;
        }
        podcastLiveState.contentVer += 1;
      } else if (podcastLiveState.novelData && typeof podcastLiveState.novelData === 'object') {
        const curNd = podcastLiveState.novelData;
        const ndPatch = {};
        let ndChanged = false;
        if (payload.bilingualOrder !== undefined) {
          const nextOrder = podcastLiveState.bilingualOrder || 'original-top';
          if (curNd.bilingualOrder !== nextOrder) { ndPatch.bilingualOrder = nextOrder; ndChanged = true; }
        }
        if (payload.showVocabPanel !== undefined && curNd.showVocabPanel !== podcastLiveState.showVocabPanel) {
          ndPatch.showVocabPanel = podcastLiveState.showVocabPanel; ndChanged = true;
        }
        if (payload.vocabPanelPosition !== undefined && curNd.vocabPanelPosition !== podcastLiveState.vocabPanelPosition) {
          ndPatch.vocabPanelPosition = podcastLiveState.vocabPanelPosition; ndChanged = true;
        }
        if (payload.vocabFilterLabel !== undefined && curNd.vocabFilterLabel !== podcastLiveState.vocabFilterLabel) {
          ndPatch.vocabFilterLabel = podcastLiveState.vocabFilterLabel; ndChanged = true;
        }
        if (payload.vocabLibraryLabel !== undefined && curNd.vocabLibraryLabel !== podcastLiveState.vocabLibraryLabel) {
          ndPatch.vocabLibraryLabel = podcastLiveState.vocabLibraryLabel; ndChanged = true;
        }
        if (ndChanged) {
          podcastLiveState.novelData = Object.assign({}, curNd, ndPatch);
          podcastLiveState.contentVer += 1;
        }
      }
      if (payload.wordsData !== undefined) {
        podcastLiveState.wordsData = payload.wordsData;
        podcastLiveState.contentVer += 1;
      }
      if (podcastLiveState.desktopWallpaper) startLiveWallpaperWindow();
      else stopLiveWallpaperWindow();
      if (podcastLiveState.channel === 'podcast' && podcastLiveState.patrickMode && !patrickVisible && CFG.petMode === 'patrick') {
        try { fs.unlinkSync(PET_CLOSED_PATH); } catch {}
        startPet();
      }
      if (podcastLiveState.channel !== 'podcast' && liveCanvasFrame.ver > 0 && !liveCanvasFrame.themeExplicit && podcastLiveState.theme) {
        liveCanvasFrame.theme = podcastLiveState.theme;
        liveCanvasFrame.bgPattern = podcastLiveState.bgPattern || 'none';
        liveCanvasFrame.hasBgImage = Boolean(podcastLiveState.bgImage);
      }
      const sseCanvasMode = podcastLiveState.channel !== 'podcast' && liveCanvasFrame.ver > 0;
      broadcastLiveEvent('live', {
        channel: podcastLiveState.channel,
        playing: podcastLiveState.playing,
        adBreak: Boolean(podcastLiveState.adBreak),
        adSkipping: Boolean(podcastLiveState.adSkipping),
        adSkipNotice: String(podcastLiveState.adSkipNotice || ''),
        bilingualOrder: podcastLiveState.bilingualOrder || 'original-top',
        showVocabPanel: podcastLiveState.showVocabPanel !== false,
        vocabPanelPosition: podcastLiveState.vocabPanelPosition || 'right',
        vocabFilterLabel: String(podcastLiveState.vocabFilterLabel || ''),
        cuesVer: podcastLiveState.cuesVer,
        contentVer: podcastLiveState.contentVer,
        canvasVer: podcastLiveState.canvasVer,
        bgVer: podcastLiveState.bgVer,
        canvasContentVer: liveCanvasFrame.contentVer || 0,
        translating: Boolean(podcastLiveState.translating),
        translateStatus: String(podcastLiveState.translateStatus || ''),
        theme: sseCanvasMode ? (liveCanvasFrame.theme || podcastLiveState.theme) : podcastLiveState.theme,
        bgPattern: sseCanvasMode ? (liveCanvasFrame.bgPattern || podcastLiveState.bgPattern) : podcastLiveState.bgPattern,
        hasBgImage: sseCanvasMode ? liveCanvasFrame.hasBgImage : Boolean(podcastLiveState.bgImage),
        photoBg: sseCanvasMode ? liveCanvasFrame.photoBg : null,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        ok: true,
        active: true,
        channel: podcastLiveState.channel,
        liveWallpaperAlive: Boolean(liveWallpaperChild),
        patrickVisible: Boolean(patrickVisible),
        pendingAction: podcastActionCmd ? { seq: podcastActionSeq, action: podcastActionCmd, playing: podcastLiveState.playing } : null,
      }));
    }, MAX_MEDIA_BODY_BYTES);
  }
  if (url === '/desktop-live-podcast.json') {
    const qp = new URL(req.url, 'http://localhost').searchParams;
    if (qp.get('ping') === '1') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({
        ok: true,
        ownerPid: String(process.pid),
        active: podcastLiveState.active,
        desktopWallpaper: podcastLiveState.desktopWallpaper,
      }));
    }
    const clientVer = Number(qp.get('ver') || 0);
    const clientCver = Number(qp.get('cver') || 0);
    const hasBgVer = qp.has('bgver');
    const clientBgVer = hasBgVer ? Number(qp.get('bgver')) : NaN;
    const out = {
      ok: true,
      ownerPid: String(process.pid),
      active: podcastLiveState.active,
      channel: podcastLiveState.channel,
      desktopWallpaper: podcastLiveState.desktopWallpaper,
      patrickMode: podcastLiveState.patrickMode,
      podcastId: podcastLiveState.podcastId,
      title: podcastLiveState.title,
      showTitle: podcastLiveState.showTitle,
      playing: podcastLiveState.playing,
      currentTime: podcastLiveState.currentTime,
      timeOffset: Number(podcastLiveState.timeOffset) || 0,
      adBreak: Boolean(podcastLiveState.adBreak),
      adSkipping: Boolean(podcastLiveState.adSkipping),
      adSkipNotice: String(podcastLiveState.adSkipNotice || ''),
      durationSec: podcastLiveState.durationSec,
      playbackRate: podcastLiveState.playbackRate,
      updatedAt: podcastLiveState.updatedAt,
      displayMode: podcastLiveState.displayMode,
      bilingualOrder: podcastLiveState.bilingualOrder || 'original-top',
      targetLang: podcastLiveState.targetLang,
      vocabLibraryLabel: podcastLiveState.vocabLibraryLabel,
      showVocabPanel: podcastLiveState.showVocabPanel !== false,
      vocabPanelPosition: podcastLiveState.vocabPanelPosition || 'right',
      vocabFilterLabel: String(podcastLiveState.vocabFilterLabel || ''),
      theme: podcastLiveState.theme,
      bgPattern: podcastLiveState.bgPattern,
      bgVer: podcastLiveState.bgVer,
      fontScale: podcastLiveState.fontScale || 1,
      layoutOffsetX: podcastLiveState.layoutOffsetX || 0,
      layoutOffsetY: podcastLiveState.layoutOffsetY || 0,
      cuesVer: podcastLiveState.cuesVer,
      contentVer: podcastLiveState.contentVer,
      canvasVer: podcastLiveState.canvasVer || 0,
      canvasContentVer: liveCanvasFrame.contentVer || 0,
      translating: Boolean(podcastLiveState.translating),
      translateStatus: String(podcastLiveState.translateStatus || ''),
      canvasTheme: liveCanvasFrame.theme || podcastLiveState.theme || null,
      canvasBgPattern: liveCanvasFrame.bgPattern || podcastLiveState.bgPattern || 'none',
      canvasHasBgImage: liveCanvasFrame.themeExplicit ? liveCanvasFrame.hasBgImage : Boolean(podcastLiveState.bgImage),
      canvasPhotoBg: liveCanvasFrame.photoBg || null,
    };
    if (clientVer !== podcastLiveState.cuesVer) {
      out.cues = podcastLiveState.cues;
      out.vocabDict = podcastLiveState.vocabDict;
      out.vocabOrder = podcastLiveState.vocabOrder;
    }
    if (!hasBgVer || clientBgVer !== podcastLiveState.bgVer) {
      out.bgImage = podcastLiveState.bgImage;
    }
    if (clientCver !== podcastLiveState.contentVer) {
      out.novelData = podcastLiveState.novelData;
      out.wordsData = podcastLiveState.wordsData;
    }
    return sendCompressed(req, res, 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, JSON.stringify(out));
  }
  if (url === '/desktop-live-podcast-action.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {}
      const act = String(payload.action || '').trim();
      if (act === 'exit') {
        podcastLiveState.active = false;
        podcastLiveState.playing = false;
        podcastLiveState.adBreak = false;
        podcastLiveState.adSkipping = false;
        podcastLiveState.adSkipNotice = '';
        stopLiveWallpaperWindow();
      } else if (act === 'toggle-play') {
        const nowMs = Date.now();
        if (podcastLiveState.playing && podcastLiveState.updatedAt) {
          const elapsed = Math.max(0, (nowMs - podcastLiveState.updatedAt) / 1000) * (Number(podcastLiveState.playbackRate) || 1);
          podcastLiveState.currentTime = Math.max(0, (Number(podcastLiveState.currentTime) || 0) + elapsed);
        }
        podcastLiveState.playing = !podcastLiveState.playing;
        podcastLiveState.updatedAt = nowMs;
        podcastActionAt = nowMs;
      } else if (act === 'skip-ad') {
        podcastLiveState.adSkipping = true;
      }
      podcastActionSeq += 1;
      podcastActionCmd = act;
      broadcastLiveEvent('podcast-action', { seq: podcastActionSeq, action: act, playing: podcastLiveState.playing });
      if (podcastLiveState.channel !== 'podcast' && liveCanvasFrame.ver > 0 && !liveCanvasFrame.themeExplicit && podcastLiveState.theme) {
        liveCanvasFrame.theme = podcastLiveState.theme;
        liveCanvasFrame.bgPattern = podcastLiveState.bgPattern || 'none';
        liveCanvasFrame.hasBgImage = Boolean(podcastLiveState.bgImage);
      }
      const sseCanvasMode = podcastLiveState.channel !== 'podcast' && liveCanvasFrame.ver > 0;
      broadcastLiveEvent('live', {
        channel: podcastLiveState.channel,
        playing: podcastLiveState.playing,
        adBreak: Boolean(podcastLiveState.adBreak),
        adSkipping: Boolean(podcastLiveState.adSkipping),
        adSkipNotice: String(podcastLiveState.adSkipNotice || ''),
        bilingualOrder: podcastLiveState.bilingualOrder || 'original-top',
        showVocabPanel: podcastLiveState.showVocabPanel !== false,
        vocabPanelPosition: podcastLiveState.vocabPanelPosition || 'right',
        vocabFilterLabel: String(podcastLiveState.vocabFilterLabel || ''),
        cuesVer: podcastLiveState.cuesVer,
        contentVer: podcastLiveState.contentVer,
        canvasVer: podcastLiveState.canvasVer,
        bgVer: podcastLiveState.bgVer,
        canvasContentVer: liveCanvasFrame.contentVer || 0,
        translating: Boolean(podcastLiveState.translating),
        translateStatus: String(podcastLiveState.translateStatus || ''),
        theme: sseCanvasMode ? (liveCanvasFrame.theme || podcastLiveState.theme) : podcastLiveState.theme,
        bgPattern: sseCanvasMode ? (liveCanvasFrame.bgPattern || podcastLiveState.bgPattern) : podcastLiveState.bgPattern,
        hasBgImage: sseCanvasMode ? liveCanvasFrame.hasBgImage : Boolean(podcastLiveState.bgImage),
        photoBg: sseCanvasMode ? liveCanvasFrame.photoBg : null,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, seq: podcastActionSeq, action: act }));
    });
  }
  if (url === '/desktop-live-podcast-action.json') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, seq: podcastActionSeq, action: podcastActionCmd, playing: podcastLiveState.playing }));
  }

  // 播客同步字幕 / 小说联动气泡 + 可选派大星朗读
  if (url === '/pet-subtitle.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let payload = {};
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {}
      const mode = String(payload.mode || 'podcast');
      if (mode === 'clear') {
        if (patrickVisible) pushPatrickCmd({ cmd: 'bubble', lines: [], ms: 100 });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true }));
      }
      const primary = String(payload.primary || '').trim().slice(0, 180);
      const secondary = String(payload.secondary || '').trim().slice(0, 180);
      const header = String(payload.header || '').trim().slice(0, 60);
      const highlights = Array.isArray(payload.highlights) ? payload.highlights.slice(0, 4).map(String) : [];
      const ms = Math.max(1800, Math.min(30000, Number(payload.ms) || 7500));
      const lines = [];
      if (header) lines.push({ text: header, size: 9.5, color: 'sub' });
      if (primary) lines.push({ text: primary, size: 12, bold: true });
      if (secondary) lines.push({ text: secondary, size: 10.5, color: 'sub' });
      if (highlights.length) lines.push({ text: '★ 词书命中：' + highlights.join(' · '), size: 9.5, color: 'accent' });
      if (patrickVisible && lines.length) {
        pushPatrickCmd({ cmd: 'bubble', lines, ms });
      }
      if (payload.speak && primary) {
        try { ttsSpeak(String(payload.speakText || primary).slice(0, 220)); } catch {}
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, shown: Boolean(patrickVisible && lines.length) }));
    });
  }
  // 形态切换:card ⇄ patrick(卡片 ⭐ / 派大星菜单 / 网页 / 菜单栏共用)
  if (url === '/pet-mode.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    let mode = '';
    try { mode = new URL(req.url, 'http://localhost').searchParams.get('mode') || ''; } catch {}
    if (!PET_MODES.has(mode)) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: 'mode must be card|patrick' })); }
    // 同步 POST:切换完成(窗口已重建)才返回,调用方(旧窗口)随后自毁不闪烁。
    setPetMode(mode, (err) => {
      res.writeHead(err ? 500 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(err ? { ok: false, error: err.message } : { ok: true, ...petWindowStatus() }));
    });
    return;
  }
  // 派大星窗轮询:新命令(seq 之后) + 当前页词快照
  if (url === '/pet-patrick.json') {
    let after = 0;
    try { after = Math.max(0, parseInt(new URL(req.url, 'http://localhost').searchParams.get('after') || '0', 10) || 0); } catch {}
    const commands = patrickCmds.filter(c => c.seq > after);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    // quizGeom:当前抽查卡的点击命中区(按内容算的),子窗拿它调窗口高 + 做行命中。
    return res.end(JSON.stringify({ ok: true, seq: patrickCmdSeq, commands, quizGeom: (displayedQuiz && displayedQuiz.geom) || null, idle: patrickIdleContext(), shortcuts: normalizedPatrickShortcuts(), podcastLive: podcastSummaryForPatrick(), novelLive: novelSummaryForPatrick(), ownerPid: String(process.pid), petMode: CFG.petMode, closed: fs.existsSync(PET_CLOSED_PATH) }));
  }
  // 抽查:网页把到期词推来 → 派大星弹 4 选 1 抽查卡;作答落回 petMemoryEvents。
  if (url === '/pet-quiz.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    return readBody(req, res, body => {
      let payload;
      try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch { res.writeHead(400); return res.end(JSON.stringify({ ok: false, error: 'invalid json' })); }
      const action = String(payload.action || '');
      if (payload.quizId && action !== 'offer' && (!displayedQuiz || payload.quizId !== displayedQuiz.id)) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: false, error: 'stale-quiz' }));
      }
      if (action === 'offer') {
        if (!featureOn('betaPetQuiz')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, offered: false, reason: 'feature-off' })); }
        syncQuizUser(req);
        const library = String(payload.library || CFG.library);
        let words = Array.isArray(payload.words) ? payload.words.filter(w => w && w.word && w.meaning) : [];
        let userId = null;
        const db = openSrsDb();
        try {
          userId = db && activeUserId(db);
          if (userId) {
            words = refreshQuizCandidates(db, userId, library, words);
          }
        } finally { if (db) db.close(); }
        if (!words.length) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, offered: false, reason: 'no-due-words' })); }
        const quizGateOpen = patrickVisible || process.env.WORDPAPER_TEST_MODE === '1';
        if (CFG.petMode !== 'patrick' || !quizGateOpen) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, offered: false, reason: 'patrick-not-visible' })); }
        if (patrickQuizState && patrickQuizState.category !== 'review' && words.some(isQuizReviewDue) && !sentenceWinChild) {
          clearQuizCard(); pendingQuiz = null;
        }
        // 忙(已有题/正在看结果/正在造句)→ 排队,别打断用户;空了立刻补出。
        const busy = quizBusyReason();
        if (busy) {
          queueQuiz(words.slice(0, 8), library, userId);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, offered: false, queued: true, reason: busy }));
        }
        const offered = offerQuiz(words.slice(0, 8), library, userId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, offered, word: patrickQuizState && patrickQuizState.word.word }));
      }
      if (action === 'expand' || action === 'collapse') {
        const q = displayedQuiz;
        if (!q) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: 'no-quiz' })); }
        q.expand = action === 'expand';
        // Once the user reads a result's full text, leave it until Next/Sentence.
        if (q.pickedIndex >= 0) { q.hold = true; quizResultUntil = Number.MAX_SAFE_INTEGER; }
        renderQuizCard();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, expanded: q.expand }));
      }
      if (action === 'answer') {
        const picked = typeof payload.picked === 'number' ? payload.picked : -1;
        return answerQuiz(picked, res);
      }
      // 「下一个」:不造句,收掉卡片。若队列里有题就出;没有则等下一次抽查节拍。
      if (action === 'skip') {
        clearQuizCard();
        quizResultUntil = 0;
        ttsStopNow();
        try { fs.unlinkSync(CARD_PNG.quiz); } catch {}
        pushPatrickCmd({ cmd: 'quiz-end', lines: [{ text: '好，下一个～', size: 11 }] });
        // 稍等一下再出下一题,让撤卡动画走完
        setTimeout(() => { if (!flushPendingQuiz()) autoQuizTick(); }, 700).unref?.();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, skipped: true, queue: quizQueueState() }));
      }
      if (action === 'dismiss') {
        clearQuizCard();
        pendingQuiz = null;
        quizResultUntil = 0;
        ttsStopNow();   // 题目撤了,这个词就"看不见"了 → 立刻停止朗读
        try { fs.unlinkSync(CARD_PNG.quiz); } catch {}
        pushPatrickCmd({ cmd: 'quiz-end', lines: [{ text: '下次再考你', size: 11 }] });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true }));
      }
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'action must be offer|answer|dismiss' }));
    });
  }
  if (url === '/pet-current.json') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({
      ok: true,
      wordEpoch: state.petWordEpoch,
      library: CFG.library,
      sync: CFG.petWallpaperSync !== false,
      words: petFirstPassWords(),
    }));
  }
  // 快捷键保留为手动换壁纸的独立能力；小词灵界面不再暴露这组重复按钮。
  const handleAdvance = (req, res, dir) => {
    if (req.method === 'HEAD') {
      if (!trustedHeadOrigin(req)) { res.writeHead(403); return res.end(); }
      res.writeHead(isMac ? 200 : 404); return res.end();
    }
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    const now = Date.now();
    if (now - lastAdvanceAt < 350) {   // 服务端安全阀：防幽灵连发
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, bump: state.bump }));
    }
    lastAdvanceAt = now;
    // 小说频道下，桌面全局快捷键直接翻小说页！
    if (podcastLiveState.active && podcastLiveState.channel === 'novel') {
      state.novelPageSeq = Math.max(0, Number(state.novelPageSeq) || 0) + 1;
      state.novelPageDir = dir < 0 ? -1 : 1;
      state.novelPageAction = 'turn';
      const turned = turnNovelDirect(state.novelPageDir);
      state.novelPageId = turned ? turned.novelId : '';
      state.novelPageIndex = turned ? turned.pageIndex : null;
      state.novelTotalPages = turned ? turned.totalPages : null;
      const evPayload = Object.assign(
        { seq: state.novelPageSeq, dir: state.novelPageDir, action: 'turn' },
        turned ? { novelId: turned.novelId, pageIndex: turned.pageIndex, totalPages: turned.totalPages } : {}
      );
      broadcastLiveEvent('novel-page', evPayload);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(Object.assign({ ok: true, novelPageSeq: state.novelPageSeq, dir: state.novelPageDir }, turned || {})));
    }
    bumpDelta(dir);
    if (advancing) pendingDir = dir; else runAdvance(dir);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, bump: state.bump }));
  };
  if (url === '/next.php') return handleAdvance(req, res, 1);
  if (url === '/prev.php') return handleAdvance(req, res, -1);

  // summon / hide the floating pet (called by the website control panel)
  if (url === '/pet.php') {
    if (req.method === 'HEAD') {
      if (!trustedHeadOrigin(req)) { res.writeHead(403); return res.end(); }
      res.writeHead(isMac ? 200 : 404); return res.end();
    }
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    let action = 'status';
    try { action = new URL(req.url, 'http://localhost').searchParams.get('action') || 'status'; } catch {}
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (action === 'open') {
      try { fs.unlinkSync(PET_CLOSED_PATH); } catch {}   // ✕ 关闭只对本次有效，召唤时清掉标记
      if (!petWindowStatus().pet) startPet();
      return res.end(JSON.stringify({ ok: true, ...petWindowStatus() }));
    }
    if (action === 'close') {
      try { fs.writeFileSync(PET_CLOSED_PATH, '1'); } catch {}
      stopPetAll();
      return res.end(JSON.stringify({ ok: true, ...petWindowStatus() }));
    }
    if (PET_MODES.has(action)) return setPetMode(action, err => res.end(JSON.stringify(err ? { ok: false, error: err.message } : { ok: true, ...petWindowStatus() })));
    return res.end(JSON.stringify({ ok: true, ...petWindowStatus() }));
  }

  // live re-render during a resize drag: render PNG at the new size and respond
  // ONLY when sips finished, so the pet's synchronous POST + reload gets the new
  // image. No window respawn — stays sharp while dragging.
  if (url === '/pet-render.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    let w = 0, h = 0;
    try {
      const q = new URL(req.url, 'http://localhost').searchParams;
      w = Math.max(MIN_PET_W, Math.min(MAX_PET, parseInt(q.get('w') || '0', 10) || 0));
      h = Math.max(MIN_PET_H, Math.min(MAX_PET, parseInt(q.get('h') || '0', 10) || 0));
    } catch {}
    const done = () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, w, h }));
    };
    if (w > 0 && h > 0) return renderPetPng(w, h, done);
    return done();
  }

  // final resize: save the size to state + re-render crisp, respond when done.
  // The pet reloads the new PNG itself (poll timer) — no window restart.
  if (url === '/pet-size.php') {
    if (req.method === 'HEAD') {
      if (!trustedHeadOrigin(req)) { res.writeHead(403); return res.end(); }
      res.writeHead(isMac ? 200 : 404); return res.end();
    }
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (!trustedLocalMutation(req)) { res.writeHead(403); return res.end(); }
    if (CFG.petMode !== 'card' || !CFG.petEnabled || fs.existsSync(PET_CLOSED_PATH)) { res.writeHead(409); return res.end(); }
    let w = 0, h = 0;
    try {
      const q = new URL(req.url, 'http://localhost').searchParams;
      w = Math.max(MIN_PET_W, Math.min(MAX_PET, parseInt(q.get('w') || '0', 10) || 0));
      h = Math.max(MIN_PET_H, Math.min(MAX_PET, parseInt(q.get('h') || '0', 10) || 0));
    } catch {}
    const done = () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, w, h }));
    };
    if (w > 0 && h > 0) {
      state.petSize = { w, h };
      saveState();
      return renderPetPng(w, h, done);
    }
    return done();
  }

  /* 桌面词的复习状态:每个当前页词标注「新词(还没背第一遍)」或
   * 「倒计时中(SRS 已有记录,还差多久到期)」。派大星悬停气泡用。 */
  if (url === '/pet-word-status.json') {
    const words = currentWordStatus({ includeReminders: false });
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, words }));
  }
  // status endpoint
  if (url === '/status.json') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ mac: isMac, config: CFG, ...petWindowStatus(), hotkey: hotkeyStatus(), menuBar: Boolean(menuBarChild), quizQueue: quizQueueState() }));
  }

  /* /api/export/* 转发给主服务。
   * 页面既可能由主服务(8770)提供,也可能由伴侣自己(8771)提供;伴侣不实现业务 API,
   * 但用户的会话 cookie 在主服务上 —— 原样透传 Cookie/Content-Disposition 即可。 */
  if (url === '/api/export' || url.startsWith('/api/export/')) {
    return proxyToMainApi(req, res);
  }
  // 菜单栏图标的数据源(JXA 子进程 10s 拉一次;密钥头防其它本机进程干扰显示)
  if (url === '/menu-status.json') {
    if (req.headers['x-wordpaper-local'] !== '1') { res.writeHead(403); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(menuStatusPayload()));
  }
  // 小词灵窗口的归属心跳(孤儿窗口靠它发现「伴侣已换人」并自毁)
  if (url === '/pet-owner.json') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, ownerPid: process.pid, petMode: CFG.petMode, closed: fs.existsSync(PET_CLOSED_PATH) }));
  }
  // 菜单栏点击:召唤/隐藏小词灵、换一组、检查更新、一键更新、退出
  if (url === '/menu.php') {
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    if (req.headers['x-wordpaper-local'] !== '1') { res.writeHead(403); return res.end(); }
    let cmd = '';
    try { cmd = new URL(req.url, 'http://localhost').searchParams.get('cmd') || ''; } catch {}
    if (['workspace-home', 'workspace-memory'].includes(cmd) && !nativeLocalRequest(req)) { res.writeHead(403); return res.end(); }
    return handleMenuCommand(cmd, res);
  }

  // one-click enable: this server IS the companion, so it's already running.
  if (url === '/companion/start') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, already: true }));
  }
  // standalone download zip (same as the main server).
  if (url === '/companion.zip') return serveCompanionZip(req, res);

  serveStatic(req, res, url);
});

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`端口 ${CFG.port} 被占用，先关掉旧的 companion 再试`);
    process.exit(1);
  }
  throw err;
});

server.listen(CFG.port, '127.0.0.1', () => {
  console.log('');
  console.log('  🌱 WordPaper · 桌面伴侣已启动');
  console.log('  ────────────────────────────────');
  console.log(`  网站 + OCR：   http://localhost:${CFG.port}`);
  console.log(`  桌面壁纸自动换：${CFG.autoSetWallpaper ? '开（每 ' + CFG.intervalMinutes + ' 分钟）' : '关'}`);
  console.log(`  配置：         ${CONFIG_PATH}`);
  console.log('');
  if (isMac) {
    // Bring back the registered App; source-only runs retain browser access.
    if (process.env.WORDPAPER_TEST_MODE !== '1' && process.env.WORDPAPER_COMPANION_SILENT !== '1') openWorkspace('/');
    else if (process.env.WORDPAPER_COMPANION_SILENT === '1') console.log('  静默启动（开机自启）：不打开浏览器');
    // push the first wallpaper now, then on the interval
    sweepRasterTemps();
    setInterval(sweepRasterTemps, 10 * 60 * 1000).unref();
    if (CFG.autoSetWallpaper) {
      enqueueWallpaper();
      setInterval(() => enqueueWallpaper(), Math.max(1, CFG.intervalMinutes) * 60000);
    }
    // floating always-on-top pet window. Later ticks refresh the PNG in place
    // so the window does not get killed and reopened every interval.
    if (CFG.petEnabled) {
      try { fs.unlinkSync(PET_CLOSED_PATH); } catch {} // ✕ 关闭只对本次运行有效，重启伴侣恢复
      startPet();
      setInterval(() => {
        if (!petVisible && !patrickVisible) startPet();
        else refreshPetInPlace(petWords.length, petFirstPassWords().length);
      }, Math.max(5, CFG.intervalMinutes) * 60000);
    }
    // 自主抽查:伴侣自己读 SRS 库出题,不需要浏览器(独立 App 的核心能力)
    if (CFG.quizAutoStart !== false) startAutoQuiz();
    setTimeout(reviewMaintenanceTick, 1500).unref();
    setInterval(reviewMaintenanceTick, 15000).unref();
    setTimeout(reminderDueTick, 2500).unref();
    setInterval(reminderDueTick, 15000).unref();
    // global hotkey listener (independent of the pet; survives pet ✕ close)
    startHotkey();
    // menu bar status item:「App 在跑」的可见指示 + 召唤/退出/更新入口。
    // 开机静默自启也显示(这正是用户要的「后台运行也看得见」)。
    if (process.env.WORDPAPER_TEST_MODE !== '1') startMenuBar();
    // follow-server:主服务死亡 → 伴侣跟随退出(独立版恒开)
    followServer();
    setInterval(followServer, 5000).unref();
    syncMenuUpdate();
    setInterval(syncMenuUpdate, 5000).unref();
    setInterval(() => { if (process.env.WORDPAPER_TEST_MODE !== '1') startMenuBar(); }, 10000).unref();
    process.on('SIGINT', stopCompanion);
    process.on('SIGTERM', stopCompanion);
  } else {
    console.log('  （非 macOS：只提供网站，不改桌面壁纸 / 不做 OCR）');
  }
});
