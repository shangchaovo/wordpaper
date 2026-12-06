'use strict';

const assert = require('assert');
const patrickReminders = require('../lib/patrick-reminders');
const Render = require('../js/render');

function makeFixedTime(hours, minutes) {
  const d = new Date(2026, 11, 6, hours, minutes, 0, 0);
  return d.getTime();
}

function testNormalizeAndSummarize() {
  const now = makeFixedTime(14, 20);
  const items = [
    { id: '1', text: '不熬夜 / 23:00 前睡', time: '23:00', done: false },
    { id: '2', text: '开会', time: '14:15', done: false },
    { id: '3', text: '喝水', time: '14:55', done: false },
    { id: '4', text: '已完成', time: '14:25', done: true },
    { id: '5', text: '背单词 30 分钟', time: '', done: false },
    { id: '6', text: '无效时间', time: '99:99', done: false },
  ];
  const summary = patrickReminders.summarizeReminders(items, now);
  assert.strictEqual(summary.due.length, 1);
  assert.strictEqual(summary.due[0].id, '2');
  assert.strictEqual(summary.due[0].note, '已过 5 分钟');

  assert.strictEqual(summary.upcoming.length, 2);
  assert.strictEqual(summary.upcoming[0].id, '3');
  assert.strictEqual(summary.upcoming[0].countdownText, '35 分钟');
  assert.strictEqual(summary.upcoming[1].id, '1');
  assert.strictEqual(summary.upcoming[1].countdownText, '8 小时 40 分');

  assert.strictEqual(summary.untimed.length, 2);
  assert.strictEqual(summary.untimed[0].id, '5');
  assert.strictEqual(summary.untimed[1].id, '6');
}

function testCollectDueAlertsDeduplication() {
  const now = makeFixedTime(14, 22);
  const items = [
    { id: 'due-now', text: '站起来拉伸', time: '14:20', done: false },
    { id: 'too-old', text: '早间提醒', time: '08:00', done: false },
    { id: 'future', text: '晚间复盘', time: '21:00', done: false },
    { id: 'done', text: '已完成', time: '14:21', done: true },
  ];
  const prevSeen = { '2026-12-05:old:09:00': 1 };
  const first = patrickReminders.collectDueAlerts(items, now, prevSeen, '2026-12-06');
  assert.strictEqual(first.alerts.length, 1);
  assert.strictEqual(first.alerts[0].id, 'due-now');
  assert.strictEqual(first.alerts[0].note, '已过 2 分钟');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(first.nextSeen, '2026-12-05:old:09:00'), false);

  const second = patrickReminders.collectDueAlerts(items, now + 30000, first.nextSeen, '2026-12-06');
  assert.strictEqual(second.alerts.length, 0, 'duplicate alert for same day/id/time must be suppressed');
}

function testStaticWallpaperOmitsCountdown() {
  const drawn = [];
  const ctx = {
    save() {}, restore() {}, setTransform() {},
    fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    arc() {}, arcTo() {}, quadraticCurveTo() {}, bezierCurveTo() {}, fill() {}, clip() {}, closePath() {},
    measureText(s) { return { width: String(s || '').length * 10 }; },
    fillText(s) { drawn.push(String(s || '')); },
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; },
    setLineDash() {},
  };
  const theme = { bg: '#fff', ink: '#111', sub: '#666', accent: '#007aff', card: '#f8f8f8', line: '#eee' };
  const settings = {
    layout: 'group', bgPattern: 'none', showPhonetic: true, showReminders: true,
    anchorWords: 'center', anchorReminders: 'bottom',
    offWords: { x: 0, y: 0 }, offReminders: { x: 0, y: 0 },
    fontStyle: 'hei', custom: {},
  };
  const reminders = [{ id: 'r1', text: '不熬夜 / 23:00 前睡', time: '23:00', done: false }];
  Render.draw(ctx, {
    page: 'words',
    width: 1920,
    height: 1080,
    theme,
    words: [{ word: 'notify', phonetic: '/n/', pos: 'v.', meaning: '通知' }],
    reminders,
    settings,
    dateStr: '2026-12-06',
    minutesUntil: () => 763,
  });
  const remLine = drawn.find(t => t.includes('不熬夜 / 23:00 前睡'));
  assert.strictEqual(remLine, '不熬夜 / 23:00 前睡 · 23:00');
  assert.strictEqual(drawn.some(t => t.includes('分钟后')), false, 'static wallpaper must not render live minute countdown');
}

testNormalizeAndSummarize();
testCollectDueAlertsDeduplication();
testStaticWallpaperOmitsCountdown();
console.log('✓ test_patrick_reminders passed');
