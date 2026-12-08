'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vocabMatcher = require('../lib/media/vocab-matcher');
const novelStoreMod = require('../lib/media/novel-store');
const podcastStoreMod = require('../lib/media/podcast-store');
const translator = require('../lib/media/translator');

function testVocabMatcher() {
  const lib = [
    { word: 'notify', phonetic: '/ˈnəʊtɪfaɪ/', pos: 'v.', meaning: '通知' },
    { word: 'miracle', phonetic: '/ˈmɪrəkl/', pos: 'n.', meaning: '奇迹' },
    { word: 'sharpen', phonetic: '/ˈʃɑːpən/', pos: 'v.', meaning: '使敏锐' },
    { word: 'activate', phonetic: '/ˈæktɪveɪt/', pos: 'v.', meaning: '激活' },
  ];
  const text = 'She notified everyone that two miracles happened while activating and sharpening her mind.';
  const res = vocabMatcher.matchVocabulary(text, lib);
  assert.strictEqual(res.uniqueCount, 4);
  assert.strictEqual(res.totalHits, 4);
  assert.ok(res.matches.some(m => m.word === 'notify' && m.forms.includes('notified')));
  assert.ok(res.matches.some(m => m.word === 'miracle' && m.forms.includes('miracles')));
  assert.ok(res.matches.some(m => m.word === 'activate' && m.forms.includes('activating')));
}

