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

async function testApplePodcastsSeamlessTakeover() {
  const http = require('http');
  const { execFileSync, spawn } = require('child_process');
  const { DatabaseSync } = require('node:sqlite');
  const { createMediaRoutes } = require('../lib/media/media-routes');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-apple-handoff-'));
  const appleRoot = path.join(tmpRoot, 'apple-podcasts');
  const dataDir = path.join(tmpRoot, 'wp-data');
  const docsDir = path.join(appleRoot, 'Documents');
  const ttmlDir = path.join(appleRoot, 'Library', 'Cache', 'Assets', 'TTML', 'PodcastContent221', 'v4');
  const prefsDir = path.join(appleRoot, 'Library', 'Preferences');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.mkdirSync(ttmlDir, { recursive: true });
  fs.mkdirSync(prefsDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const prevRootEnv = process.env.WORDPAPER_APPLE_PODCASTS_ROOT;
  process.env.WORDPAPER_APPLE_PODCASTS_ROOT = appleRoot;

  let srv = null;
  try {
    const CORE_EPOCH = 978307200;
    const dbPath = path.join(docsDir, 'MTLibrary.sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE ZMTPODCAST (
        Z_PK INTEGER PRIMARY KEY,
        ZTITLE TEXT,
        ZFEEDURL TEXT,
        ZSTORECOLLECTIONID INTEGER,
        ZSTORECLEANURL TEXT
      );
      CREATE TABLE ZMTMEDIAENCLOSURE (
        Z_PK INTEGER PRIMARY KEY,
        ZDURATION REAL,
        ZTRANSCRIPTIDENTIFIER TEXT,
        ZREMOTEURL TEXT,
        ZLOCALURL TEXT
      );
      CREATE TABLE ZMTEPISODE (
        Z_PK INTEGER PRIMARY KEY,
        ZUUID TEXT,
        ZTITLE TEXT,
        ZPODCAST INTEGER,
        ZCURRENTMEDIAENCLOSURE INTEGER,
        ZSTORETRACKID INTEGER,
        ZPLAYHEAD REAL,
        ZLASTDATEPLAYED REAL,
        ZPUBDATE REAL
      );
    `);

    const staleLastPlayedSec = (Date.now() - 180_000) / 1000 - CORE_EPOCH; // 3 minutes old (> 13s old window!)
    db.prepare('INSERT INTO ZMTPODCAST VALUES (1, ?, ?, ?, ?)').run(
      'TED Business',
      'https://feeds.acast.com/public/shows/ted',
      470622782,
      'https://podcasts.apple.com/us/podcast/ted-business/id470622782'
    );
    // Note PodcastContent211 in DB vs PodcastContent221 on disk (real Apple CDN bucket skew)
    db.prepare('INSERT INTO ZMTMEDIAENCLOSURE VALUES (10, ?, ?, ?, NULL)').run(
      1845.0,
      'PodcastContent211/v4/transcript_1000802964541.ttml',
      'https://cdn.example.com/ted-1000802964541.mp3'
    );
    db.prepare('INSERT INTO ZMTEPISODE VALUES (100, ?, ?, 1, 10, ?, ?, ?, ?)').run(
      'CF8D1756-721D-40B5-A21A-C93CED53ADDC',
      'The problem with being too nice at work',
      1000802964541,
      100.0,
      staleLastPlayedSec,
      staleLastPlayedSec
    );
    // Second episode opened via deep link (never played yet -> ZLASTDATEPLAYED IS NULL)
    db.prepare('INSERT INTO ZMTMEDIAENCLOSURE VALUES (11, ?, ?, ?, NULL)').run(
      2400.0,
      'PodcastContent211/v4/transcript_1000999888777.ttml',
      'https://cdn.example.com/ted-1000999888777.mp3'
    );
    db.prepare('INSERT INTO ZMTEPISODE VALUES (101, ?, ?, 1, 11, ?, 0.0, NULL, ?)').run(
      'AA11BB22-3344-5566-7788-99AABBCCDDEE',
      'Deep Link Unplayed Episode',
      1000999888777,
      staleLastPlayedSec
    );

    const sampleTtml = `<tt xmlns:podcasts="http://podcasts.apple.com/transcript-ttml-internal"><body><div>
      <p begin="98.000" end="105.000"><span podcasts:unit="sentence"><span podcasts:unit="word" begin="98.000" end="98.500">Welcome</span><span podcasts:unit="word" begin="98.500" end="99.200">miracle</span></span></p>
      <p begin="220.000" end="230.000"><span podcasts:unit="sentence"><span podcasts:unit="word" begin="220.000" end="221.000">Exact</span><span podcasts:unit="word" begin="221.000" end="222.200">notify</span></span></p>
    </div></body></tt>`;
    fs.writeFileSync(path.join(ttmlDir, 'transcript_1000802964541.ttml-1000802964541.ttml'), sampleTtml);
    fs.writeFileSync(path.join(ttmlDir, 'transcript_1000999888777.ttml'), sampleTtml);

    let mockRunning = true;
    let mockPlaying = true;
    let stopCalls = 0;
    podcastStoreMod.setAppleRuntimeHandlersForTest({
      probe: () => ({
        appRunning: mockRunning,
        playing: mockRunning && mockPlaying,
        audioOutputRunning: mockRunning && mockPlaying,
        coreAudioSupported: true,
        pids: mockRunning ? [42424] : [],
      }),
      stop: () => {
        stopCalls += 1;
        const wasRunning = mockRunning;
        const wasPlaying = mockRunning && mockPlaying;
        mockRunning = false;
        mockPlaying = false;
        if (wasPlaying) {
          // Simulate Podcasts.app flushing exact ZPLAYHEAD on graceful termination
          const nowCoreSec = Date.now() / 1000 - CORE_EPOCH;
          db.prepare('UPDATE ZMTEPISODE SET ZPLAYHEAD=?, ZLASTDATEPLAYED=? WHERE ZSTORETRACKID=1000802964541').run(223.75, nowCoreSec);
        }
        return { ok: true, wasRunning, wasPlaying, stopped: true, terminated: wasRunning, method: 'terminate' };
      },
    });

    // 1. Even with 3-minute-old ZLASTDATEPLAYED, live CoreAudio runtime probe marks playing=true & advances position!
    const liveNow = podcastStoreMod.readAppleNowPlaying({ forceRuntimeProbe: true });
    assert.strictEqual(liveNow.ok, true);
    assert.strictEqual(liveNow.episode.trackId, '1000802964541');
    assert.strictEqual(liveNow.episode.playing, true, 'continuous playback must not drop to false after 13s');
    assert.ok(liveNow.episode.position >= 275 && liveNow.episode.position <= 290, `expected ~280s position, got ${liveNow.episode.position}`);
    assert.ok(liveNow.episode.ttmlPath.includes('transcript_1000802964541'), 'must match TTML across PodcastContent211/221 buckets');

    // 2. Spin up media routes and verify HTTP apple-now + apple-takeover
    const handleMedia = createMediaRoutes({
      dataDir,
      storage: null,
      upstream: null,
      mirroring: () => false,
      mode: 'local',
      isSameMachineRequest: () => true,
      requestSession: () => null,
      requireCsrf: () => true,
      readBody: (req) => new Promise((resolve) => {
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks)));
      }),
      json: (res, code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(obj));
      },
    });

    srv = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      handleMedia(req, res, u.pathname);
    });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}`;

    // Deep-link targetTrackId check works even when target episode has ZLASTDATEPLAYED IS NULL
    const nowTargetResp = await fetch(`${base}/api/media/podcasts/apple-now?trackId=1000999888777`).then(r => r.json());
    assert.strictEqual(nowTargetResp.episode.playing, true);
    assert.strictEqual(nowTargetResp.targetEpisode.trackId, '1000999888777');
    assert.strictEqual(nowTargetResp.targetEpisode.hasTranscript, true);

    // Takeover stops Podcasts.app and picks up the exact WAL-flushed playhead (223.75s) + word-level cues!
    const takeover1 = await fetch(`${base}/api/media/podcasts/apple-takeover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vocabLibrary: 'ielts', targetLang: 'zh' }),
    }).then(r => r.json());
    assert.strictEqual(takeover1.ok, true);
    assert.strictEqual(stopCalls, 1, 'apple-takeover must call stopApplePodcastsPlayback');
    assert.strictEqual(takeover1.pausedApple, true);
    assert.strictEqual(takeover1.closedAppleApp, true);
    assert.strictEqual(takeover1.startAt, 223.75);
    assert.strictEqual(takeover1.cueCount, 2);

    // Even when Podcasts.app is open & paused (playing=false), takeover still stops/closes Podcasts.app!
    mockRunning = true;
    mockPlaying = false;
    const takeover2 = await fetch(`${base}/api/media/podcasts/apple-takeover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackId: '1000999888777', vocabLibrary: 'ielts', targetLang: 'zh' }),
    }).then(r => r.json());
    assert.strictEqual(takeover2.ok, true);
    assert.strictEqual(stopCalls, 2, 'apple-takeover must close open Podcasts.app even when paused');
    assert.strictEqual(takeover2.cueCount, 2);

    db.close();

    // 3. On macOS, verify the compiled native media-pause helper detects & cleanly terminates a real target PID
    if (process.platform === 'darwin') {
      podcastStoreMod.setAppleRuntimeHandlersForTest({});
      const binPath = path.resolve(__dirname, '..', 'bin', 'media-pause');
      if (fs.existsSync(binPath)) {
        const sleeper = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 10000)'], { stdio: 'ignore' });
        try {
          const stBefore = JSON.parse(execFileSync(binPath, ['--status', '--pid', String(sleeper.pid)], { encoding: 'utf8' }));
          assert.strictEqual(stBefore.ok, true);
          assert.strictEqual(stBefore.appRunning, true);
          const stopOut = JSON.parse(execFileSync(binPath, ['--stop', '--pid', String(sleeper.pid)], { encoding: 'utf8' }));
          assert.strictEqual(stopOut.ok, true);
          assert.strictEqual(stopOut.stopped, true);
          assert.strictEqual(stopOut.terminated, true);
          const stAfter = JSON.parse(execFileSync(binPath, ['--status', '--pid', String(sleeper.pid)], { encoding: 'utf8' }));
          assert.strictEqual(stAfter.appRunning, false);
        } finally {
          try { sleeper.kill('SIGKILL'); } catch {}
        }
      }
    }
  } finally {
    podcastStoreMod.setAppleRuntimeHandlersForTest({});
    if (prevRootEnv === undefined) delete process.env.WORDPAPER_APPLE_PODCASTS_ROOT;
    else process.env.WORDPAPER_APPLE_PODCASTS_ROOT = prevRootEnv;
    if (srv) await new Promise(r => srv.close(r));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

(async () => {
  testVocabMatcher();
  testNovelStoreAndPagination();
  testPodcastParsers();
  testTranslatorArrayParser();
  testNovelAndPodcastRenderers();
  assert.ok(['valid', 'unsigned', 'unknown'].includes(podcastStoreMod.checkBundleSignatureState()), 'checkBundleSignatureState must return a valid enum state');
  await testApplePodcastsSeamlessTakeover();
  console.log('✓ test_media_channels passed');
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