function testNovelStoreAndPagination() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-novel-test-'));
  try {
    const store = novelStoreMod.createNovelStore(dir);
    const txt = [
      'Chapter 1 The Dawn',
      'She notified her colleagues early in the morning about the scientific miracle.',
      'They started activating the sensors and sharpening every instrument before sunrise.',
      '',
      'Chapter 2 The Journey',
      'Across the arctic horizon, a quiet voice echoed through the frozen valley.',
    ].join('\n');
    const doc = store.importNovel({
      source: 'local',
      fileName: 'dawn.txt',
      content: txt,
      vocabLibrary: 'ielts',
      targetLang: 'zh',
    });
    assert.strictEqual(doc.title, 'dawn');
    assert.ok(doc.pages.length >= 2);
    assert.ok(doc.vocabMatch.uniqueCount >= 1);
    assert.strictEqual(store.list().length, 1);
    assert.strictEqual(store.remove(doc.id), true);
    assert.strictEqual(store.list().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testPodcastParsers() {
  const ttml = `<tt xmlns:podcasts="http://podcasts.apple.com/transcript-ttml-internal"><body><div>
    <p begin="1.500" end="4.200"><span podcasts:unit="sentence"><span podcasts:unit="word" begin="1.500" end="1.920">Welcome</span><span podcasts:unit="word" begin="1.920" end="2.100">to</span><span podcasts:unit="word" begin="2.100" end="2.320">the</span><span podcasts:unit="word" begin="2.320" end="2.950">miracle</span><span podcasts:unit="word" begin="2.950" end="3.600">show.</span></span></p>
    <p begin="4.500" end="8.000"><span podcasts:unit="sentence"><span podcasts:unit="word" begin="4.500" end="4.720">We</span><span podcasts:unit="word" begin="4.720" end="4.980">will</span><span podcasts:unit="word" begin="4.980" end="5.500">notify</span><span podcasts:unit="word" begin="5.500" end="6.200">listeners</span><span podcasts:unit="word" begin="6.200" end="6.800">soon.</span></span></p>
  </div></body></tt>`;
  const cues = podcastStoreMod.parseTtml(ttml);
  assert.strictEqual(cues.length, 2);
  assert.strictEqual(cues[0].startSec, 1.5);
  assert.strictEqual(cues[0].text, 'Welcome to the miracle show.');
  assert.ok(Array.isArray(cues[0].words), 'TTML parser must extract word-level karaoke timings');
  assert.strictEqual(cues[0].words.length, 5);
  assert.deepStrictEqual(cues[0].words[0], [1.5, 1.92, 'Welcome']);
  assert.deepStrictEqual(cues[0].words[3], [2.32, 2.95, 'miracle']);

  const shazamAligner = require('../lib/media/shazam-aligner');
  shazamAligner.rememberPinnedUrl('pod_test_pin', 'https://megaphone.fm/ep1.mp3', 'https://cdn.example.com/pinned-ep1.mp3');
  assert.strictEqual(shazamAligner.getPinnedUrlSync('pod_test_pin', 'https://megaphone.fm/ep1.mp3'), 'https://cdn.example.com/pinned-ep1.mp3');

  const srt = `1\n00:00:01,000 --> 00:00:03,500\nHello world.\n\n2\n00:00:04,000 --> 00:00:07,200\nLet's sharpen our listening skills.\n`;
  const srtCues = podcastStoreMod.parseSubtitleContent(srt, 'ep1.srt');
  assert.strictEqual(srtCues.length, 2);
  assert.strictEqual(srtCues[1].startSec, 4);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-pod-test-'));
  try {
    const store = podcastStoreMod.createPodcastStore(dir);
    const pod = store.importPodcast({
      source: 'local',
      title: 'Test Episode',
      subtitleText: ttml,
      subtitleFileName: 'ep.ttml',
      vocabLibrary: 'ielts',
      targetLang: 'zh',
    });
    assert.strictEqual(pod.cues.length, 2);
    assert.ok(pod.vocabMatch.uniqueCount >= 1);
    assert.strictEqual(store.list().length, 1);
    assert.strictEqual(store.remove(pod.id), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testTranslatorArrayParser() {
  assert.deepStrictEqual(translator.extractJsonArray('```json\n["你好","世界"]\n```'), ['你好', '世界']);
  assert.deepStrictEqual(translator.extractJsonArray('Here:\n["a", "b"]'), ['a', 'b']);
}

function testNovelAndPodcastRenderers() {
  const Render = require('../js/render');
  const drawn = [];
  const ctx = {
    save() {}, restore() {}, setTransform() {},
    fillRect() {}, strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    arc() {}, arcTo() {}, quadraticCurveTo() {}, bezierCurveTo() {}, fill() {}, clip() {}, closePath() {},
    measureText(s) { return { width: String(s || '').length * 14 }; },
    fillText(s) { drawn.push(String(s || '')); },
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; },
    setLineDash() {},
  };
  const theme = { bg: '#fff', ink: '#111', sub: '#666', accent: '#007aff', accentSoft: 'rgba(0,122,255,0.16)', line: '#eee' };
  const settings = { layout: 'group', bgPattern: 'none', fontStyle: 'hei', offWords: { x: 0, y: 0 }, offReminders: { x: 0, y: 0 }, custom: {} };

  Render.draw(ctx, {
    page: 'novel',
    width: 1920,
    height: 1080,
    theme,
    settings,
    novel: {
      title: 'The Dawn',
      chapterTitle: 'Chapter 1',
      pageIndex: 0,
      totalPages: 12,
      displayMode: 'bilingual',
      paragraphs: ['She notified everyone about the miracle.'],
      translatedParagraphs: ['她把这个奇迹通知了所有人。'],
      vocabMatches: [{ word: 'miracle', meaning: 'n. 奇迹', forms: ['miracle'] }],
    },
  });
  assert.ok(drawn.some(t => t.includes('The Dawn')), 'novel title must render');
  assert.ok(drawn.some(t => t.includes('本页命中词书') && t.includes('miracle')), 'novel vocab hit bar must render');

  drawn.length = 0;
  Render.draw(ctx, {
    page: 'podcast',
    width: 1920,
    height: 1080,
    theme,
    settings,
    podcast: {
      showTitle: 'OpenLanguage',
      title: 'Episode 1',
      timeLabel: '01:12',
      primary: 'Sharpen your ears every day.',
      secondary: '每天磨练你的听力。',
      vocabMatches: [{ word: 'sharpen', meaning: 'v. 磨练', forms: ['Sharpen'] }],
    },
  });
  assert.ok(drawn.some(t => t.includes('OpenLanguage')), 'podcast header must render');
  assert.ok(drawn.some(t => t.includes('词书命中') && t.includes('sharpen')), 'podcast vocab hit bar must render');
}

testVocabMatcher();
testNovelStoreAndPagination();
testPodcastParsers();
testTranslatorArrayParser();
testNovelAndPodcastRenderers();
assert.ok(['valid', 'unsigned', 'unknown'].includes(podcastStoreMod.checkBundleSignatureState()), 'checkBundleSignatureState must return a valid enum state');
console.log('✓ test_media_channels passed');
