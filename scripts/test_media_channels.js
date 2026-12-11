'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MEDIA_JS_FILES = ['js/media-core.js', 'js/media-novel.js', 'js/media-podcast.js', 'js/media-channels.js'];
function loadMediaChannelsInVm(vmMod, sandbox) {
  for (const rel of MEDIA_JS_FILES) {
    const code = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    vmMod.runInNewContext(code, sandbox, { filename: rel });
  }
}
function readAllMediaChannelsSource() {
  return MEDIA_JS_FILES.map(rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8')).join('\n');
}
function readDesktopLiveWallpaperAssets() {
  const html = fs.readFileSync(path.join(__dirname, '..', 'desktop-live-wallpaper.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'desktop-live-wallpaper.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'js', 'desktop-live-wallpaper.js'), 'utf8');
  return { html, css, js };
}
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
      requestSession: () => ({ user: { id: 1, username: 'tester' }, csrfToken: 'test-csrf' }),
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

function testBasicWordFilterAndVocabMatcher() {
  // 1. Elementary spoken words must be flagged as basic for higher English libraries
  for (const lib of ['ielts', 'toefl', 'gre', 'cet6', 'cet4', 'kaoyan', 'gaozhong']) {
    for (const w of ['guy', 'guys', 'movie', 'movies', 'test', 'tests', 'mean', 'means', 'meant']) {
      assert.strictEqual(vocabMatcher.isBasicEnglishWord(w, lib), true, `expected ${w} to be basic in ${lib}`);
    }
  }
  // 2. chuzhong & non-English libraries must NEVER exclude basic words
  for (const lib of ['chuzhong', 'jlpt_n5', 'jlpt_n4', 'french', 'spanish']) {
    for (const w of ['guy', 'movie', 'test', 'mean', 'apple']) {
      assert.strictEqual(vocabMatcher.isBasicEnglishWord(w, lib), false, `expected ${w} NOT basic in ${lib}`);
    }
  }
  // 3. IELTS/GRE headwords must NOT be falsely over-stemmed as basic (e.g. ponder->pond, cater->cat, digest->dig)
  for (const w of ['ponder', 'cater', 'digest', 'wither', 'muster', 'sheer', 'cower', 'dogged', 'concerted', 'miracle', 'ubiquitous']) {
    assert.strictEqual(vocabMatcher.isBasicEnglishWord(w, 'ielts'), false, `expected IELTS headword ${w} NOT basic`);
    assert.strictEqual(vocabMatcher.isBasicEnglishWord(w, 'gre'), false, `expected GRE headword ${w} NOT basic`);
  }

  // 4. matchVocabulary attaches accurate isBasic boolean respecting libraryId
  const customLib = [
    { word: 'guy', phonetic: '/ɡaɪ/', pos: 'n.', meaning: '家伙' },
    { word: 'movie', phonetic: '/ˈmuːvi/', pos: 'n.', meaning: '电影' },
    { word: 'test', phonetic: '/test/', pos: 'n.', meaning: '测试' },
    { word: 'mean', phonetic: '/miːn/', pos: 'v.', meaning: '意味着' },
    { word: 'ponder', phonetic: '/ˈpɒndə/', pos: 'v.', meaning: '沉思' },
    { word: 'miracle', phonetic: '/ˈmɪrəkl/', pos: 'n.', meaning: '奇迹' },
  ];
  const sample = 'That guy watched a movie before the test which means we should ponder the miracle.';

  const ieltsRes = vocabMatcher.matchVocabulary(sample, customLib, { libraryId: 'ielts' });
  assert.strictEqual(ieltsRes.uniqueCount, 6);
  const byWordIelts = Object.fromEntries(ieltsRes.matches.map(m => [m.word, m]));
  assert.strictEqual(byWordIelts.guy.isBasic, true);
  assert.strictEqual(byWordIelts.movie.isBasic, true);
  assert.strictEqual(byWordIelts.test.isBasic, true);
  assert.strictEqual(byWordIelts.mean.isBasic, true);
  assert.strictEqual(byWordIelts.ponder.isBasic, false);
  assert.strictEqual(byWordIelts.miracle.isBasic, false);

  const chuzhongRes = vocabMatcher.matchVocabulary(sample, customLib, { libraryId: 'chuzhong' });
  assert.strictEqual(chuzhongRes.uniqueCount, 6);
  for (const m of chuzhongRes.matches) {
    assert.strictEqual(m.isBasic, false, `chuzhong match ${m.word} must have isBasic=false`);
  }
}

async function testShazamAdSkipAlgorithms() {
  const http = require('http');
  const shazamAligner = require('../lib/media/shazam-aligner');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-shazam-ad-test-'));
  const fakeAudio = path.join(tmpDir, 'episode.mp3');
  const fakeSig = path.join(tmpDir, 'episode.shazamsignature');
  fs.writeFileSync(fakeAudio, Buffer.alloc(64 * 1024, 0));
  fs.writeFileSync(fakeSig, Buffer.from('fake-sig'));

  let srv = null;
  try {
    function makeTimelineWorker(segments, { requireCleanRatio = 0 } = {}) {
      let probes = 0;
      const fn = ({ absSeekSec, dur }) => {
        probes += 1;
        const t = Number(absSeekSec);
        const clipDur = Math.max(1, Number(dur) || 6.0);
        for (const seg of segments) {
          if (requireCleanRatio > 0) {
            const ovStart = Math.max(t, seg.start);
            const ovEnd = Math.min(t + clipDur, seg.end);
            const overlap = Math.max(0, ovEnd - ovStart);
            if (overlap >= clipDur * requireCleanRatio) {
              return { ok: true, matched: true, ttmlSec: Number((t + seg.offset).toFixed(3)), ms: 4 };
            }
          } else if (t >= seg.start && t < seg.end) {
            return { ok: true, matched: true, ttmlSec: Number((t + seg.offset).toFixed(3)), ms: 4 };
          }
        }
        return { ok: true, matched: false, adBreak: true, ms: 4 };
      };
      fn.getCount = () => probes;
      fn.reset = () => { probes = 0; };
      return fn;
    }

    // --- 1. Missing / null / empty currentOffset guard ---
    shazamAligner._clearAdCache();
    shazamAligner._setTestQueryWorker(makeTimelineWorker([{ start: 0, end: 1800, offset: 0 }]));
    for (const badOff of [undefined, null, '', NaN]) {
      const bad = await shazamAligner.scanUpcomingAd({
        podcastId: 'pod_guard',
        sigPath: fakeSig,
        audioPath: fakeAudio,
        audioTime: 100,
        durationSec: 1800,
        currentOffset: badOff,
      });
      assert.strictEqual(bad.ok, false);
      assert.strictEqual(bad.adAhead, false);
      assert.strictEqual(bad.reason, 'missing_current_offset');
    }

    // --- 2. scanUpcomingAd: normal lookahead fast-path (strictly 1 probe!) ---
    shazamAligner._clearAdCache();
    const cleanWorker = makeTimelineWorker([{ start: 10, end: 1800, offset: -10 }]);
    shazamAligner._setTestQueryWorker(cleanWorker);
    const fastRes = await shazamAligner.scanUpcomingAd({
      podcastId: 'pod_fast',
      sigPath: fakeSig,
      audioPath: fakeAudio,
      audioTime: 120,
      durationSec: 1800,
      currentOffset: -10,
      lookaheadSec: 35,
    });
    assert.strictEqual(fastRes.ok, true);
    assert.strictEqual(fastRes.adAhead, false);
    assert.strictEqual(fastRes.offset, -10);
    assert.strictEqual(cleanWorker.getCount(), 1, 'normal lookahead fast-path must use exactly 1 probe');

    // --- 3. scanUpcomingAd: VBR drift (< 4.5s) at tAhead must NOT falsely trigger a later ad ---
    shazamAligner._clearAdCache();
    const vbrDriftWorker = makeTimelineWorker([
      { start: 0, end: 150, offset: -12.0 }, // 2.0s drift from curOff=-10.0 (< 4.5s)
      { start: 180, end: 1800, offset: -42.0 }, // real 30s ad is at [150, 180], AFTER tAhead=135!
    ]);
    shazamAligner._setTestQueryWorker(vbrDriftWorker);
    const driftRes = await shazamAligner.scanUpcomingAd({
      podcastId: 'pod_drift',
      sigPath: fakeSig,
      audioPath: fakeAudio,
      audioTime: 100,
      durationSec: 1800,
      currentOffset: -10.0,
      lookaheadSec: 35,
    });
    assert.strictEqual(driftRes.ok, true);
    assert.strictEqual(driftRes.adAhead, false, '2.0s VBR drift at tAhead must not falsely jump to a later ad');
    assert.strictEqual(vbrDriftWorker.getCount(), 1);

    // --- 4. scanUpcomingAd: mid-roll ad detection & exact adStart/adEnd/offsetAfter + cache hit ---
    shazamAligner._clearAdCache();
    // 10s pre-roll, clean [10, 300) offset=-10, 60s mid-roll ad [300, 360), clean [360, 1800) offset=-70
    const midRollWorker = makeTimelineWorker([
      { start: 10, end: 300, offset: -10 },
      { start: 360, end: 1800, offset: -70 },
    ]);
    shazamAligner._setTestQueryWorker(midRollWorker);
    const midRes = await shazamAligner.scanUpcomingAd({
      podcastId: 'pod_mid',
      sigPath: fakeSig,
      audioPath: fakeAudio,
      audioTime: 280,
      durationSec: 1800,
      currentOffset: -10,
      lookaheadSec: 35,
    });
    assert.strictEqual(midRes.ok, true);
    assert.strictEqual(midRes.adAhead, true);
    assert.ok(Math.abs(midRes.adStart - 300) <= 0.5, `expected adStart ~300, got ${midRes.adStart}`);
    assert.ok(Math.abs(midRes.adEnd - 360) <= 0.5, `expected adEnd ~360, got ${midRes.adEnd}`);
    assert.ok(Math.abs(midRes.adDuration - 60) <= 0.5, `expected adDuration ~60, got ${midRes.adDuration}`);
    assert.strictEqual(midRes.offsetBefore, -10);
    assert.strictEqual(midRes.offsetAfter, -70);
    assert.ok(Math.abs(midRes.resumeTtml - 290) <= 0.5, `expected resumeTtml ~290, got ${midRes.resumeTtml}`);

    // Second scan inside same lookahead window hits adIntervalCache with 0 worker probes!
    midRollWorker.reset();
    const cachedScan = await shazamAligner.scanUpcomingAd({
      podcastId: 'pod_mid',
      sigPath: fakeSig,
      audioPath: fakeAudio,
      audioTime: 285,
      durationSec: 1800,
      currentOffset: -10,
      lookaheadSec: 35,
    });
    assert.strictEqual(cachedScan.adAhead, true);
    assert.strictEqual(cachedScan.cached, true);
    assert.strictEqual(midRollWorker.getCount(), 0, 'cached ad interval must require 0 worker probes');

    // --- 5. scanUpcomingAd: short mid-roll ad finishing BEFORE tAhead ---
    shazamAligner._clearAdCache();
    const shortAdWorker = makeTimelineWorker([
      { start: 10, end: 290, offset: -10 },
      { start: 305, end: 1800, offset: -25 }, // 15s ad [290, 305)
    ]);
    shazamAligner._setTestQueryWorker(shortAdWorker);
    const shortRes = await shazamAligner.scanUpcomingAd({
      podcastId: 'pod_short',
      sigPath: fakeSig,
      audioPath: fakeAudio,
      audioTime: 280,
      durationSec: 1800,
      currentOffset: -10,
      lookaheadSec: 35,
    });
    assert.strictEqual(shortRes.adAhead, true);
    assert.ok(Math.abs(shortRes.adStart - 290) <= 0.5, `expected short adStart ~290, got ${shortRes.adStart}`);
    assert.ok(Math.abs(shortRes.adEnd - 305) <= 0.5, `expected short adEnd ~305, got ${shortRes.adEnd}`);
    assert.strictEqual(shortRes.offsetAfter, -25);

    // --- 6. scanUpcomingAd: false-positive silence/music guardrail (offsetBefore === offsetAfter -> adAhead: false) ---
    shazamAligner._clearAdCache();
    const musicGapWorker = makeTimelineWorker([
      { start: 10, end: 310, offset: -10 },
      // [310, 325) is 15s of unmatchable music/laughter INSIDE original episode (offset stays -10!)
      { start: 325, end: 1800, offset: -10 },
    ]);
    shazamAligner._setTestQueryWorker(musicGapWorker);
    const musicRes = await shazamAligner.scanUpcomingAd({
      podcastId: 'pod_music',
      sigPath: fakeSig,
      audioPath: fakeAudio,
      audioTime: 280,
      durationSec: 1800,
      currentOffset: -10,
      lookaheadSec: 35,
    });
    assert.strictEqual(musicRes.ok, true);
    assert.strictEqual(musicRes.adAhead, false);
    assert.strictEqual(musicRes.reason, 'not_ad_break');
    assert.strictEqual(musicRes.offsetAfter, -10);

    // --- 7. scanUpcomingAd: music sting at tAhead followed by a later real ad must NOT emit bogus interval ---
    shazamAligner._clearAdCache();
    const stingBeforeAdWorker = makeTimelineWorker([
      { start: 10, end: 312, offset: -10 },
      // [312, 320) music sting
      { start: 320, end: 350, offset: -10 },
      // [350, 410) real 60s ad
      { start: 410, end: 1800, offset: -70 },
    ]);
    shazamAligner._setTestQueryWorker(stingBeforeAdWorker);
    const stingRes = await shazamAligner.scanUpcomingAd({
      podcastId: 'pod_sting',
      sigPath: fakeSig,
      audioPath: fakeAudio,
      audioTime: 280,
      durationSec: 1800,
      currentOffset: -10,
      lookaheadSec: 35,
    });
    assert.strictEqual(stingRes.ok, true);
    assert.strictEqual(stingRes.adAhead, false, 'music sting before a later real ad must fail adEnd confirmation');
    assert.strictEqual(stingRes.reason, 'unconfirmed_ad_end');

    // --- 8. scanUpcomingAd: ShazamKit 3.8s clip-overlap refinement ---
    shazamAligner._clearAdCache();
    const overlapWorker = makeTimelineWorker([
      { start: 10, end: 300, offset: -10 },
      { start: 360, end: 1800, offset: -70 },
    ], { requireCleanRatio: 0.72 });
    shazamAligner._setTestQueryWorker(overlapWorker);
    const overlapRes = await shazamAligner.scanUpcomingAd({
      podcastId: 'pod_overlap',
      sigPath: fakeSig,
      audioPath: fakeAudio,
      audioTime: 280,
      durationSec: 1800,
      currentOffset: -10,
      lookaheadSec: 35,
    });
    assert.strictEqual(overlapRes.adAhead, true);
    assert.ok(overlapRes.adEnd >= 358.5 && overlapRes.adEnd <= 362.5, `expected overlap-refined adEnd near 360, got ${overlapRes.adEnd}`);
    assert.strictEqual(overlapRes.offsetAfter, -70);

    // --- 9. findAdSkipTarget: pre-roll ad -> adEnd = -offsetAfter ---
    shazamAligner._clearAdCache();
    const preRollWorker = makeTimelineWorker([
      // [0, 45) pre-roll ad, clean show starts at 45s (ttml=0 -> offset=-45)
      { start: 45, end: 1800, offset: -45 },
    ]);
    shazamAligner._setTestQueryWorker(preRollWorker);
    const preRes = await shazamAligner.findAdSkipTarget({
      podcastId: 'pod_preroll',
      sigPath: fakeSig,
      audioPath: fakeAudio,
      audioTime: 0,
      durationSec: 1800,
      prevOffset: null,
    });
    assert.strictEqual(preRes.ok, true);
    assert.strictEqual(preRes.skipped, true);
    assert.strictEqual(preRes.preRoll, true);
    assert.strictEqual(preRes.adStart, 0);
    assert.strictEqual(preRes.adEnd, 45);
    assert.strictEqual(preRes.skippedSec, 45);
    assert.strictEqual(preRes.offsetAfter, -45);
    assert.strictEqual(preRes.ttmlTime, 0);

    // --- 10. findAdSkipTarget: cold mid-roll ad binary search ---
    shazamAligner._clearAdCache();
    const coldMidWorker = makeTimelineWorker([
      { start: 10, end: 400, offset: -10 },
      // [400, 495) 95s mid-roll ad
      { start: 495, end: 1800, offset: -105 },
    ]);
    shazamAligner._setTestQueryWorker(coldMidWorker);
    const coldRes = await shazamAligner.findAdSkipTarget({
      podcastId: 'pod_cold',
      sigPath: fakeSig,
      audioPath: fakeAudio,
      audioTime: 420,
      durationSec: 1800,
      prevOffset: null,
    });
    assert.strictEqual(coldRes.ok, true);
    assert.strictEqual(coldRes.skipped, true);
    assert.strictEqual(coldRes.preRoll, false);
    assert.ok(Math.abs(coldRes.adEnd - 495) <= 0.5, `expected cold mid-roll adEnd ~495, got ${coldRes.adEnd}`);
    assert.strictEqual(coldRes.offsetAfter, -105);
    assert.ok(Math.abs(coldRes.ttmlTime - 390) <= 0.5, `expected resume ttmlTime ~390, got ${coldRes.ttmlTime}`);

    // --- 11. findAdSkipTarget: non-ad guardrail when prevOffset matches postMatch.offset ---
    shazamAligner._clearAdCache();
    const nonAdSkipWorker = makeTimelineWorker([
      { start: 10, end: 500, offset: -10 },
      // [500, 515) silence/music in original episode, offset unchanged (-10)
      { start: 515, end: 1800, offset: -10 },
    ]);
    shazamAligner._setTestQueryWorker(nonAdSkipWorker);
    const nonAdRes = await shazamAligner.findAdSkipTarget({
      podcastId: 'pod_nonad',
      sigPath: fakeSig,
      audioPath: fakeAudio,
      audioTime: 505,
      durationSec: 1800,
      prevOffset: -10,
    });
    assert.strictEqual(nonAdRes.ok, true);
    assert.strictEqual(nonAdRes.skipped, false);
    assert.strictEqual(nonAdRes.reason, 'not_ad_break');
    assert.strictEqual(nonAdRes.offsetAfter, -10);

    // --- 12. pinnedUrl cache invalidation when CDN DAI variant changes ---
    shazamAligner._clearAdCache();
    // Build a valid 128kbps CBR MPEG1 Layer III buffer (16000 B/s * 600s = 9.6MB virtual Range server)
    const mp3TotalBytes = 16000 * 600;
    const mp3FrameHeader = Buffer.from([0xff, 0xfb, 0x90, 0x00]); // MPEG1, Layer III, 128kbps
    srv = http.createServer((req, res) => {
      const m = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || ''));
      const start = m ? parseInt(m[1], 10) : 0;
      const end = m && m[2] ? Math.min(mp3TotalBytes - 1, parseInt(m[2], 10)) : Math.min(mp3TotalBytes - 1, start + 4095);
      const len = Math.max(1, end - start + 1);
      const body = Buffer.alloc(len, 0);
      if (start === 0 && len >= 4) mp3FrameHeader.copy(body, 0);
      else if (start <= 4 && len >= 4) mp3FrameHeader.copy(body, 0);
      res.writeHead(206, {
        'Content-Type': 'audio/mpeg',
        'Content-Range': `bytes ${start}-${end}/${mp3TotalBytes}`,
        'Content-Length': String(len),
      });
      res.end(body);
    });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    const origUrl = `http://127.0.0.1:${port}/megaphone-orig.mp3`;
    const variantA = `http://127.0.0.1:${port}/variant-a.mp3`;
    const variantB = `http://127.0.0.1:${port}/variant-b.mp3`;

    // Variant A has ad [200, 260) (60s -> offsetAfter=-60)
    const varAWorker = makeTimelineWorker([
      { start: 0, end: 200, offset: 0 },
      { start: 260, end: 600, offset: -60 },
    ]);
    shazamAligner._setTestAllowPrivate(true);
    shazamAligner._setTestQueryWorker(varAWorker);
    shazamAligner.rememberPinnedUrl('pod_pin_inv', origUrl, variantA, mp3TotalBytes);
    const resA = await shazamAligner.scanUpcomingAd({
      podcastId: 'pod_pin_inv',
      sigPath: fakeSig,
      audioUrl: origUrl,
      audioTime: 180,
      durationSec: 600,
      currentOffset: 0,
      lookaheadSec: 35,
    });
    assert.strictEqual(resA.adAhead, true);
    assert.ok(Math.abs(resA.adEnd - 260) <= 0.6, `variantA expected adEnd ~260, got ${resA.adEnd}`);

    // Now switch pinnedUrl to Variant B which has a DIFFERENT 30s ad [200, 230) (offsetAfter=-30)!
    const varBWorker = makeTimelineWorker([
      { start: 0, end: 200, offset: 0 },
      { start: 230, end: 600, offset: -30 },
    ]);
    shazamAligner._setTestQueryWorker(varBWorker);
    shazamAligner.rememberPinnedUrl('pod_pin_inv', origUrl, variantB, mp3TotalBytes);
    const resB = await shazamAligner.scanUpcomingAd({
      podcastId: 'pod_pin_inv',
      sigPath: fakeSig,
      audioUrl: origUrl,
      audioTime: 180,
      durationSec: 600,
      currentOffset: 0,
      lookaheadSec: 35,
    });
    assert.strictEqual(resB.adAhead, true);
    assert.notStrictEqual(resB.cached, true, 'changing pinnedUrl must invalidate previous DAI ad cache');
    assert.ok(Math.abs(resB.adEnd - 230) <= 0.6, `variantB expected adEnd ~230, got ${resB.adEnd}`);
    assert.strictEqual(resB.offsetAfter, -30);
  } finally {
    shazamAligner._setTestAllowPrivate(false);
    shazamAligner._setTestQueryWorker(null);
    shazamAligner._clearAdCache();
    if (srv) await new Promise(r => srv.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testPodcastAdHttpRoutesAndBackfill() {
  const http = require('http');
  const shazamAligner = require('../lib/media/shazam-aligner');
  const { createMediaRoutes } = require('../lib/media/media-routes');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-ad-routes-test-'));
  const dataDir = path.join(tmpRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const fakeAudio = path.join(tmpRoot, 'ep.mp3');
  const fakeSig = path.join(tmpRoot, 'ep.shazamsignature');
  fs.writeFileSync(fakeAudio, Buffer.alloc(64 * 1024, 0));
  fs.writeFileSync(fakeSig, Buffer.from('fake-sig'));

  let srv = null;
  let cloudSrv = null;
  try {
    const store = podcastStoreMod.createPodcastStore(dataDir);
    const doc = store.importPodcast({
      source: 'local',
      title: 'DAI Route Test Episode',
      audioPath: fakeAudio,
      durationSec: 1800,
      subtitleText: '1\n00:00:01,000 --> 00:00:05,000\nThat guy watched a movie and pondered a miracle during the test.\n',
      subtitleFileName: 'ep.srt',
      vocabLibrary: 'ielts',
      targetLang: 'zh',
    });
    doc.shazamSigPath = fakeSig;
    store.save(doc);

    // Timeline: [0, 45) pre-roll, [45, 345) clean (offset=-45), [345, 405) mid-roll ad (60s),
    // [405, 600) clean (offset=-105), [600, 615) non-ad music pause, [615, 1800) clean (offset=-105)
    shazamAligner._clearAdCache();
    shazamAligner._setTestQueryWorker(({ absSeekSec }) => {
      const t = Number(absSeekSec);
      if (t >= 45 && t < 345) return { ok: true, matched: true, ttmlSec: t - 45, ms: 3 };
      if (t >= 405 && t < 600) return { ok: true, matched: true, ttmlSec: t - 105, ms: 3 };
      if (t >= 615 && t < 1800) return { ok: true, matched: true, ttmlSec: t - 105, ms: 3 };
      return { ok: true, matched: false, adBreak: true, ms: 3 };
    });

    const makeServer = (mode) => {
      const handleMedia = createMediaRoutes({
        dataDir,
        storage: null,
        upstream: null,
        mirroring: () => false,
        mode,
        isSameMachineRequest: () => true,
        requestSession: () => ({ user: { id: 1, username: 'tester' }, csrfToken: 'test-csrf' }),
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
      return http.createServer((req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1');
        handleMedia(req, res, u.pathname);
      });
    };

    srv = makeServer('local');
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}`;

    // 1. POST /scan-ad: normal fast-path
    const rFast = await fetch(`${base}/api/media/podcasts/${doc.id}/scan-ad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioTime: 100, durationSec: 1800, currentOffset: -45, lookaheadSec: 35 }),
    }).then(r => r.json());
    assert.strictEqual(rFast.ok, true);
    assert.strictEqual(rFast.adAhead, false);

    // 2. POST /scan-ad: null currentOffset must return missing_current_offset (not coerce to 0!)
    const rNullOff = await fetch(`${base}/api/media/podcasts/${doc.id}/scan-ad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioTime: 100, durationSec: 1800, currentOffset: null, lookaheadSec: 35 }),
    }).then(r => r.json());
    assert.strictEqual(rNullOff.ok, false);
    assert.strictEqual(rNullOff.reason, 'missing_current_offset');

    // 3. POST /scan-ad: detects upcoming mid-roll [345, 405)
    const rMid = await fetch(`${base}/api/media/podcasts/${doc.id}/scan-ad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioTime: 325, durationSec: 1800, currentOffset: -45, lookaheadSec: 35 }),
    }).then(r => r.json());
    assert.strictEqual(rMid.ok, true);
    assert.strictEqual(rMid.adAhead, true);
    assert.ok(Math.abs(rMid.adStart - 345) <= 0.5, `HTTP scan-ad expected adStart ~345, got ${rMid.adStart}`);
    assert.ok(Math.abs(rMid.adEnd - 405) <= 0.5, `HTTP scan-ad expected adEnd ~405, got ${rMid.adEnd}`);
    assert.strictEqual(rMid.offsetAfter, -105);

    // 4. POST /skip-ad: pre-roll at 0:00 -> adEnd=45
    const rPre = await fetch(`${base}/api/media/podcasts/${doc.id}/skip-ad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioTime: 0, durationSec: 1800, prevOffset: null }),
    }).then(r => r.json());
    assert.strictEqual(rPre.ok, true);
    assert.strictEqual(rPre.skipped, true);
    assert.strictEqual(rPre.preRoll, true);
    assert.strictEqual(rPre.adEnd, 45);
    assert.strictEqual(rPre.offsetAfter, -45);

    // 5. POST /skip-ad: non-ad music pause guardrail at [600, 615)
    const rMusic = await fetch(`${base}/api/media/podcasts/${doc.id}/skip-ad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioTime: 605, durationSec: 1800, prevOffset: -105 }),
    }).then(r => r.json());
    assert.strictEqual(rMusic.ok, true);
    assert.strictEqual(rMusic.skipped, false);
    assert.strictEqual(rMusic.reason, 'not_ad_break');

    // 6. POST /scan-ad & /skip-ad: 404 on unknown podcast id
    const r404a = await fetch(`${base}/api/media/podcasts/nonexistent_pod/scan-ad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioTime: 10, currentOffset: 0 }),
    });
    assert.strictEqual(r404a.status, 404);
    const r404b = await fetch(`${base}/api/media/podcasts/nonexistent_pod/skip-ad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioTime: 10 }),
    });
    assert.strictEqual(r404b.status, 404);

    // 7. Non-local mode returns not_local cleanly
    cloudSrv = makeServer('cloud');
    await new Promise(r => cloudSrv.listen(0, '127.0.0.1', r));
    const cloudBase = `http://127.0.0.1:${cloudSrv.address().port}`;
    const rCloudScan = await fetch(`${cloudBase}/api/media/podcasts/${doc.id}/scan-ad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioTime: 100, currentOffset: 0 }),
    }).then(r => r.json());
    assert.strictEqual(rCloudScan.reason, 'not_local');
    const rCloudSkip = await fetch(`${cloudBase}/api/media/podcasts/${doc.id}/skip-ad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioTime: 0 }),
    }).then(r => r.json());
    assert.strictEqual(rCloudSkip.reason, 'not_local');

    // 8. Legacy pre-v2.7.5 podcast JSON missing isBasic is backfilled lazily on GET /api/media/podcasts/:id
    const legacyDoc = store.get(doc.id);
    for (const m of legacyDoc.vocabMatch.matches) delete m.isBasic;
    store.save(legacyDoc);
    const rGet = await fetch(`${base}/api/media/podcasts/${doc.id}`).then(r => r.json());
    assert.strictEqual(rGet.ok, true);
    assert.ok(rGet.vocabMatch.matches.length >= 2);
    for (const m of rGet.vocabMatch.matches) {
      assert.strictEqual(typeof m.isBasic, 'boolean', `legacy podcast match ${m.word} must backfill isBasic`);
    }
    const byW = Object.fromEntries(rGet.vocabMatch.matches.map(m => [m.word.toLowerCase(), m]));
    if (byW.guy) assert.strictEqual(byW.guy.isBasic, true);
    if (byW.movie) assert.strictEqual(byW.movie.isBasic, true);
    if (byW.test) assert.strictEqual(byW.test.isBasic, true);
    if (byW.miracle) assert.strictEqual(byW.miracle.isBasic, false);
    if (byW.ponder) assert.strictEqual(byW.ponder.isBasic, false);
  } finally {
    shazamAligner._setTestQueryWorker(null);
    shazamAligner._clearAdCache();
    if (srv) await new Promise(r => srv.close(r));
    if (cloudSrv) await new Promise(r => cloudSrv.close(r));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function testMediaChannelsVocabFilter() {
  const vm = require('vm');

  const mockDoc = {
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    createElement: () => ({ className: '', style: {}, dataset: {}, innerHTML: '', textContent: '', append() {}, appendChild() {}, addEventListener() {} }),
  };
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Set,
    Map,
    String,
    Number,
    Boolean,
    RegExp,
    Promise,
    document: mockDoc,
    window: null,
  };
  sandbox.window = sandbox;
  sandbox.window.Store = {
    getSettings: () => ({ library: 'ielts', podcastPrefs: {} }),
    getKnownWords: (lib) => (lib === 'ielts' ? new Set(['mastered_known\u0000/m/']) : new Set()),
  };
  sandbox.window.Review = {
    INTERVALS_MIN: [5, 30, 720, 1440, 2880, 5760, 10080, 21600],
    getLib: (lib) => (lib === 'ielts' ? {
      words: {
        'learning_hi|/l/': { word: { word: 'learning_hi' }, stage: 2 },
        'learning_lo|/l/': { word: { word: 'learning_lo' }, stage: 0 },
        'mastered_srs|/m/': { word: { word: 'mastered_srs' }, stage: 8 },
      },
    } : { words: {} }),
  };
  loadMediaChannelsInVm(vm, sandbox);
  assert.ok(sandbox.window.MediaChannels && typeof sandbox.window.MediaChannels.filterVocabMatches === 'function', 'MediaChannels.filterVocabMatches must be exported');

  const vocabMatch = {
    totalHits: 30,
    uniqueCount: 7,
    matches: [
      { word: 'guy', count: 10, isBasic: true, meaning: '家伙' },
      { word: 'mastered_known', count: 6, isBasic: false, meaning: '已掌握' },
      { word: 'mastered_srs', count: 5, isBasic: false, meaning: '记忆完成' },
      { word: 'unlearned_a', count: 4, isBasic: false, meaning: '未背词A' },
      { word: 'learning_lo', count: 1, isBasic: false, meaning: '正在背低频' },
      { word: 'learning_hi', count: 3, isBasic: false, meaning: '正在背高频' },
      { word: 'unlearned_b', count: 2, isBasic: false, meaning: '未背词B' },
    ],
  };

  // 1. Default filter: learning + unlearned, excludeBasicWords=true
  const res1 = sandbox.window.MediaChannels.filterVocabMatches(vocabMatch, 'ielts', {
    vocabFilterStates: ['learning', 'unlearned'],
    excludeBasicWords: true,
    ignoredVocabWords: [],
    pinnedVocabWords: [],
  });
  assert.deepStrictEqual(
    Array.from(res1.matches, m => m.word),
    ['learning_hi', 'learning_lo', 'unlearned_a', 'unlearned_b'],
    'must classify 3 states, exclude mastered & basic words, and sort learning -> unlearned -> count desc'
  );
  assert.strictEqual(res1.rawUniqueCount, 7);
  assert.strictEqual(res1.uniqueCount, 4);

  // 2. Include mastered + include basic words
  const res2 = sandbox.window.MediaChannels.filterVocabMatches(vocabMatch, 'ielts', {
    vocabFilterStates: ['learning', 'unlearned', 'mastered'],
    excludeBasicWords: false,
    ignoredVocabWords: ['unlearned_a'],
    pinnedVocabWords: [],
  });
  assert.deepStrictEqual(
    Array.from(res2.matches, m => m.word),
    ['learning_hi', 'learning_lo', 'guy', 'unlearned_b', 'mastered_known', 'mastered_srs'],
    'ignored word must be excluded while basic and mastered words follow state/count sort'
  );

  // 3. Pinned words force-include even if basic/mastered/ignored and ALWAYS sort first
  const res3 = sandbox.window.MediaChannels.filterVocabMatches(vocabMatch, 'ielts', {
    vocabFilterStates: ['learning'],
    excludeBasicWords: true,
    ignoredVocabWords: ['learning_lo', 'mastered_known'],
    pinnedVocabWords: ['mastered_known', 'guy'],
  });
  assert.deepStrictEqual(
    Array.from(res3.matches, m => m.word),
    ['guy', 'mastered_known', 'learning_hi'],
    'pinned words must override basic/mastered/ignored filters and sort first'
  );
}

function testPodcastPreviewRendererLayouts() {
  const Render = require('../js/render');
  function createSpyCtx() {
    const texts = [];
    let nanSeen = false;
    const checkNums = (...nums) => {
      for (const n of nums) {
        if (typeof n === 'number' && !Number.isFinite(n)) nanSeen = true;
      }
    };
    const ctx = {
      save() {}, restore() {}, setTransform(...a) { checkNums(...a); },
      fillRect(x, y, w, h) { checkNums(x, y, w, h); },
      strokeRect(x, y, w, h) { checkNums(x, y, w, h); },
      beginPath() {}, closePath() {}, fill() {}, stroke() {}, clip() {},
      moveTo(x, y) { checkNums(x, y); }, lineTo(x, y) { checkNums(x, y); },
      arc(x, y, r, s, e) { checkNums(x, y, r, s, e); },
      arcTo(x1, y1, x2, y2, r) { checkNums(x1, y1, x2, y2, r); },
      quadraticCurveTo(a, b, c, d) { checkNums(a, b, c, d); },
      bezierCurveTo(a, b, c, d, e, f) { checkNums(a, b, c, d, e, f); },
      measureText(s) { return { width: String(s || '').length * 10 }; },
      fillText(s, x, y) { checkNums(x, y); texts.push({ text: String(s || ''), x, y }); },
      createLinearGradient(a, b, c, d) { checkNums(a, b, c, d); return { addColorStop() {} }; },
      createRadialGradient(a, b, c, d, e, f) { checkNums(a, b, c, d, e, f); return { addColorStop() {} }; },
      setLineDash() {},
    };
    return { ctx, texts, hasNaN: () => nanSeen };
  }

  const theme = { bg: '#f5f7fb', ink: '#111827', sub: '#6b7280', accent: '#007aff', accentSoft: 'rgba(0,122,255,0.16)', line: '#e5e7eb' };
  const baseSettings = { layout: 'group', bgPattern: 'none', fontStyle: 'hei', offWords: { x: 0, y: 0 }, offReminders: { x: 0, y: 0 }, custom: {} };
  const sampleVocab = [
    { word: 'ponder', phonetic: '/ˈpɒndə/', meaning: 'v. 沉思', forms: ['ponder'] },
    { word: 'miracle', phonetic: '/ˈmɪrəkl/', meaning: 'n. 奇迹', forms: ['miracle'] },
    { word: 'ubiquitous', phonetic: '/juːˈbɪkwɪtəs/', meaning: 'adj. 无处不在的', forms: ['ubiquitous'] },
  ];

  // 1. right layout: vocab panel on right half (x > W/2), subtitle on left half
  const spyRight = createSpyCtx();
  Render.draw(spyRight.ctx, {
    page: 'podcast', width: 1920, height: 1080, theme, settings: baseSettings,
    podcast: {
      showTitle: 'TED Business', title: 'Ep 1', timeLabel: '02:10',
      primary: 'Take a moment to ponder the ubiquitous miracle.',
      secondary: '花一点时间思考这个无处不在的奇迹。',
      currentText: 'Take a moment to ponder the ubiquitous miracle.',
      vocabLibraryLabel: '雅思', vocabFilterLabel: '正在记忆·未背过',
      showVocabPanel: true, vocabPanelPosition: 'right',
      vocabMatches: sampleVocab,
    },
  });
  assert.strictEqual(spyRight.hasNaN(), false, 'right layout must emit zero NaN coords');
  const rightHead = spyRight.texts.find(t => t.text.includes('词书实时捕捉'));
  assert.ok(rightHead && rightHead.x > 1920 * 0.5, `right vocab panel must render on right half, got x=${rightHead && rightHead.x}`);
  assert.ok(spyRight.texts.some(t => t.text.includes('正在记忆·未背过')), 'filter label must render');

  // 2. left layout: vocab panel on left half (x < W * 0.35)
  const spyLeft = createSpyCtx();
  Render.draw(spyLeft.ctx, {
    page: 'podcast', width: 1920, height: 1080, theme, settings: baseSettings,
    podcast: {
      showTitle: 'TED Business', title: 'Ep 1', timeLabel: '02:10',
      primary: 'Take a moment to ponder.', secondary: '沉思片刻。',
      showVocabPanel: true, vocabPanelPosition: 'left',
      vocabLibraryLabel: '雅思', vocabMatches: sampleVocab,
    },
  });
  assert.strictEqual(spyLeft.hasNaN(), false, 'left layout must emit zero NaN coords');
  const leftHead = spyLeft.texts.find(t => t.text.includes('词书实时捕捉'));
  assert.ok(leftHead && leftHead.x < 1920 * 0.35, `left vocab panel must render on left half, got x=${leftHead && leftHead.x}`);

  // 3. bottom layout: vocab strip on bottom half (y > H * 0.5)
  const spyBottom = createSpyCtx();
  Render.draw(spyBottom.ctx, {
    page: 'podcast', width: 1920, height: 1080, theme, settings: baseSettings,
    podcast: {
      showTitle: 'TED Business', title: 'Ep 1', timeLabel: '02:10',
      primary: 'Take a moment to ponder.', secondary: '沉思片刻。',
      showVocabPanel: true, vocabPanelPosition: 'bottom',
      vocabLibraryLabel: '雅思', vocabMatches: sampleVocab,
    },
  });
  assert.strictEqual(spyBottom.hasNaN(), false, 'bottom layout must emit zero NaN coords');
  const bottomHead = spyBottom.texts.find(t => t.text.includes('词书实时捕捉'));
  assert.ok(bottomHead && bottomHead.y > 1080 * 0.5, `bottom vocab strip must render in lower half, got y=${bottomHead && bottomHead.y}`);

  // 4. hidden panel & empty vocab: must NOT render panel
  for (const podPatch of [
    { showVocabPanel: false, vocabMatches: sampleVocab },
    { showVocabPanel: true, vocabMatches: [] },
  ]) {
    const spyOff = createSpyCtx();
    Render.draw(spyOff.ctx, {
      page: 'podcast', width: 1920, height: 1080, theme, settings: baseSettings,
      podcast: Object.assign({ showTitle: 'TED', title: 'Ep', primary: 'Hello world', secondary: '你好' }, podPatch),
    });
    assert.strictEqual(spyOff.hasNaN(), false);
    assert.strictEqual(spyOff.texts.some(t => t.text.includes('词书实时捕捉')), false, 'hidden/empty vocab must NOT draw panel');
  }

  // 5. adSkipping & adBreak notices
  const spySkip = createSpyCtx();
  Render.draw(spySkip.ctx, {
    page: 'podcast', width: 1920, height: 1080, theme, settings: baseSettings,
    podcast: { showTitle: 'TED', title: 'Ep', primary: 'ignored', adBreak: true, adSkipping: true, showVocabPanel: false },
  });
  assert.ok(spySkip.texts.some(t => t.text.includes('正在无缝跳过动态广告')), 'adSkipping notice must render');

  const spyAd = createSpyCtx();
  Render.draw(spyAd.ctx, {
    page: 'podcast', width: 1920, height: 1080, theme, settings: baseSettings,
    podcast: { showTitle: 'TED', title: 'Ep', primary: 'ignored', adBreak: true, adSkipping: false, showVocabPanel: false },
  });
  assert.ok(spyAd.texts.some(t => t.text.includes('动态插播广告中')), 'adBreak notice must render');
}

async function testCompanionAndLiveWallpaperIntegration() {
  const net = require('net');
  const vm = require('vm');
  const { spawn } = require('child_process');
  const freePort = () => new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });

  // 1. Live HTTP contract against real companion.js process in WORDPAPER_TEST_MODE
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-companion-v275-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'companion.js')], {
    cwd: path.join(__dirname, '..'),
    stdio: 'ignore',
    env: Object.assign({}, process.env, {
      WORDPAPER_TEST_MODE: '1',
      WORDPAPER_PORT: String(port),
      WORDPAPER_COMPANION_DATA_DIR: temp,
      WORDPAPER_STATE_PATH: path.join(temp, 'state.json'),
      WORDPAPER_CONFIG_PATH: path.join(temp, 'config.json'),
      WORDPAPER_CUSTOM_WORDS_PATH: path.join(temp, 'custom-words.json'),
    }),
  });
  try {
    let ready = false;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`${base}/status.json`);
        if (r.ok) { ready = true; break; }
      } catch {}
      await new Promise(r => setTimeout(r, 120));
    }
    assert.strictEqual(ready, true, 'companion.js test server did not become ready');

    // Sync podcast state with v2.7.5 fields
    const postRes = await fetch(`${base}/desktop-live-podcast.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WordPaper-Local': '1' },
      body: JSON.stringify({
        active: true,
        channel: 'podcast',
        podcastId: 'pod_v275',
        title: 'Episode 275',
        showTitle: 'TED Business',
        playing: true,
        currentTime: 42.5,
        timeOffset: -10,
        adBreak: true,
        adSkipping: false,
        adSkipNotice: '',
        showVocabPanel: false,
        vocabPanelPosition: 'bottom',
        vocabFilterLabel: '正在记忆·未背过',
        cues: [{ startSec: 1, endSec: 5, text: 'Ponder the miracle.', translations: { zh: '思考奇迹。' } }],
        vocabDict: {},
        vocabOrder: [],
      }),
    }).then(r => r.json());
    assert.strictEqual(postRes.ok, true);

    const state1 = await fetch(`${base}/desktop-live-podcast.json`).then(r => r.json());
    assert.strictEqual(state1.ok, true);
    assert.strictEqual(state1.playing, true);
    assert.strictEqual(state1.adBreak, true);
    assert.strictEqual(state1.adSkipping, false);
    assert.strictEqual(state1.showVocabPanel, false);
    assert.strictEqual(state1.vocabPanelPosition, 'bottom');
    assert.strictEqual(state1.vocabFilterLabel, '正在记忆·未背过');

    // Trigger action: skip-ad -> MUST set adSkipping=true, increment seq, set action='skip-ad', and NOT flip playing!
    const actRes = await fetch(`${base}/desktop-live-podcast-action.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WordPaper-Local': '1' },
      body: JSON.stringify({ action: 'skip-ad' }),
    }).then(r => r.json());
    assert.strictEqual(actRes.ok, true);
    assert.strictEqual(actRes.action, 'skip-ad');
    assert.ok(actRes.seq >= 1);

    const state2 = await fetch(`${base}/desktop-live-podcast.json`).then(r => r.json());
    assert.strictEqual(state2.playing, true, 'skip-ad action must NOT flip playing state');
    assert.strictEqual(state2.adSkipping, true, 'skip-ad action must immediately mark adSkipping=true');

    const actPoll = await fetch(`${base}/desktop-live-podcast-action.json`).then(r => r.json());
    assert.strictEqual(actPoll.action, 'skip-ad');
    assert.strictEqual(actPoll.seq, actRes.seq);

    // Clear adSkipping & emit adSkipNotice + switch vocabPanelPosition to 'left' & showVocabPanel=true
    await fetch(`${base}/desktop-live-podcast.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WordPaper-Local': '1' },
      body: JSON.stringify({
        active: true,
        channel: 'podcast',
        playing: true,
        adBreak: false,
        adSkipping: false,
        adSkipNotice: '⚡ 已无缝跳过 01:00 动态广告',
        showVocabPanel: true,
        vocabPanelPosition: 'left',
        vocabDict: { ponder: { word: 'ponder', phonetic: '/ˈpɒndə/', meaning: 'v. 沉思' } },
        vocabOrder: [{ word: 'ponder', phonetic: '/ˈpɒndə/', meaning: 'v. 沉思' }],
      }),
    });
    const state3 = await fetch(`${base}/desktop-live-podcast.json`).then(r => r.json());
    assert.strictEqual(state3.adBreak, false);
    assert.strictEqual(state3.adSkipping, false);
    assert.strictEqual(state3.adSkipNotice, '⚡ 已无缝跳过 01:00 动态广告');
    assert.strictEqual(state3.showVocabPanel, true);
    assert.strictEqual(state3.vocabPanelPosition, 'left');
    assert.ok(state3.cuesVer > state1.cuesVer, 'updating vocabDict/vocabOrder must bump cuesVer');
  } finally {
    try { child.kill('SIGTERM'); } catch {}
    fs.rmSync(temp, { recursive: true, force: true });
  }

  // 2. Verify desktop-live-wallpaper.html DOM layout states + v2.7.4 dual-buffered .canvas-frame intactness
  const { html, css: liveCss, js: liveJs } = readDesktopLiveWallpaperAssets();
  assert.ok(html.includes('css/desktop-live-wallpaper.css?v='), 'desktop-live-wallpaper.html must link external CSS');
  assert.ok(html.includes('js/desktop-live-wallpaper.js?v='), 'desktop-live-wallpaper.html must link external JS');
  assert.ok(html.includes('id="canvas-frame-a"') && html.includes('id="canvas-frame-b"'), 'v2.7.4 dual-buffered .canvas-frame DOM must remain intact');
  assert.ok(liveCss.includes('.vocab-panel[hidden]') && liveCss.includes('pos-right') && liveCss.includes('pos-left') && liveCss.includes('pos-bottom'), 'vocab position CSS classes must be present');
  const scriptMatch = [null, liveJs];

  const els = new Map();
  function makeEl(id) {
    const classes = new Set();
    const el = {
      id,
      hidden: false,
      textContent: '',
      innerHTML: '',
      style: { setProperty() {} },
      offsetWidth: 0,
      classList: {
        add(...cs) { cs.forEach(c => classes.add(c)); },
        remove(...cs) { cs.forEach(c => classes.delete(c)); },
        toggle(c, v) { if (v === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); } else if (v) classes.add(c); else classes.delete(c); },
        contains(c) { return classes.has(c); },
      },
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener() {},
      removeAttribute() {},
      setAttribute() {},
    };
    els.set(id, el);
    return el;
  }
  const ids = [
    'pod-view', 'novel-view', 'words-view', 'canvas-view', 'canvas-frame-a', 'canvas-frame-b',
    'canvas-img-a', 'canvas-img-b', 'pod-main-grid', 'pod-vocab-panel', 'pod-vocab-list',
    'pod-vocab-badge', 'pod-vocab-filter-tag', 'pod-ad-notice', 'pod-show-name', 'pod-ep-title',
    'pod-state-tag', 'pod-timecode', 'pod-progress-fill', 'prev-line', 'active-card',
    'active-primary', 'active-secondary', 'next-line-1', 'next-line-2', 'pod-cue-counter',
    'bg-layer', 'bg-photo', 'bg-pattern',
  ];
  ids.forEach(makeEl);

  let mockStatePayload = {
    ok: true, active: true, channel: 'podcast', playing: true,
    podcastId: 'pod1', title: 'Ep', showTitle: 'Show',
    currentTime: 2, timeOffset: 0, durationSec: 100, playbackRate: 1, updatedAt: Date.now(),
    displayMode: 'bilingual', targetLang: 'zh', vocabLibraryLabel: '雅思',
    showVocabPanel: true, vocabPanelPosition: 'right', vocabFilterLabel: '正在记忆·未背过',
    adBreak: false, adSkipping: false, adSkipNotice: '',
    cuesVer: 1,
    cues: [{ startSec: 0, endSec: 10, text: 'Ponder the miracle.', translations: { zh: '思考奇迹。' } }],
    vocabDict: { ponder: { word: 'ponder', phonetic: '/ˈpɒndə/', meaning: 'v. 沉思' } },
    vocabOrder: [{ word: 'ponder', phonetic: '/ˈpɒndə/', meaning: 'v. 沉思' }],
  };

  const sandbox = {
    console,
    Date, Math, JSON, Object, Array, Set, Map, String, Number, Boolean, RegExp, Promise, URL, URLSearchParams, encodeURIComponent, decodeURIComponent,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => fn(),
    fetch: async () => ({ ok: true, json: async () => mockStatePayload }),
    EventSource: function MockES() { this.addEventListener = () => {}; this.close = () => {}; },
    location: { search: '', origin: 'http://127.0.0.1:17321' },
    document: {
      documentElement: { style: { setProperty() {} } },
      body: makeEl('body'),
      querySelector: (sel) => {
        if (sel && sel.startsWith('#')) return els.get(sel.slice(1)) || makeEl(sel.slice(1));
        return null;
      },
      querySelectorAll: () => [],
      addEventListener() {},
    },
    window: null,
  };
  sandbox.window = sandbox;
  const instrumentedScript = scriptMatch[1].replace(/\}\)\(\);\s*$/, 'window.__testPoll = pollState;\n})();');
  vm.runInNewContext(instrumentedScript, sandbox, { filename: 'desktop-live-wallpaper.html' });

  // Wait for startup pollState() to settle, then assert Case 1: pos-right + filter tag
  await new Promise(r => setTimeout(r, 20));
  await sandbox.__testPoll();
  assert.strictEqual(els.get('pod-vocab-panel').hidden, false);
  assert.strictEqual(els.get('pod-main-grid').classList.contains('pos-right'), true);
  assert.strictEqual(els.get('pod-main-grid').classList.contains('no-vocab'), false);
  assert.strictEqual(els.get('pod-vocab-filter-tag').textContent, '正在记忆·未背过');
  assert.strictEqual(els.get('pod-vocab-filter-tag').hidden, false);

  // Case 2: pos-left & pos-bottom
  mockStatePayload = Object.assign({}, mockStatePayload, { vocabPanelPosition: 'left' });
  await sandbox.__testPoll();
  assert.strictEqual(els.get('pod-main-grid').classList.contains('pos-left'), true);
  assert.strictEqual(els.get('pod-main-grid').classList.contains('pos-right'), false);

  mockStatePayload = Object.assign({}, mockStatePayload, { vocabPanelPosition: 'bottom' });
  await sandbox.__testPoll();
  assert.strictEqual(els.get('pod-main-grid').classList.contains('pos-bottom'), true);

  // Case 3: showVocabPanel=false hides panel and adds no-vocab
  mockStatePayload = Object.assign({}, mockStatePayload, { showVocabPanel: false });
  await sandbox.__testPoll();
  assert.strictEqual(els.get('pod-vocab-panel').hidden, true);
  assert.strictEqual(els.get('pod-main-grid').classList.contains('no-vocab'), true);

  // Case 4: adSkipping state & adSkipNotice pill
  mockStatePayload = Object.assign({}, mockStatePayload, { adBreak: true, adSkipping: true, adSkipNotice: '' });
  await sandbox.__testPoll();
  assert.ok(els.get('active-primary').textContent.includes('正在定位广告终点并无缝跳过'));
  assert.strictEqual(els.get('pod-state-tag').textContent, '正在跳过广告');

  mockStatePayload = Object.assign({}, mockStatePayload, { adBreak: false, adSkipping: false, adSkipNotice: '⚡ 已无缝跳过 01:00 动态广告' });
  await sandbox.__testPoll();
  assert.strictEqual(els.get('pod-ad-notice').hidden, false);
  assert.strictEqual(els.get('pod-ad-notice').textContent, '⚡ 已无缝跳过 01:00 动态广告');
}


async function testV277BilingualOrderNovelPagingAndPatrick() {
  const http = require('http');
  const vm = require('vm');
  const net = require('net');
  const { spawn } = require('child_process');
  const Render = require('../js/render');
  const { createMediaRoutes } = require('../lib/media/media-routes');

  const freePort = () => new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });

  // ---- 1. Store.getSettings().podcastPrefs.bilingualOrder normalization ----
  {
    const storeCode = fs.readFileSync(path.join(__dirname, '..', 'js', 'store.js'), 'utf8');
    const mem = new Map();
    const sBox = {
      console, Date, Math, JSON, Object, Array, Set, Map, String, Number, Boolean, RegExp, Promise,
      localStorage: {
        getItem: (k) => (mem.has(k) ? mem.get(k) : null),
        setItem: (k, v) => mem.set(k, String(v)),
        removeItem: (k) => mem.delete(k),
      },
      window: null,
      document: { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' },
      location: { search: '', hostname: '127.0.0.1' },
      addEventListener() {},
      removeEventListener() {},
      setTimeout: () => 1,
      clearTimeout() {},
      CustomEvent: function (t, o) { this.type = t; this.detail = o && o.detail; },
      dispatchEvent() {},
    };
    sBox.window = sBox;
    vm.runInNewContext(storeCode, sBox, { filename: 'js/store.js' });
    assert.strictEqual(sBox.window.Store.getSettings().podcastPrefs.bilingualOrder, 'original-top');
    sBox.window.Store.saveSettings({ podcastPrefs: { bilingualOrder: 'target-top' } });
    assert.strictEqual(sBox.window.Store.getSettings().podcastPrefs.bilingualOrder, 'target-top');
    sBox.window.Store.saveSettings({ podcastPrefs: { bilingualOrder: 'bogus-order' } });
    assert.strictEqual(sBox.window.Store.getSettings().podcastPrefs.bilingualOrder, 'original-top');
  }

  // ---- 2. MediaChannels.resolveCueDisplay & Render.draw bilingualOrder (novel + podcast) ----
  {

    const mcBox = {
      console, setTimeout, clearTimeout, setInterval, clearInterval, URL,
      Date, Math, JSON, Object, Array, Set, Map, String, Number, Boolean, RegExp, Promise,
      document: { querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, createElement: () => ({ className: '', style: {}, dataset: {}, innerHTML: '', textContent: '', append() {}, appendChild() {}, addEventListener() {} }) },
      window: null,
    };
    mcBox.window = mcBox;
    mcBox.window.Store = { getSettings: () => ({ library: 'ielts', podcastPrefs: { bilingualOrder: 'original-top' } }), getKnownWords: () => new Set() };
    loadMediaChannelsInVm(vm, mcBox);
    const resolveCueDisplay = mcBox.window.MediaChannels.resolveCueDisplay;
    assert.strictEqual(typeof resolveCueDisplay, 'function');

    const cue = { text: 'Ponder the resilience of nature.', translations: { zh: '思考自然的韧性。' } };
    const pod = { displayMode: 'bilingual', targetLang: 'zh' };
    const origTop = resolveCueDisplay(cue, pod, 'original-top');
    assert.strictEqual(origTop.primary, cue.text);
    assert.strictEqual(origTop.secondary, '思考自然的韧性。');
    assert.strictEqual(origTop.origSlot, 'primary');

    const tgtTop = resolveCueDisplay(cue, pod, 'target-top');
    assert.strictEqual(tgtTop.primary, '思考自然的韧性。');
    assert.strictEqual(tgtTop.secondary, cue.text);
    assert.strictEqual(tgtTop.origSlot, 'secondary');

    // Untranslated guard: target-top must never put an empty string on top
    const untransCue = { text: 'Untranslated original line.', translations: {} };
    const fallback = resolveCueDisplay(untransCue, pod, 'target-top');
    assert.strictEqual(fallback.primary, untransCue.text);
    assert.strictEqual(fallback.secondary, '');
    assert.strictEqual(fallback.origSlot, 'primary');

    // Render.draw novel & podcast vertical order check
    function makeSpy() {
      const texts = [];
      const ctx = {
        font: '20px sans-serif', fillStyle: '#000', strokeStyle: '#000',
        lineWidth: 1, globalAlpha: 1, textAlign: 'left', textBaseline: 'top',
        shadowColor: '', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
        save() {}, restore() {}, beginPath() {}, closePath() {},
        moveTo() {}, lineTo() {}, quadraticCurveTo() {}, bezierCurveTo() {}, arc() {}, arcTo() {}, rect() {}, roundRect() {}, setLineDash() {}, translate() {}, scale() {}, rotate() {},
        clip() {}, fill() {}, stroke() {}, fillRect() {}, strokeRect() {}, clearRect() {},
        measureText(t) { return { width: String(t || '').length * 10 }; },
        fillText(t, x, y) { texts.push({ text: String(t || ''), x, y }); },
        createLinearGradient() { return { addColorStop() {} }; },
        createRadialGradient() { return { addColorStop() {} }; },
        drawImage() {},
      };
      return { ctx, texts };
    }
    const theme = { bg: '#f7f8fa', bg2: '#eef1f6', ink: '#141923', sub: '#5c6677', accent: '#2b6cb0', line: '#d8dee9', card: '#ffffff' };
    const baseSettings = { fontScale: 1, bgPattern: 'none', overlayPos: { x: 0, y: 0 }, podcastPrefs: { bilingualOrder: 'original-top' } };

    // Novel: target-top swaps vertical y, untranslated stays on top
    const spyNovOrig = makeSpy();
    Render.draw(spyNovOrig.ctx, {
      page: 'novel', width: 1920, height: 1080, theme, settings: baseSettings,
      novel: {
        title: 'Test Book', chapterTitle: 'Ch 1', pageIndex: 0, totalPages: 3,
        displayMode: 'bilingual', targetLang: 'en', bilingualOrder: 'original-top',
        paragraphs: ['第一段原文', '第二段未译'], translatedParagraphs: ['First translated paragraph.', ''],
        vocabMatches: [],
      },
    });
    const yOrig1 = spyNovOrig.texts.find(t => t.text.includes('第一段原文')).y;
    const yTr1 = spyNovOrig.texts.find(t => t.text.includes('First')).y;
    assert.ok(yOrig1 < yTr1, `original-top novel should place original (${yOrig1}) above translation (${yTr1})`);

    const spyNovTgt = makeSpy();
    Render.draw(spyNovTgt.ctx, {
      page: 'novel', width: 1920, height: 1080, theme, settings: baseSettings,
      novel: {
        title: 'Test Book', chapterTitle: 'Ch 1', pageIndex: 0, totalPages: 3,
        displayMode: 'bilingual', targetLang: 'en', bilingualOrder: 'target-top',
        paragraphs: ['第一段原文', '第二段未译'], translatedParagraphs: ['First translated paragraph.', ''],
        vocabMatches: [],
      },
    });
    const yTr2 = spyNovTgt.texts.find(t => t.text.includes('First')).y;
    const yOrig2 = spyNovTgt.texts.find(t => t.text.includes('第一段原文')).y;
    const yUntrans = spyNovTgt.texts.find(t => t.text.includes('第二段未译')).y;
    assert.ok(yTr2 < yOrig2, `target-top novel should place translation (${yTr2}) above original (${yOrig2})`);
    assert.ok(yUntrans > yOrig2, 'untranslated second paragraph must still render cleanly below');

    // Podcast: target-top places Chinese primary above English secondary and highlights English vocab
    const spyPodTgt = makeSpy();
    Render.draw(spyPodTgt.ctx, {
      page: 'podcast', width: 1920, height: 1080, theme, settings: baseSettings,
      podcast: {
        showTitle: 'Show', title: 'Ep', timeLabel: '00:10',
        primary: '思考自然的韧性。',
        secondary: 'Ponder the resilience of nature.',
        bilingualOrder: 'target-top',
        showVocabPanel: false,
        vocabMatches: [{ word: 'ponder', phonetic: '/ˈpɒndə/', meaning: 'v. 沉思', count: 2, forms: ['ponder'] }],
      },
    });
    const yPodPri = spyPodTgt.texts.find(t => t.text.includes('思考自然的韧性')).y;
    const yPodSec = spyPodTgt.texts.find(t => t.text.includes('Ponder')).y;
    assert.ok(yPodPri < yPodSec, `target-top podcast must draw target (${yPodPri}) above original (${yPodSec})`);
    assert.ok(spyPodTgt.texts.some(t => t.text.includes('词书命中') && t.text.includes('ponder')), 'secondary English line must trigger vocab hit footer');
  }

  // ---- 3. novel-store turnPage, mtimeMs external reload, fast incremental rematchVocabPages + model return on /translate ----
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-v277-'));
  let mockAiSrv = null;
  let routeSrv = null;
  let compChild = null;
  try {
    const storeA = novelStoreMod.createNovelStore(tmpData);
    const storeB = novelStoreMod.createNovelStore(tmpData);

    // Import 500-page synthetic novel to test fast incremental rematchVocabPages & turnPage
    const bigText = Array.from({ length: 500 }, (_, i) => `第${i + 1}章\n这是第 ${i + 1} 页的中文测试段落，用来验证极速增量词书匹配与翻页性能。\n\n`).join('');
    const bigDoc = storeA.importNovel({
      title: 'Five Hundred Pages',
      content: bigText,
      format: 'txt',
      targetLang: 'en',
      vocabLibrary: 'ielts',
    });
    assert.ok(bigDoc.pages.length >= 100, `expected multi-hundred page doc, got ${bigDoc.pages.length}`);

    // mtimeMs cross-store sync: storeA caches pageIndex=0, storeB turns page to 1 -> storeA.get() reloads 1
    assert.strictEqual(storeA.get(bigDoc.id).pageIndex, 0);
    const prevBound = storeB.turnPage(bigDoc.id, -1);
    assert.strictEqual(prevBound.changed, false);
    assert.strictEqual(prevBound.novel.pageIndex, 0);

    // Ensure disk mtime ticks cleanly across filesystems
    await new Promise(r => setTimeout(r, 15));
    const turn1 = storeB.turnPage(bigDoc.id, 1);
    assert.strictEqual(turn1.changed, true);
    assert.strictEqual(turn1.novel.pageIndex, 1);
    assert.strictEqual(storeA.get(bigDoc.id).pageIndex, 1, 'storeA must detect external disk mtimeMs update and reload pageIndex=1');
    assert.strictEqual(storeA.list().find(x => x.id === bigDoc.id).pageIndex, 1, 'storeA.list() must reflect external page turn');

    // Incremental rematchVocabPages: fast (<100ms even on slow CI runners) + merges new translated vocab hit
    const docLatest = storeA.get(bigDoc.id);
    docLatest.pages[1].translations.en = ['We ponder the extraordinary resilience of ancient architecture.'];
    const t0 = Date.now();
    const afterInc = storeA.rematchVocabPages(bigDoc.id, [1], 'ielts', [], docLatest);
    const incMs = Date.now() - t0;
    assert.ok(incMs < 250, `rematchVocabPages should be fast, took ${incMs}ms`);
    assert.ok(afterInc.vocabMatch.matches.some(m => m.word.toLowerCase() === 'ponder'), 'incremental match must include newly translated word ponder');

    // Fallback with docOverride must preserve unsaved translation when vocabLibrary changes
    const docOverride = storeA.get(bigDoc.id);
    docOverride.pages[2].translations.en = ['A subtle hypothesis emerges from careful observation.'];
    const afterFallback = storeA.rematchVocabPages(bigDoc.id, [2], 'cet6', [], docOverride);
    assert.strictEqual(afterFallback.vocabLibrary, 'cet6');
    assert.deepStrictEqual(afterFallback.pages[2].translations.en, ['A subtle hypothesis emerges from careful observation.']);

    // HTTP /translate returns `model` field for both novel and podcast
    mockAiSrv = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const userMsg = (body.messages && body.messages.find(m => m.role === 'user')?.content) || '';
        const count = Math.max(1, (userMsg.match(/^\[\d+\]/gm) || []).length);
        const lines = Array.from({ length: count }, (_, idx) => `Translated line ${idx + 1} with ponder.`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { content: JSON.stringify(lines) } }],
        }));
      });
    });
    await new Promise(r => mockAiSrv.listen(0, '127.0.0.1', r));
    const aiPort = mockAiSrv.address().port;

    const mockModelCfg = {
      protocol: 'openai',
      baseUrl: `http://127.0.0.1:${aiPort}/v1`,
      apiKey: 'sk-test-v277',
      model: 'auto/deepseek-v4.1-flash',
    };
    const fakeStorage = {
      models: {
        summary: () => ({ configured: true, model: mockModelCfg.model }),
        get: () => mockModelCfg,
      },
      getState: () => ({ state: { customWords: [] } }),
    };
    const handleMedia = createMediaRoutes({
      dataDir: tmpData,
      storage: fakeStorage,
      upstream: null,
      mirroring: () => false,
      mode: 'local',
      isSameMachineRequest: () => true,
      requestSession: () => ({ user: { id: 'u1', username: 'tester' } }),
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
    routeSrv = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      const handled = await handleMedia(req, res, u.pathname);
      if (!handled && !res.headersSent) { res.writeHead(404); res.end('not found'); }
    });
    await new Promise(r => routeSrv.listen(0, '127.0.0.1', r));
    const routeBase = `http://127.0.0.1:${routeSrv.address().port}`;

    const smallNovel = storeA.importNovel({
      title: 'Small Translate Novel',
      content: '第一章\n第一页内容。\n\n第二页内容。',
      format: 'txt',
      targetLang: 'en',
      vocabLibrary: 'ielts',
    });
    const rNovTr = await fetch(`${routeBase}/api/media/novels/${smallNovel.id}/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetLang: 'en', pageIndex: 0, count: 1 }),
    }).then(r => r.json());
    assert.strictEqual(rNovTr.ok, true);
    assert.strictEqual(rNovTr.model, 'auto/deepseek-v4.1-flash', 'novel /translate must return model');
    assert.strictEqual(rNovTr.translatedPages, 1);

    const podStore = podcastStoreMod.createPodcastStore(tmpData);
    const smallPod = podStore.importPodcast({
      title: 'Translate Pod',
      subtitleText: '1\n00:00:00,000 --> 00:00:05,000\nLet us ponder this carefully.\n',
      subtitleFileName: 'ep.srt',
      targetLang: 'zh',
      vocabLibrary: 'ielts',
    });
    const rPodTr = await fetch(`${routeBase}/api/media/podcasts/${smallPod.id}/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetLang: 'zh', startIndex: 0, batchSize: 10 }),
    }).then(r => r.json());
    assert.strictEqual(rPodTr.ok, true);
    assert.strictEqual(rPodTr.model, 'auto/deepseek-v4.1-flash', 'podcast /translate must return model');
    assert.strictEqual(rPodTr.translatedCount, 1);

    // ---- 4. Real companion.js direct desktop novel paging + SSE + partial translate patch ----
    const compPort = await freePort();
    const compBase = `http://127.0.0.1:${compPort}`;
    const threePageNovel = storeA.importNovel({
      title: 'Desktop Turn Book',
      content: Array.from({ length: 3 }, (_, i) => `第${i + 1}章\n${'第一段精彩内容用于测试翻页。'.repeat(28)}\n\n`).join(''),
      format: 'txt',
      targetLang: 'en',
      vocabLibrary: 'ielts',
    });
    assert.ok(threePageNovel.pages.length >= 2, 'threePageNovel must have >= 2 pages');

    compChild = spawn(process.execPath, [path.join(__dirname, '..', 'companion.js')], {
      cwd: path.join(__dirname, '..'),
      stdio: 'ignore',
      env: Object.assign({}, process.env, {
        WORDPAPER_TEST_MODE: '1',
        WORDPAPER_PORT: String(compPort),
        WORDPAPER_DATA_DIR: tmpData,
        WORDPAPER_COMPANION_DATA_DIR: tmpData,
        WORDPAPER_STATE_PATH: path.join(tmpData, 'state.json'),
        WORDPAPER_CONFIG_PATH: path.join(tmpData, 'config.json'),
        WORDPAPER_CUSTOM_WORDS_PATH: path.join(tmpData, 'custom-words.json'),
      }),
    });
    let compReady = false;
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(`${compBase}/status.json`);
        if (r.ok) { compReady = true; break; }
      } catch {}
      await new Promise(r => setTimeout(r, 120));
    }
    assert.strictEqual(compReady, true, 'v2.7.7 companion test server failed to start');

    // Seed novel channel + upload canvas frame (canvasContentVer === contentVer)
    await fetch(`${compBase}/desktop-live-podcast.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WordPaper-Local': '1' },
      body: JSON.stringify({
        active: true,
        channel: 'novel',
        desktopWallpaper: true,
        bilingualOrder: 'target-top',
        novelData: {
          id: threePageNovel.id,
          title: threePageNovel.title,
          chapterTitle: threePageNovel.pages[0].chapterTitle,
          pageIndex: 0,
          totalPages: threePageNovel.pages.length,
          paragraphs: threePageNovel.pages[0].paragraphs,
          translatedParagraphs: [],
          displayMode: 'bilingual',
          targetLang: 'en',
          bilingualOrder: 'target-top',
        },
      }),
    }).then(r => r.json());

    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const upRes = await fetch(`${compBase}/desktop-live-canvas.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png', 'X-WordPaper-Local': '1' },
      body: tinyPng,
    }).then(r => r.json());
    assert.strictEqual(upRes.ok, true);

    const beforeTurn = await fetch(`${compBase}/desktop-live-podcast.json?ver=0&cver=0`).then(r => r.json());
    assert.strictEqual(beforeTurn.canvasContentVer, beforeTurn.contentVer, 'canvas upload must stamp canvasContentVer === contentVer');
    assert.strictEqual(beforeTurn.novelData.pageIndex, 0);
    assert.strictEqual(beforeTurn.novelData.bilingualOrder, 'target-top');

    // Subscribe to SSE /desktop-live-events to capture both `live` and `novel-page`
    const sseEvents = [];
    const sseReq = http.get(`${compBase}/desktop-live-events`, (res) => {
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let sep;
        while ((sep = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          const evLine = block.split('\n').find(l => l.startsWith('event:'));
          const dataLine = block.split('\n').find(l => l.startsWith('data:'));
          if (evLine && dataLine) {
            try { sseEvents.push({ event: evLine.slice(6).trim(), data: JSON.parse(dataLine.slice(5).trim()) }); } catch {}
          }
        }
      });
    });
    await new Promise(r => setTimeout(r, 120));

    // Direct browser-less desktop page turn!
    const turnResp = await fetch(`${compBase}/pet-novel-page.php?dir=1`, { method: 'POST', headers: { 'X-WordPaper-Local': '1' } }).then(r => r.json());
    assert.strictEqual(turnResp.ok, true);
    assert.strictEqual(turnResp.novelId, threePageNovel.id);
    assert.strictEqual(turnResp.pageIndex, 1);
    assert.strictEqual(turnResp.totalPages, threePageNovel.pages.length);

    await new Promise(r => setTimeout(r, 80));
    sseReq.destroy();

    // Verify disk updated & server-side storeA reloads immediately via mtimeMs
    assert.strictEqual(storeA.get(threePageNovel.id).pageIndex, 1, 'companion direct turn must persist pageIndex=1 to disk');
    const afterTurn = await fetch(`${compBase}/desktop-live-podcast.json?ver=0&cver=0`).then(r => r.json());
    assert.ok(afterTurn.contentVer > afterTurn.canvasContentVer, 'direct page turn must advance contentVer past canvasContentVer');
    assert.strictEqual(afterTurn.novelData.pageIndex, 1);
    assert.strictEqual(afterTurn.novelData.bilingualOrder, 'target-top');

    const patNovel = await fetch(`${compBase}/pet-patrick.json`).then(r => r.json());
    assert.strictEqual(patNovel.novelLive.active, true);
    assert.strictEqual(patNovel.novelLive.pageIndex, 1);

    const pollNovelSeq = await fetch(`${compBase}/pet-novel-page.json`).then(r => r.json());
    assert.strictEqual(pollNovelSeq.novelId, threePageNovel.id);
    assert.strictEqual(pollNovelSeq.pageIndex, 1);

    assert.ok(sseEvents.some(e => e.event === 'live' && e.data.contentVer > e.data.canvasContentVer), 'SSE live must notify contentVer > canvasContentVer');
    assert.ok(sseEvents.some(e => e.event === 'novel-page' && e.data.pageIndex === 1 && e.data.novelId === threePageNovel.id), 'SSE novel-page must carry authoritative pageIndex');

    // Partial translate status patch must preserve channel + novelData
    await fetch(`${compBase}/desktop-live-podcast.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WordPaper-Local': '1' },
      body: JSON.stringify({ translating: true, translateStatus: '✨ AI 正在翻译第 2 页…' }),
    }).then(r => r.json());
    const duringTr = await fetch(`${compBase}/desktop-live-podcast.json?ver=0&cver=0`).then(r => r.json());
    assert.strictEqual(duringTr.channel, 'novel');
    assert.strictEqual(duringTr.novelData.pageIndex, 1);
    assert.strictEqual(duringTr.translating, true);
    assert.strictEqual(duringTr.translateStatus, '✨ AI 正在翻译第 2 页…');
    const patTr = await fetch(`${compBase}/pet-patrick.json`).then(r => r.json());
    assert.strictEqual(patTr.novelLive.translating, true);

    await fetch(`${compBase}/desktop-live-podcast.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WordPaper-Local': '1' },
      body: JSON.stringify({ translating: false }),
    }).then(r => r.json());
    const afterTr = await fetch(`${compBase}/desktop-live-podcast.json?ver=0&cver=0`).then(r => r.json());
    assert.strictEqual(afterTr.translating, false);
    assert.strictEqual(afterTr.translateStatus, '');

    // Podcast bilingualOrder in companion podcastSummaryForPatrick
    await fetch(`${compBase}/desktop-live-podcast.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-WordPaper-Local': '1' },
      body: JSON.stringify({
        active: true,
        channel: 'podcast',
        playing: true,
        currentTime: 2,
        displayMode: 'bilingual',
        bilingualOrder: 'target-top',
        targetLang: 'zh',
        cues: [{ startSec: 0, endSec: 10, text: 'Ponder the resilience.', translations: { zh: '思考这份韧性。' } }],
        vocabDict: { ponder: { word: 'ponder', meaning: 'v. 沉思' } },
      }),
    }).then(r => r.json());
    const patPod = await fetch(`${compBase}/pet-patrick.json`).then(r => r.json());
    assert.strictEqual(patPod.podcastLive.primary, '思考这份韧性。', 'Patrick podcast card must put target line first in target-top');
    assert.strictEqual(patPod.podcastLive.secondary, 'Ponder the resilience.');
    assert.ok(patPod.podcastLive.highlights.includes('ponder'), 'Patrick highlights must remain populated in target-top');
  } finally {
    if (compChild) {
      try { compChild.kill('SIGTERM'); } catch {}
      await new Promise(r => setTimeout(r, 150));
    }
    if (routeSrv) await new Promise(r => routeSrv.close(r));
    if (mockAiSrv) await new Promise(r => mockAiSrv.close(r));
    fs.rmSync(tmpData, { recursive: true, force: true });
  }

  // ---- 5. desktop-live-wallpaper.html VM: bottom-line karaoke, novel target-top, translate pills & P0 SSE cver stale-canvas drop ----
  {
    const { js: liveJs } = readDesktopLiveWallpaperAssets();
    const scriptMatch = [null, liveJs];
    const els = new Map();
    function makeEl(id) {
      const classes = new Set();
      let inner = '';
      const el = {
        id, hidden: false, textContent: '',
        style: { setProperty() {}, backgroundImage: '', opacity: '' },
        dataset: {}, offsetWidth: 100, src: '', complete: true, naturalWidth: 10,
        get innerHTML() { return inner; },
        set innerHTML(v) { inner = String(v || ''); },
        classList: {
          add(...cs) { cs.forEach(c => classes.add(c)); },
          remove(...cs) { cs.forEach(c => classes.delete(c)); },
          toggle(c, v) { if (v === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); } else if (v) classes.add(c); else classes.delete(c); },
          contains(c) { return classes.has(c); },
        },
        querySelectorAll(sel) {
          if (sel === '.kw' && id === 'active-card') {
            const targetHtml = els.get('active-secondary').classList.contains('kara')
              ? els.get('active-secondary').innerHTML
              : els.get('active-primary').innerHTML;
            const spans = [];
            const re = /data-wi="(\d+)"/g;
            let m;
            while ((m = re.exec(targetHtml)) !== null) {
              const sc = new Set();
              spans.push({
                dataset: { wi: m[1] },
                classList: { toggle(c, v) { if (v) sc.add(c); else sc.delete(c); }, contains(c) { return sc.has(c); } },
              });
            }
            el.__lastKwSpans = spans;
            return spans;
          }
          return [];
        },
        querySelector: () => null,
        addEventListener() {}, removeAttribute() {}, setAttribute() {},
      };
      els.set(id, el);
      return el;
    }
    [
      'pod-view', 'novel-view', 'words-view', 'canvas-view', 'canvas-frame-a', 'canvas-frame-b',
      'canvas-img-a', 'canvas-img-b', 'pod-main-grid', 'pod-vocab-panel', 'pod-vocab-list',
      'pod-vocab-badge', 'pod-vocab-filter-tag', 'pod-ad-notice', 'pod-show-name', 'pod-ep-title',
      'pod-state-tag', 'pod-timecode', 'pod-progress-fill', 'prev-line', 'active-card',
      'active-primary', 'active-secondary', 'next-line-1', 'next-line-2', 'pod-cue-counter',
      'pod-translate-pill', 'nov-translate-pill', 'nov-book-title', 'nov-chapter',
      'nov-page-meta', 'nov-progress-fill', 'nov-text-card', 'nov-vocab-list', 'nov-vocab-badge',
      'bg-layer', 'bg-photo', 'bg-pattern',
    ].forEach(makeEl);

    const sseHandlers = {};
    const fetchedCvers = [];
    let serverState = {
      ok: true, ownerPid: '9999', active: true, channel: 'podcast', playing: true,
      podcastId: 'p1', title: 'Ep', showTitle: 'Show',
      currentTime: 1.5, timeOffset: 0, durationSec: 60, playbackRate: 1, updatedAt: Date.now(),
      displayMode: 'bilingual', bilingualOrder: 'target-top', targetLang: 'zh', vocabLibraryLabel: '雅思',
      showVocabPanel: true, vocabPanelPosition: 'right', vocabFilterLabel: '',
      adBreak: false, adSkipping: false, adSkipNotice: '',
      translating: true, translateStatus: '✨ AI 正在翻译播客字幕…',
      cuesVer: 1, contentVer: 0, canvasVer: 0, canvasContentVer: 0,
      cues: [{
        startSec: 0, endSec: 5,
        text: 'Ponder the resilience',
        words: [[0, 1, 'Ponder'], [1, 2, 'the'], [2, 3, 'resilience']],
        translations: { zh: '思考这份韧性' },
      }],
      vocabDict: { ponder: { word: 'ponder', phonetic: '/ˈpɒndə/', meaning: 'v. 沉思' } },
      vocabOrder: [{ word: 'ponder', phonetic: '/ˈpɒndə/', meaning: 'v. 沉思' }],
      novelData: null,
    };

    const sandbox = {
      console, Date, Math, JSON, Object, Array, Set, Map, String, Number, Boolean, RegExp, Promise,
      URL, URLSearchParams, encodeURIComponent, decodeURIComponent,
      setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
      requestAnimationFrame: (fn) => fn(),
      fetch: async (url) => {
        const u = new URL(url, 'http://127.0.0.1');
        const cver = Number(u.searchParams.get('cver') || 0);
        fetchedCvers.push(cver);
        const body = Object.assign({}, serverState);
        // Mirror companion.js: omit novelData when clientCver === contentVer!
        if (cver === Number(serverState.contentVer || 0)) delete body.novelData;
        return { ok: true, json: async () => body };
      },
      EventSource: function MockES() {
        this.addEventListener = (name, fn) => { sseHandlers[name] = fn; };
        this.close = () => {};
      },
      location: { search: '', origin: 'http://127.0.0.1:17321' },
      document: {
        documentElement: { style: { setProperty() {} } },
        body: makeEl('body'),
        querySelector: (sel) => (sel && sel.startsWith('#') ? (els.get(sel.slice(1)) || makeEl(sel.slice(1))) : null),
        querySelectorAll: () => [],
        addEventListener() {},
      },
      window: null,
    };
    sandbox.window = sandbox;
    const instrumented = scriptMatch[1].replace(/\}\)\(\);\s*$/, 'window.__testPoll = pollState; window.__testTickKara = tickKaraoke;\n})();');
    vm.runInNewContext(instrumented, sandbox, { filename: 'desktop-live-wallpaper.html' });
    await new Promise(r => setTimeout(r, 20));
    await sandbox.__testPoll();

    // Podcast target-top: Chinese primary (no .kara), English secondary (.kara + .kw + .vocab-hl), live translate pill visible
    assert.strictEqual(els.get('active-primary').classList.contains('kara'), false);
    assert.ok(els.get('active-primary').innerHTML.includes('思考这份韧性'));
    assert.strictEqual(els.get('active-secondary').classList.contains('kara'), true);
    assert.ok(els.get('active-secondary').innerHTML.includes('vocab-hl'), 'secondary karaoke line must highlight vocab');
    assert.ok(els.get('active-card').__lastKwSpans && els.get('active-card').__lastKwSpans.some(s => s.classList.contains('now')), 'tickKaraoke must mark active .kw on secondary line');
    assert.strictEqual(els.get('pod-translate-pill').hidden, false);
    assert.strictEqual(els.get('pod-translate-pill').textContent, '✨ AI 正在翻译播客字幕…');

    // Switch to Novel with canvasVer=1, canvasContentVer=1, contentVer=1 (canvas active)
    serverState = Object.assign({}, serverState, {
      channel: 'novel',
      contentVer: 1,
      canvasVer: 1,
      canvasContentVer: 1,
      translating: false,
      translateStatus: '',
      novelData: {
        id: 'nov1', title: 'Book', chapterTitle: 'Ch 1', pageIndex: 0, totalPages: 3,
        displayMode: 'bilingual', targetLang: 'en', bilingualOrder: 'target-top',
        paragraphs: ['第一页原文'], translatedParagraphs: ['Page one translation'],
        vocabMatches: [],
      },
    });
    await sandbox.__testPoll();
    assert.strictEqual(els.get('view-canvas').hidden, false, 'fresh canvas should be visible when canvasContentVer >= contentVer');
    assert.strictEqual(els.get('view-novel').hidden, true);
    assert.strictEqual(els.get('nov-translate-pill').hidden, true);

    // P0 REGRESSION: Direct desktop page turn advances server contentVer=2 (canvasContentVer stays 1) and sends SSE `live`
    serverState = Object.assign({}, serverState, {
      contentVer: 2,
      canvasVer: 1,
      canvasContentVer: 1,
      translating: true,
      translateStatus: '✨ AI 正在翻译第 2 页…',
      novelData: {
        id: 'nov1', title: 'Book', chapterTitle: 'Ch 2', pageIndex: 1, totalPages: 3,
        displayMode: 'bilingual', targetLang: 'en', bilingualOrder: 'target-top',
        paragraphs: ['第二页原文'], translatedParagraphs: ['Page two translation'],
        vocabMatches: [],
      },
    });
    fetchedCvers.length = 0;
    sseHandlers.live({
      data: JSON.stringify({
        channel: 'novel', contentVer: 2, canvasVer: 1, canvasContentVer: 1,
        translating: true, translateStatus: '✨ AI 正在翻译第 2 页…',
      }),
    });
    await new Promise(r => setTimeout(r, 30));
    assert.strictEqual(fetchedCvers[0], 1, 'SSE live must NOT overwrite fetched contentVer before pollState sends ?cver=1');
    assert.strictEqual(els.get('view-canvas').hidden, true, 'stale canvas must drop immediately when contentVer > canvasContentVer');
    assert.strictEqual(els.get('view-novel').hidden, false, 'novel DOM view must take over immediately');
    assert.strictEqual(els.get('nov-page-meta').textContent, '第 2 / 3 页', 'novel view must receive and render Page 2 novelData');
    const novHtml = els.get('nov-card').innerHTML;
    assert.ok(novHtml.indexOf('Page two translation') >= 0 && novHtml.indexOf('第二页原文') > novHtml.indexOf('Page two translation'), 'novel target-top must render translation above original');
    assert.strictEqual(els.get('nov-translate-pill').hidden, false);
  }

  // ---- 6. Patrick pixel reading pose (drawNovelPatrickScene) & zero-roaming JXA syntax/symbols ----
  {
    const { createRequire } = require('module');
    const compPath = path.join(__dirname, '..', 'companion.js');
    const compSrc = fs.readFileSync(compPath, 'utf8');
    const requireRoot = createRequire(compPath);
    const jxaTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-jxa-v277-'));
    try {
      const ctx = vm.createContext({
        console, Buffer, URL, __dirname: path.join(__dirname, '..'),
        process: { pid: process.pid, platform: process.platform, env: { WORDPAPER_TEST_MODE: '1', WORDPAPER_DATA_DIR: jxaTmp, WORDPAPER_COMPANION_DATA_DIR: jxaTmp } },
        require: (name) => (name === 'child_process' ? { execFile() { return {}; } } : requireRoot(name)),
        setTimeout: () => ({ unref() {} }), clearTimeout() {}, setInterval: () => ({ unref() {} }), clearInterval() {},
      });
      vm.runInContext(compSrc.slice(0, compSrc.indexOf('const server = http.createServer(')), ctx);
      const jxaCode = vm.runInContext(
        "buildPatrickJXA({ W: 190, H: 206, words: [], keys: [], frameNames: [], roamInterval: 10, dark: false, exampleLines: {} })",
        ctx
      );
      new vm.Script(jxaCode, { filename: 'patrick-v277.jxa' });
      assert.ok(jxaCode.includes('function drawNovelPatrickScene(R)'), 'JXA must define drawNovelPatrickScene');
      assert.ok(jxaCode.includes('novelMode.translating'), 'JXA must support novelMode.translating sparkles & dock pill');
      assert.ok(jxaCode.includes("st.mode = 'novel'"), 'JXA must enter calm novel reading mode with zero roaming');
      assert.ok(jxaCode.includes('✨ 译中…'), 'DWNovelDockView must show translating pill label');
      assert.ok(jxaCode.includes('drawNovelPatrickScene(novR)'), 'GripClass drawRect must invoke drawNovelPatrickScene');
    } finally {
      fs.rmSync(jxaTmp, { recursive: true, force: true });
    }
  }
}


async function testV279NovelVocabCaptureAndWordNotes() {
  const http = require('http');
  const vm = require('vm');
  const net = require('net');
  const { spawn } = require('child_process');
  const Render = require('../js/render');
  const { createMediaRoutes } = require('../lib/media/media-routes');

  const freePort = () => new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });

  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-v279-'));
  let routeSrv = null;
  let compChild = null;
  try {
    const store = novelStoreMod.createNovelStore(tmpData);
    const content = [
      'Chapter 1',
      'She refused to deviate from her conviction even when the storm grew fierce. '.repeat(14),
      '',
      'Chapter 2',
      'They deviated slightly near the harbor and spoke of 命运 and a turning point. '.repeat(14),
      '',
      'Chapter 3',
      'By deviating carefully, the crew preserved their resilience and ephemeral calm. '.repeat(14),
    ].join('\n');
    const doc = store.importNovel({
      title: 'Chronicles of Resilience',
      content,
      format: 'txt',
      targetLang: 'zh',
      vocabLibrary: 'ielts',
    });
    assert.ok(doc.pages.length >= 3, `expected >= 3 pages, got ${doc.pages.length}`);
    // Seed a translation containing an English/Chinese match on page 2
    const loaded = store.get(doc.id);
    loaded.pages[2].translations.zh = ['船员谨慎地偏离航线，守住了韧性与脆弱的平静，迎来了新的命运。'];
    store.save(loaded);

    // ---- 1 & 2. novel-store findWordPages + notes CRUD + HTTP routes + CSRF + rematch preservation ----
    let csrfAllowed = true;
    const handleMedia = createMediaRoutes({
      dataDir: tmpData,
      storage: null,
      upstream: null,
      mirroring: () => false,
      mode: 'local',
      isSameMachineRequest: () => true,
      requestSession: () => ({ user: { id: 'u1', username: 'tester' } }),
      requireCsrf: (req, res) => {
        if (!csrfAllowed) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid csrf' }));
          return false;
        }
        return true;
      },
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
    routeSrv = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      const handled = await handleMedia(req, res, u.pathname);
      if (!handled && !res.headersSent) { res.writeHead(404); res.end('not found'); }
    });
    await new Promise(r => routeSrv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${routeSrv.address().port}`;

    // Blank query -> 400
    const rBlank = await fetch(`${base}/api/media/novels/${doc.id}/find-word?q=%20%20`);
    assert.strictEqual(rBlank.status, 400);

    // Inflected English reverse search (`deviate` matches `deviate`, `deviated`, `deviating`)
    const rDev = await fetch(`${base}/api/media/novels/${doc.id}/find-word?q=deviate`).then(r => r.json());
    assert.strictEqual(rDev.ok, true);
    assert.ok(rDev.totalPagesMatched >= 3, `expected >= 3 pages matched for deviate, got ${rDev.totalPagesMatched}`);
    assert.ok(rDev.totalOccurrences >= 3);
    assert.ok(rDev.matches.every(m => m.snippet.length <= 140), 'all snippets must be <= 140 chars');
    assert.ok(rDev.matches.some(m => /deviated/i.test(m.matchedText)), 'inflection deviated must be matched');
    assert.ok(rDev.matches.some(m => /deviating/i.test(m.matchedText)), 'inflection deviating must be matched');

    // CJK search across both original & translation + multi-word phrase search
    const rCjk = await fetch(`${base}/api/media/novels/${doc.id}/find-word?q=${encodeURIComponent('命运')}`).then(r => r.json());
    assert.strictEqual(rCjk.ok, true);
    assert.ok(rCjk.matches.some(m => m.source === 'original'), 'CJK original match expected');
    assert.ok(rCjk.matches.some(m => m.source === 'translation'), 'CJK translation match expected');

    const rPhrase = await fetch(`${base}/api/media/novels/${doc.id}/find-word?q=${encodeURIComponent('turning point')}`).then(r => r.json());
    assert.strictEqual(rPhrase.ok, true);
    assert.ok(rPhrase.totalPagesMatched >= 1);

    // CSRF rejection on POST /notes
    csrfAllowed = false;
    const rCsrf = await fetch(`${base}/api/media/novels/${doc.id}/notes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ word: 'deviate', pageIndex: 1, note: 'blocked' }),
    });
    assert.strictEqual(rCsrf.status, 403);
    csrfAllowed = true;

    // Empty word + empty note -> 400
    const rEmptyNote = await fetch(`${base}/api/media/novels/${doc.id}/notes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ word: '', note: '' }),
    });
    assert.strictEqual(rEmptyNote.status, 400);

    // Create note on Page 1 while active pageIndex is still 0 (must NOT pollute Page 0's pageNotes!)
    const rAdd1 = await fetch(`${base}/api/media/novels/${doc.id}/notes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ word: 'deviate', pageIndex: 1, note: 'v. 偏离；常与 from 搭配', color: 'blue' }),
    }).then(r => r.json());
    assert.strictEqual(rAdd1.ok, true);
    assert.strictEqual(rAdd1.note.color, 'blue');
    assert.strictEqual(rAdd1.note.pageIndex, 1);
    assert.ok(rAdd1.note.quote.length > 0 && rAdd1.note.quote.length <= 180, 'auto-extracted quote must be populated');
    assert.strictEqual(rAdd1.novel.notesCount, 1);
    assert.strictEqual(rAdd1.pageNotes.length, 0, 'active pageIndex=0 pageNotes must remain empty when annotating page 1');

    // Create note on Page 0 with invalid color -> defaults to amber
    const rAdd0 = await fetch(`${base}/api/media/novels/${doc.id}/notes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ word: 'conviction', pageIndex: 0, note: 'n. 信念', color: 'neon-invalid' }),
    }).then(r => r.json());
    assert.strictEqual(rAdd0.ok, true);
    assert.strictEqual(rAdd0.note.color, 'amber');
    assert.strictEqual(rAdd0.novel.notesCount, 2);
    assert.strictEqual(rAdd0.pageNotes.length, 1);

    // findWordPages reflects wordNoteCount / noteCount on Page 1
    const rDevAfter = await fetch(`${base}/api/media/novels/${doc.id}/find-word?q=deviate`).then(r => r.json());
    const p1Match = rDevAfter.matches.find(m => m.pageIndex === 1);
    assert.ok(p1Match && p1Match.noteCount === 1 && p1Match.wordNoteCount === 1, 'findWordPages must report noteCount=1 on page 1');

    // PATCH note color & body
    const rPatch = await fetch(`${base}/api/media/novels/${doc.id}/notes/${rAdd1.note.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ color: 'pink', note: 'v. 偏离正轨（易错拼写）' }),
    }).then(r => r.json());
    assert.strictEqual(rPatch.ok, true);
    assert.strictEqual(rPatch.note.color, 'pink');
    assert.strictEqual(rPatch.note.note, 'v. 偏离正轨（易错拼写）');

    // Reload from fresh store instance: persistence + turnPage returns pageNotes + rematch preserves notes
    const freshStore = novelStoreMod.createNovelStore(tmpData);
    assert.strictEqual(freshStore.listNotes(doc.id).length, 2);
    const turned = freshStore.turnPage(doc.id, 1);
    assert.strictEqual(turned.novel.pageIndex, 1);
    assert.strictEqual(turned.pageNotes.length, 1);
    assert.strictEqual(turned.pageNotes[0].word, 'deviate');
    assert.strictEqual(turned.pageNotes[0].color, 'pink');

    freshStore.rematchVocabPages(doc.id, [1], 'ielts', []);
    assert.strictEqual(freshStore.listNotes(doc.id).length, 2, 'rematchVocabPages must preserve notes');
    freshStore.rematchVocab(doc.id, 'ielts', []);
    assert.strictEqual(freshStore.listNotes(doc.id).length, 2, 'rematchVocab must preserve notes');

    // DELETE note on Page 0
    const rDel = await fetch(`${base}/api/media/novels/${doc.id}/notes/${rAdd0.note.id}`, { method: 'DELETE' }).then(r => r.json());
    assert.strictEqual(rDel.ok, true);
    assert.strictEqual(rDel.novel.notesCount, 1);
    assert.strictEqual(rDel.notes.length, 1);

    // ---- 3. Render.draw novel mode: showVocabPanel=false, right, left, bottom, vocabFilterLabel, 4-color pageNotes ----
    {
      function makeSpy() {
        const texts = [];
        const fillRects = [];
        let nanSeen = false;
        const chk = (...vals) => { for (const v of vals) if (typeof v === 'number' && !Number.isFinite(v)) nanSeen = true; };
        const ctx = {
          font: '20px sans-serif', fillStyle: '#000', strokeStyle: '#000',
          lineWidth: 1, globalAlpha: 1, textAlign: 'left', textBaseline: 'top',
          shadowColor: '', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
          save() {}, restore() {}, beginPath() {}, closePath() {},
          moveTo(x, y) { chk(x, y); }, lineTo(x, y) { chk(x, y); },
          quadraticCurveTo() {}, bezierCurveTo() {}, arc() {}, arcTo() {}, rect() {}, roundRect() {},
          setLineDash() {}, translate() {}, scale() {}, rotate() {},
          clip() {}, fill() {}, stroke() {},
          fillRect(x, y, w, h) { chk(x, y, w, h); fillRects.push(this.fillStyle); }, strokeRect() {}, clearRect() {},
          measureText(t) { return { width: String(t || '').length * 10 }; },
          fillText(t, x, y) { chk(x, y); texts.push({ text: String(t || ''), x, y }); },
          createLinearGradient() { return { addColorStop() {} }; },
          createRadialGradient() { return { addColorStop() {} }; },
          drawImage() {},
        };
        return { ctx, texts, fillRects, hasNaN: () => nanSeen };
      }
      const theme = { bg: '#f7f8fa', bg2: '#eef1f6', ink: '#141923', sub: '#5c6677', accent: '#2b6cb0', line: '#d8dee9', card: '#ffffff' };
      const baseSettings = { fontScale: 1, bgPattern: 'none', overlayPos: { x: 0, y: 0 }, podcastPrefs: { bilingualOrder: 'original-top', showVocabPanel: true, vocabPanelPosition: 'right' } };
      const sampleVocab = [
        { word: 'deviate', phonetic: '/ˈdiːvieɪt/', meaning: 'v. 偏离', forms: ['deviate', 'deviated'] },
        { word: 'resilience', phonetic: '/rɪˈzɪliəns/', meaning: 'n. 韧性', forms: ['resilience'] },
      ];
      const sampleNotes = [
        { id: 'n1', word: 'deviate', wordKey: 'deviate', pageIndex: 1, note: '偏离重点', color: 'amber' },
        { id: 'n2', word: 'resilience', wordKey: 'resilience', pageIndex: 1, note: '高频雅思词', color: 'blue' },
        { id: 'n3', word: 'harbor', wordKey: 'harbor', pageIndex: 1, note: '海港', color: 'green' },
        { id: 'n4', word: 'ephemeral', wordKey: 'ephemeral', pageIndex: 1, note: '短暂的', color: 'pink' },
      ];
      const baseNovel = {
        title: 'Chronicles', chapterTitle: 'Ch 2', pageIndex: 1, totalPages: 3,
        displayMode: 'original', targetLang: 'zh', bilingualOrder: 'original-top',
        paragraphs: ['They deviated near the harbor with resilience and ephemeral calm.'],
        translatedParagraphs: [],
        vocabLibraryLabel: '雅思',
        vocabFilterLabel: '正在记忆 · 过滤基础词',
        vocabMatches: sampleVocab,
        pageNotes: sampleNotes,
      };

      // right
      const spyR = makeSpy();
      Render.draw(spyR.ctx, { page: 'novel', width: 1920, height: 1080, theme, settings: baseSettings, novel: Object.assign({}, baseNovel, { showVocabPanel: true, vocabPanelPosition: 'right' }) });
      assert.strictEqual(spyR.hasNaN(), false);
      const rHead = spyR.texts.find(t => t.text.includes('词书实时捕捉'));
      assert.ok(rHead && rHead.x > 1920 * 0.55, `novel right vocab panel expected on right half, got x=${rHead && rHead.x}`);
      assert.ok(spyR.texts.some(t => t.text.includes('正在记忆')), 'vocabFilterLabel must render in novel panel');
      assert.ok(spyR.texts.some(t => t.text.includes('本页标注') && t.text.includes('4')), 'pageNotes footer summary must render');
      assert.ok(spyR.fillRects.includes('#f59e0b') && spyR.fillRects.includes('#3b82f6') && spyR.fillRects.includes('#10b981') && spyR.fillRects.includes('#ec4899'), 'all 4 note highlight colors must render underlines');

      // left
      const spyL = makeSpy();
      Render.draw(spyL.ctx, { page: 'novel', width: 1920, height: 1080, theme, settings: baseSettings, novel: Object.assign({}, baseNovel, { showVocabPanel: true, vocabPanelPosition: 'left' }) });
      assert.strictEqual(spyL.hasNaN(), false);
      const lHead = spyL.texts.find(t => t.text.includes('词书实时捕捉'));
      assert.ok(lHead && lHead.x < 1920 * 0.35, `novel left vocab panel expected on left half, got x=${lHead && lHead.x}`);

      // bottom
      const spyB = makeSpy();
      Render.draw(spyB.ctx, { page: 'novel', width: 1920, height: 1080, theme, settings: baseSettings, novel: Object.assign({}, baseNovel, { showVocabPanel: true, vocabPanelPosition: 'bottom' }) });
      assert.strictEqual(spyB.hasNaN(), false);
      const bHead = spyB.texts.find(t => t.text.includes('词书实时捕捉'));
      assert.ok(bHead && bHead.y > 1080 * 0.55, `novel bottom vocab strip expected in lower half, got y=${bHead && bHead.y}`);

      // showVocabPanel = false
      const spyOff = makeSpy();
      Render.draw(spyOff.ctx, { page: 'novel', width: 1920, height: 1080, theme, settings: baseSettings, novel: Object.assign({}, baseNovel, { showVocabPanel: false }) });
      assert.strictEqual(spyOff.hasNaN(), false);
      assert.strictEqual(spyOff.texts.some(t => t.text.includes('词书实时捕捉')), false, 'hidden novel vocab panel must not render');
    }

    // ---- 4. companion.js novel vocab preservation + disk pageNotes on browser-less turn + SSE ----
    // Reset disk novel back to pageIndex=0 (note on page 1 is pink `deviate`)
    const resetDoc = store.get(doc.id);
    resetDoc.pageIndex = 0;
    store.save(resetDoc);

    const compPort = await freePort();
    const compBase = `http://127.0.0.1:${compPort}`;
    compChild = spawn(process.execPath, [path.join(__dirname, '..', 'companion.js')], {
      cwd: path.join(__dirname, '..'),
      stdio: 'ignore',
      env: Object.assign({}, process.env, {
        WORDPAPER_TEST_MODE: '1',
        WORDPAPER_PORT: String(compPort),
        WORDPAPER_DATA_DIR: tmpData,
        WORDPAPER_COMPANION_DATA_DIR: tmpData,
        WORDPAPER_STATE_PATH: path.join(tmpData, 'state.json'),
        WORDPAPER_CONFIG_PATH: path.join(tmpData, 'config.json'),
        WORDPAPER_CUSTOM_WORDS_PATH: path.join(tmpData, 'custom-words.json'),
      }),
    });
    let compReady = false;
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(`${compBase}/status.json`); if (r.ok) { compReady = true; break; } } catch {}
      await new Promise(r => setTimeout(r, 120));
    }
    assert.strictEqual(compReady, true, 'v2.7.9 companion server failed to start');

    const filteredOnly = [{ word: 'deviate', phonetic: '/ˈdiːvieɪt/', meaning: 'v. 偏离', forms: ['deviate', 'deviated'] }];
    await fetch(`${compBase}/desktop-live-podcast.php`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-WordPaper-Local': '1' },
      body: JSON.stringify({
        active: true, channel: 'novel', desktopWallpaper: true,
        novelData: {
          id: doc.id, title: doc.title, chapterTitle: 'Ch 1', pageIndex: 0, totalPages: doc.pages.length,
          paragraphs: doc.pages[0].paragraphs, translatedParagraphs: [], displayMode: 'original',
          vocabMatches: filteredOnly, vocabLibraryLabel: '雅思',
          showVocabPanel: true, vocabPanelPosition: 'left', vocabFilterLabel: '正在记忆 · 过滤基础词',
          pageNotes: [],
        },
      }),
    }).then(r => r.json());

    const sseEvents = [];
    const sseReq = http.get(`${compBase}/desktop-live-events`, (res) => {
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let sep;
        while ((sep = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, sep); buf = buf.slice(sep + 2);
          const evLine = block.split('\n').find(l => l.startsWith('event:'));
          const dataLine = block.split('\n').find(l => l.startsWith('data:'));
          if (evLine && dataLine) {
            try { sseEvents.push({ event: evLine.slice(6).trim(), data: JSON.parse(dataLine.slice(5).trim()) }); } catch {}
          }
        }
      });
    });
    await new Promise(r => setTimeout(r, 120));

    // Browser-less desktop page turn to Page 1
    const turnResp = await fetch(`${compBase}/pet-novel-page.php?dir=1`, { method: 'POST', headers: { 'X-WordPaper-Local': '1' } }).then(r => r.json());
    assert.strictEqual(turnResp.ok, true);
    assert.strictEqual(turnResp.pageIndex, 1);
    await new Promise(r => setTimeout(r, 80));
    sseReq.destroy();

    const liveJson = await fetch(`${compBase}/desktop-live-podcast.json?ver=0&cver=0`).then(r => r.json());
    assert.strictEqual(liveJson.novelData.pageIndex, 1);
    assert.strictEqual(liveJson.novelData.vocabMatches.length, 1, 'browser-less turn must preserve user filtered vocabMatches');
    assert.strictEqual(liveJson.novelData.vocabMatches[0].word, 'deviate');
    assert.strictEqual(liveJson.novelData.showVocabPanel, true);
    assert.strictEqual(liveJson.novelData.vocabPanelPosition, 'left');
    assert.strictEqual(liveJson.novelData.vocabFilterLabel, '正在记忆 · 过滤基础词');
    assert.strictEqual(liveJson.novelData.pageNotes.length, 1, 'browser-less turn must load Page 1 disk pageNotes');
    assert.strictEqual(liveJson.novelData.pageNotes[0].color, 'pink');
    assert.ok(sseEvents.some(e => e.event === 'live' && e.data.showVocabPanel === true && e.data.vocabPanelPosition === 'left' && e.data.vocabFilterLabel === '正在记忆 · 过滤基础词'), 'SSE live must carry novel vocab panel prefs');

    // ---- 5. desktop-live-wallpaper.html VM: #nov-main-grid pos-right/left/bottom/no-vocab, filter tag, .note-hl & #nov-page-notes ----
    {
      const { js: liveJs } = readDesktopLiveWallpaperAssets();
      const scriptMatch = [null, liveJs];
      new vm.Script(scriptMatch[1]);
      const els = new Map();
      function makeEl(id) {
        const classes = new Set();
        let inner = '';
        const el = {
          id, hidden: false, textContent: '',
          style: { setProperty() {}, backgroundImage: '', opacity: '', width: '' },
          dataset: {}, offsetWidth: 100, src: '', complete: true, naturalWidth: 10,
          get innerHTML() { return inner; },
          set innerHTML(v) { inner = String(v || ''); },
          classList: {
            add(...cs) { cs.forEach(c => classes.add(c)); },
            remove(...cs) { cs.forEach(c => classes.delete(c)); },
            toggle(c, v) { if (v === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); } else if (v) classes.add(c); else classes.delete(c); },
            contains(c) { return classes.has(c); },
          },
          querySelectorAll: () => [], querySelector: () => null,
          addEventListener() {}, removeAttribute() {}, setAttribute() {},
        };
        els.set(id, el);
        return el;
      }
      [
        'view-podcast', 'view-novel', 'view-words', 'view-canvas', 'canvas-frame-a', 'canvas-frame-b',
        'canvas-img-a', 'canvas-img-b', 'nov-main-grid', 'nov-vocab-panel', 'nov-vocab-list',
        'nov-vocab-badge', 'nov-vocab-filter-tag', 'nov-page-notes', 'nov-card', 'nov-book-title',
        'nov-chapter', 'nov-page-meta', 'nov-progress-fill', 'nov-translate-pill', 'pod-translate-pill',
        'bg-layer', 'bg-photo', 'bg-pattern', 'bg-scrim',
      ].forEach(makeEl);

      const sseHandlers = {};
      let payload = {
        ok: true, ownerPid: '555', active: true, channel: 'novel',
        contentVer: 1, canvasVer: 0, canvasContentVer: 0,
        vocabLibraryLabel: '雅思', showVocabPanel: true, vocabPanelPosition: 'right',
        vocabFilterLabel: '正在记忆 · 过滤基础词',
        novelData: {
          id: 'nov1', title: 'Chronicles', chapterTitle: 'Ch 2', pageIndex: 1, totalPages: 3,
          displayMode: 'original', targetLang: 'zh', bilingualOrder: 'original-top',
          paragraphs: ['They deviated near the harbor and spoke of 命运.'],
          translatedParagraphs: [],
          vocabLibraryLabel: '雅思', showVocabPanel: true, vocabPanelPosition: 'right',
          vocabFilterLabel: '正在记忆 · 过滤基础词',
          vocabMatches: [
            { word: 'deviate', phonetic: '/ˈdiːvieɪt/', meaning: 'v. 偏离', forms: ['deviate', 'deviated'] },
            { word: 'resilience', phonetic: '/rɪˈzɪliəns/', meaning: 'n. 韧性', forms: ['resilience'] },
          ],
          pageNotes: [
            { id: 'n1', word: 'deviate', wordKey: 'deviate', pageIndex: 1, note: '偏离正轨', color: 'pink' },
            { id: 'n2', word: '命运', wordKey: '命运', pageIndex: 1, note: '核心意象', color: 'blue' },
          ],
        },
      };
      const sandbox = {
        console, Date, Math, JSON, Object, Array, Set, Map, String, Number, Boolean, RegExp, Promise,
        URL, URLSearchParams, encodeURIComponent, decodeURIComponent,
        setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
        requestAnimationFrame: (fn) => fn(),
        fetch: async () => ({ ok: true, json: async () => payload }),
        EventSource: function MockES() { this.addEventListener = (n, fn) => { sseHandlers[n] = fn; }; this.close = () => {}; },
        location: { search: '', origin: 'http://127.0.0.1:17321' },
        document: {
          documentElement: { style: { setProperty() {} } },
          body: makeEl('body'),
          querySelector: (sel) => (sel && sel.startsWith('#') ? (els.get(sel.slice(1)) || makeEl(sel.slice(1))) : null),
          querySelectorAll: () => [], addEventListener() {},
        },
        window: null,
      };
      sandbox.window = sandbox;
      const instrumented = scriptMatch[1].replace(/\}\)\(\);\s*$/, 'window.__testPoll = pollState;\n})();');
      vm.runInNewContext(instrumented, sandbox, { filename: 'desktop-live-wallpaper.html' });
      await new Promise(r => setTimeout(r, 20));
      await sandbox.__testPoll();

      // pos-right + filter tag + .note-hl (inflected deviated + CJK 命运) + #nov-page-notes
      assert.strictEqual(els.get('nov-main-grid').classList.contains('pos-right'), true);
      assert.strictEqual(els.get('nov-main-grid').classList.contains('no-vocab'), false);
      assert.strictEqual(els.get('nov-vocab-panel').hidden, false);
      assert.strictEqual(els.get('nov-vocab-filter-tag').hidden, false);
      assert.strictEqual(els.get('nov-vocab-filter-tag').textContent, '正在记忆 · 过滤基础词');
      assert.ok(els.get('nov-card').innerHTML.includes('note-hl note-pink'), 'inflected deviated must render note-pink highlight');
      assert.ok(els.get('nov-card').innerHTML.includes('note-hl note-blue'), 'CJK 命运 must render note-blue highlight');
      assert.strictEqual(els.get('nov-page-notes').hidden, false);
      assert.ok(els.get('nov-page-notes').innerHTML.includes('偏离正轨'));

      // SSE live switches pos-left -> pos-bottom -> showVocabPanel=false (no-vocab)
      sseHandlers.live({ data: JSON.stringify({ channel: 'novel', showVocabPanel: true, vocabPanelPosition: 'left', vocabFilterLabel: '未背过' }) });
      assert.strictEqual(els.get('nov-main-grid').classList.contains('pos-left'), true);
      assert.strictEqual(els.get('nov-vocab-filter-tag').textContent, '未背过');

      sseHandlers.live({ data: JSON.stringify({ channel: 'novel', showVocabPanel: true, vocabPanelPosition: 'bottom' }) });
      assert.strictEqual(els.get('nov-main-grid').classList.contains('pos-bottom'), true);

      sseHandlers.live({ data: JSON.stringify({ channel: 'novel', showVocabPanel: false }) });
      assert.strictEqual(els.get('nov-vocab-panel').hidden, true);
      assert.strictEqual(els.get('nov-main-grid').classList.contains('no-vocab'), true);
    }
  } finally {
    if (compChild) { try { compChild.kill('SIGTERM'); } catch {} await new Promise(r => setTimeout(r, 150)); }
    if (routeSrv) await new Promise(r => routeSrv.close(r));
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
}


function testV2710NovelDenseBilingualAutoFit() {
  const vm = require('vm');
  const Render = require('../js/render');

  // Exact Page 30 dense bilingual fixture: [8, 57, 100] CJK + [35, 243, 413] EN = 856 chars, fontScale 1.3
  const p1Orig = '红岸基地档案解密';
  const p2Orig = '深夜的雷达峰笼罩在寒风与浓雾之中，值班工程师盯着示波器上微弱却极具规律的脉冲波形，反复核对每一组频率参数与方位数据。';
  const p3Orig = '经过长达三个小时的交叉校验与噪声剥离，系统终于确认这并非来自大气电离层的偶然干扰，也不是轨道卫星的常规回波，而是一段跨越浩瀚星海、携带着清晰自译码结构的定向信息流，在寂静的凌晨改写了人类对宇宙的认知边界。';
  const p1Trans = 'Declassified Archive of Red Coast Base';
  const p2Trans = 'Late at night Radar Peak stood wrapped in bitter wind and dense fog as the duty engineer stared at the faint yet remarkably regular pulse train across the oscilloscope, cross-checking every frequency reading and azimuth coordinate with care.';
  const p3Trans = 'After three exhaustive hours of cross-validation and spectral noise subtraction, the array finally confirmed that this was neither transient ionospheric interference nor a routine orbital reflection, but a directed interstellar transmission bearing a crisp self-decoding architecture that quietly crossed the silent dark between stars and forever redrew the horizon of human civilization before the final sentinel ENDTOKEN.';
  const origParas = [p1Orig, p2Orig, p3Orig];
  const transParas = [p1Trans, p2Trans, p3Trans];

  const theme = { bg: '#f7f8fa', bg2: '#eef1f6', ink: '#141923', sub: '#5c6677', accent: '#2b6cb0', line: '#d8dee9', card: '#ffffff' };
  const sampleVocab = [
    { word: 'transient', phonetic: '/ˈtrænziənt/', meaning: 'adj. 短暂的', forms: ['transient'] },
    { word: 'architecture', phonetic: '/ˈɑːkɪtektʃə/', meaning: 'n. 架构', forms: ['architecture'] },
    { word: 'horizon', phonetic: '/həˈraɪzn/', meaning: 'n. 地平线', forms: ['horizon'] },
  ];
  const sampleNotes = [
    { id: 'nt1', word: 'transient', wordKey: 'transient', pageIndex: 29, note: '短暂的干扰', color: 'amber' },
    { id: 'nt2', word: 'horizon', wordKey: 'horizon', pageIndex: 29, note: '认知边界', color: 'blue' },
  ];

  // Realistic pixel width estimator that respects current ctx.font size (CJK ~1.0*fs, Latin ~0.56*fs)
  function makeFontAwareSpy() {
    const texts = [];
    let nanSeen = false;
    const chk = (...vals) => { for (const v of vals) if (typeof v === 'number' && !Number.isFinite(v)) nanSeen = true; };
    const ctx = {
      font: '20px sans-serif', fillStyle: '#000', strokeStyle: '#000',
      lineWidth: 1, globalAlpha: 1, textAlign: 'left', textBaseline: 'top',
      shadowColor: '', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
      save() {}, restore() {}, beginPath() {}, closePath() {},
      moveTo(x, y) { chk(x, y); }, lineTo(x, y) { chk(x, y); },
      quadraticCurveTo() {}, bezierCurveTo() {}, arc() {}, arcTo() {}, rect() {}, roundRect() {},
      setLineDash() {}, translate() {}, scale() {}, rotate() {},
      clip() {}, fill() {}, stroke() {}, fillRect(x, y, w, h) { chk(x, y, w, h); }, strokeRect() {}, clearRect() {},
      measureText(str) {
        const m = /(\d+(?:\.\d+)?)px/.exec(String(this.font || ''));
        const fs = m ? Number(m[1]) : 20;
        let w = 0;
        for (const ch of String(str || '')) {
          w += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? fs * 1.0 : fs * 0.56;
        }
        return { width: w };
      },
      fillText(t, x, y) { chk(x, y); texts.push({ text: String(t || ''), x, y }); },
      createLinearGradient() { return { addColorStop() {} }; },
      createRadialGradient() { return { addColorStop() {} }; },
      drawImage() {},
    };
    return { ctx, texts, hasNaN: () => nanSeen };
  }

  for (const [W, H] of [[3840, 2160], [1920, 1080]]) {
    for (const [showVocabPanel, pos] of [[false, 'right'], [true, 'right'], [true, 'left'], [true, 'bottom']]) {
      for (const withNotes of [false, true]) {
        for (const order of ['original-top', 'target-top']) {
          const spy = makeFontAwareSpy();
          Render.draw(spy.ctx, {
            page: 'novel', width: W, height: H, theme,
            settings: {
              fontScale: 1.3, bgPattern: 'none', overlayPos: { x: 0, y: 0 },
              podcastPrefs: { bilingualOrder: order, showVocabPanel, vocabPanelPosition: pos },
            },
            novel: {
              title: 'Three-Body Problem', chapterTitle: 'Ch 30', pageIndex: 29, totalPages: 120,
              displayMode: 'bilingual', targetLang: 'en', bilingualOrder: order,
              paragraphs: origParas, translatedParagraphs: transParas,
              showVocabPanel, vocabPanelPosition: pos,
              vocabLibraryLabel: '雅思', vocabFilterLabel: '正在记忆',
              vocabMatches: sampleVocab,
              pageNotes: withNotes ? sampleNotes : [],
            },
          });
          const label = `${W}x${H} vocab=${showVocabPanel ? pos : 'off'} notes=${withNotes} order=${order}`;
          assert.strictEqual(spy.hasNaN(), false, `${label}: NaN coordinate emitted`);
          const joined = spy.texts.map(t => t.text).join('');
          assert.ok(joined.includes('红岸基地档案解密'), `${label}: missing p1 original`);
          assert.ok(joined.includes('改写了人类对宇宙的认知边界'), `${label}: p3 original clipped`);
          assert.ok(joined.includes('Declassified'), `${label}: missing p1 translation`);
          assert.ok(joined.includes('ENDTOKEN'), `${label}: p3 translation bottom line clipped!`);
        }
      }
    }
  }

  // desktop-live-wallpaper.html: syntax, CSS vars, no slice(0,6) cap, fitNovelCard binary-search & auto-overflow fallback
  const { css: liveCss, js: liveJs } = readDesktopLiveWallpaperAssets();
  const scriptMatch = [null, liveJs];
  new vm.Script(scriptMatch[1]);
  assert.ok(liveJs.includes('function fitNovelCard()'), 'fitNovelCard() must exist');
  assert.ok(liveCss.includes('--nov-main-fs') && liveCss.includes('--nov-sub-fs') && liveCss.includes('--nov-pad-y'), 'CSS variable typography must drive .novel-card');
  assert.strictEqual(liveJs.includes('paras.slice(0, 6)'), false, 'arbitrary paras.slice(0, 6) cap must be removed');

  // Verify fitNovelCard() binary-search convergence and extreme overflowY='auto' fallback in VM
  const props = new Map();
  let extremeMode = false;
  const mockCard = {
    id: 'nov-card', hidden: false, innerHTML: '', textContent: '', offsetWidth: 800,
    style: {
      overflowY: 'hidden',
      setProperty(k, v) { props.set(k, v); },
    },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    clientHeight: 500,
    get scrollHeight() {
      const fs = parseFloat(props.get('--nov-main-fs')) || 28;
      if (extremeMode) return Math.round(fs * 90);
      // Overflows at default ~33.8px (845 > 500), fits once scaled down to <= 20px!
      return Math.round(fs * 25);
    },
  };
  const els = new Map([['nov-card', mockCard]]);
  function getEl(id) {
    if (els.has(id)) return els.get(id);
    const cls = new Set();
    const el = {
      id, hidden: false, innerHTML: '', textContent: '', offsetWidth: 100,
      style: { setProperty() {}, width: '', display: '' },
      classList: {
        add(...cs) { cs.forEach(c => cls.add(c)); },
        remove(...cs) { cs.forEach(c => cls.delete(c)); },
        toggle(c, v) { if (v) cls.add(c); else cls.delete(c); },
        contains: (c) => cls.has(c),
      },
      querySelectorAll: () => [], querySelector: () => null, addEventListener() {}, removeAttribute() {},
    };
    els.set(id, el);
    return el;
  }
  const sb = {
    console, Date, Math, JSON, Object, Array, Set, Map, String, Number, Boolean, RegExp, Promise,
    URL, URLSearchParams, encodeURIComponent, decodeURIComponent, innerWidth: 1800, innerHeight: 1169,
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    requestAnimationFrame: (fn) => fn(),
    fetch: async () => ({ ok: false }),
    EventSource: function () { this.addEventListener = () => {}; this.close = () => {}; },
    addEventListener() {},
    location: { search: '', origin: 'http://127.0.0.1:17321' },
    document: {
      documentElement: { style: { setProperty() {} } },
      body: getEl('body'),
      querySelector: (sel) => (sel && sel.startsWith('#') ? getEl(sel.slice(1)) : null),
      querySelectorAll: () => [], addEventListener() {},
    },
    window: null,
  };
  sb.window = sb;
  const instr = scriptMatch[1].replace(/\}\)\(\);\s*$/, 'window.__fitNovelCard = fitNovelCard; window.__state = state;\n})();');
  vm.runInNewContext(instr, sb, { filename: 'desktop-live-wallpaper.html' });
  sb.__state.fontScale = 1.3;
  sb.__state.novelData = { displayMode: 'bilingual', translatedParagraphs: transParas };

  // Dense page: binary search shrinks font so scrollHeight <= clientHeight with overflowY='hidden'
  sb.__fitNovelCard();
  assert.ok(mockCard.scrollHeight <= mockCard.clientHeight, `expected binary search to fit (${mockCard.scrollHeight} <= ${mockCard.clientHeight})`);
  assert.strictEqual(mockCard.style.overflowY, 'hidden');
  assert.ok(parseFloat(props.get('--nov-main-fs')) >= 18 && parseFloat(props.get('--nov-main-fs')) <= 20.1, `expected optimal fitted font size ~20px, got ${props.get('--nov-main-fs')}`);

  // Extreme un-fittable page: falls back to overflowY='auto' instead of silently clipping
  extremeMode = true;
  sb.__fitNovelCard();
  assert.strictEqual(mockCard.style.overflowY, 'auto', 'extreme overflowing page must fall back to overflow-y: auto');
}


async function testMediaSecurityAndCacheRegressions() {
  const http = require('http');
  const { createMediaRoutes } = require('../lib/media/media-routes');
  const shazamAligner = require('../lib/media/shazam-aligner');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-media-sec-'));
  const dataDir = path.join(tmpDir, 'data');
  const fakeAppleRoot = path.join(tmpDir, 'apple-podcasts');
  const outsideDir = path.join(tmpDir, 'outside');
  fs.mkdirSync(path.join(fakeAppleRoot, 'Library', 'Cache'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'media', 'novels'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'media', 'podcasts', 'audio'), { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const outsideSecret = path.join(outsideDir, 'secret.txt');
  const outsideFakeAudio = path.join(outsideDir, 'secret.mp3');
  const outsideFakeTtml = path.join(outsideDir, 'secret.ttml');
  fs.writeFileSync(outsideSecret, 'TOP_SECRET_LINE_1\n\nTOP_SECRET_LINE_2');
  fs.writeFileSync(outsideFakeAudio, Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x01, 0x02]));
  fs.writeFileSync(outsideFakeTtml, '<tt><body><div><p begin="0.0s" end="1.0s">secret</p></div></body></tt>');

  const allowedNovelTxt = path.join(dataDir, 'media', 'novels', 'allowed.txt');
  fs.writeFileSync(allowedNovelTxt, 'Chapter 1\n\nHello allowed novel content for security test.');
  const allowedAudio = path.join(fakeAppleRoot, 'Library', 'Cache', 'ep.mp3');
  fs.writeFileSync(allowedAudio, Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x11, 0x22]));
  const allowedTtml = path.join(fakeAppleRoot, 'Library', 'Cache', 'ep.ttml');
  fs.writeFileSync(allowedTtml, '<tt><body><div><p begin="0.0s" end="1.5s">Allowed line</p></div></body></tt>');

  // Symlink inside managed dir pointing outside must be rejected after realpathSync
  const escapeNovelLink = path.join(dataDir, 'media', 'novels', 'escape.txt');
  const escapeAudioLink = path.join(fakeAppleRoot, 'Library', 'Cache', 'escape.mp3');
  fs.symlinkSync(outsideSecret, escapeNovelLink);
  fs.symlinkSync(outsideFakeAudio, escapeAudioLink);

  const prevAppleRoot = process.env.WORDPAPER_APPLE_PODCASTS_ROOT;
  process.env.WORDPAPER_APPLE_PODCASTS_ROOT = fakeAppleRoot;

  let localSrv, publicSrv, localMockSrv;
  try {
    const readBody = (req, limit) => new Promise((resolve, reject) => {
      const chunks = [];
      let sz = 0;
      req.on('data', c => { sz += c.length; if (limit && sz > limit) reject(Object.assign(new Error('too large'), { status: 413 })); else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
    const json = (res, code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };
    const makeSrv = (mode) => {
      const handleMedia = createMediaRoutes({
        dataDir,
        storage: null,
        upstream: null,
        mirroring: () => false,
        mode,
        isSameMachineRequest: () => true,
        requestSession: (req) => req.headers.cookie === 'wp_session=valid'
          ? { user: { id: 42, username: 'secuser' }, csrfToken: 'csrf-ok' }
          : null,
        requireCsrf: (req, res, session) => {
          if (req.headers['x-csrf-token'] === session.csrfToken) return true;
          json(res, 403, { error: 'CSRF 校验失败' });
          return false;
        },
        readBody,
        json,
      });
      return http.createServer((req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1');
        handleMedia(req, res, u.pathname);
      });
    };

    localSrv = makeSrv('local');
    publicSrv = makeSrv('public');
    localMockSrv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('INTERNAL_SECRET_BODY');
    });
    await new Promise(r => localSrv.listen(0, '127.0.0.1', r));
    await new Promise(r => publicSrv.listen(0, '127.0.0.1', r));
    await new Promise(r => localMockSrv.listen(0, '127.0.0.1', r));

    const localBase = `http://127.0.0.1:${localSrv.address().port}`;
    const publicBase = `http://127.0.0.1:${publicSrv.address().port}`;
    const mockUrl = `http://127.0.0.1:${localMockSrv.address().port}/meta.mp3`;
    const authHeaders = { Cookie: 'wp_session=valid', 'X-CSRF-Token': 'csrf-ok', 'Content-Type': 'application/json' };

    // 1. S3: Unauthenticated GET/POST/DELETE rejected with 401 in both local & public modes
    for (const base of [localBase, publicBase]) {
      assert.strictEqual((await fetch(`${base}/api/media/novels`)).status, 401, `${base} GET /novels without auth must be 401`);
      assert.strictEqual((await fetch(`${base}/api/media/podcasts`)).status, 401, `${base} GET /podcasts without auth must be 401`);
      assert.strictEqual((await fetch(`${base}/api/media/podcasts/apple-now`)).status, 401, `${base} GET /apple-now without auth must be 401`);
      assert.strictEqual((await fetch(`${base}/api/media/lookup`, {
        method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ word: 'test' }),
      })).status, 401, `${base} unauthenticated text/plain POST must be 401`);
    }

    // 2. S3: Authenticated mutation without CSRF -> 403; wrong Content-Type (text/plain) -> 415
    assert.strictEqual((await fetch(`${localBase}/api/media/lookup`, {
      method: 'POST',
      headers: { Cookie: 'wp_session=valid', 'Content-Type': 'application/json' },
      body: JSON.stringify({ word: 'apple' }),
    })).status, 403, 'missing CSRF token must return 403');

    assert.strictEqual((await fetch(`${localBase}/api/media/lookup`, {
      method: 'POST',
      headers: { Cookie: 'wp_session=valid', 'X-CSRF-Token': 'csrf-ok', 'Content-Type': 'text/plain' },
      body: JSON.stringify({ word: 'apple' }),
    })).status, 415, 'text/plain on JSON mutation must return 415');

    // Valid authenticated JSON POST succeeds
    const rLookup = await fetch(`${localBase}/api/media/lookup`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ word: 'apple' }),
    });
    assert.strictEqual(rLookup.status, 200, 'authenticated JSON POST with CSRF must succeed');

    // Upload rejects text/plain (415) and accepts audio/mpeg (200)
    assert.strictEqual((await fetch(`${localBase}/api/media/podcasts/upload?name=clip.mp3`, {
      method: 'POST',
      headers: { Cookie: 'wp_session=valid', 'X-CSRF-Token': 'csrf-ok', 'Content-Type': 'text/plain' },
      body: Buffer.from([0xff, 0xfb, 0x90, 0x00]),
    })).status, 415, 'upload with text/plain must return 415');

    const rUpload = await fetch(`${localBase}/api/media/podcasts/upload?name=clip.mp3`, {
      method: 'POST',
      headers: { Cookie: 'wp_session=valid', 'X-CSRF-Token': 'csrf-ok', 'Content-Type': 'audio/mpeg' },
      body: Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x01]),
    });
    assert.strictEqual(rUpload.status, 200, 'upload with audio/mpeg + CSRF must succeed');
    const uploadedPod = (await rUpload.json()).podcast;
    assert.strictEqual((await fetch(`${localBase}/api/media/podcasts/${uploadedPod.id}/audio`, {
      headers: { Cookie: 'wp_session=valid' },
    })).status, 200, 'streaming uploaded owned audio must succeed');

    // 3. SSRF: private, loopback, metadata, internal, file:// rejected on fetch-url, podcasts/import, audio proxy, and shazam-aligner
    for (const badUrl of [
      mockUrl,
      'http://169.254.169.254/latest/meta-data/iam/security-credentials/.mp3',
      'http://10.0.0.1/internal.mp3',
      'http://localhost:8772/healthz',
      'http://metadata.google.internal/computeMetadata/v1/',
      'file:///etc/passwd',
    ]) {
      const rf = await fetch(`${publicBase}/api/media/podcasts/fetch-url`, {
        method: 'POST', headers: authHeaders, body: JSON.stringify({ url: badUrl }),
      });
      assert.strictEqual(rf.status, 400, `fetch-url must block SSRF URL ${badUrl}, got ${rf.status}`);
      const ri = await fetch(`${publicBase}/api/media/podcasts/import`, {
        method: 'POST', headers: authHeaders, body: JSON.stringify({ audioUrl: badUrl, title: 'ssrf' }),
      });
      assert.strictEqual(ri.status, 400, `podcasts/import audioUrl must block SSRF URL ${badUrl}, got ${ri.status}`);
    }
    // Even if a pre-existing podcast JSON contains a loopback audioUrl, GET /:id/audio blocks it
    const pStore = podcastStoreMod.createPodcastStore(dataDir);
    const tamperedUrlDoc = pStore.importPodcast({ source: 'rss', title: 'Tampered URL', audioUrl: mockUrl });
    const rProxyBlock = await fetch(`${publicBase}/api/media/podcasts/${tamperedUrlDoc.id}/audio`, {
      headers: { Cookie: 'wp_session=valid' },
    });
    assert.strictEqual(rProxyBlock.status, 400, 'proxyRemoteAudio must block loopback audioUrl');
    assert.ok(!(await rProxyBlock.text()).includes('INTERNAL_SECRET_BODY'));

    // shazam-aligner blocks loopback URL when allowPrivateForTest is false
    shazamAligner._setTestAllowPrivate(false);
    await assert.rejects(() => shazamAligner.ensurePinnedAudio('pod_ssrf', mockUrl), (err) => err && (err.code === 'private_endpoint' || /私有网络|private/i.test(err.message)));

    // 4. Local path allowlist: local blocks outside & symlink escapes, allows managed dirs; public blocks ALL local paths (incl. ttmlPath)
    assert.strictEqual((await fetch(`${localBase}/api/media/novels/import`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ filePath: outsideSecret }),
    })).status, 403, 'local novel import outside managed dirs must be 403');
    assert.strictEqual((await fetch(`${localBase}/api/media/novels/import`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ filePath: escapeNovelLink }),
    })).status, 403, 'local novel symlink escape must be 403');
    assert.strictEqual((await fetch(`${localBase}/api/media/novels/import`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ filePath: allowedNovelTxt }),
    })).status, 200, 'local novel inside dataDir/media must be allowed');

    assert.strictEqual((await fetch(`${localBase}/api/media/podcasts/import`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ audioPath: outsideFakeAudio }),
    })).status, 403, 'local podcast audioPath outside managed dirs must be 403');
    assert.strictEqual((await fetch(`${localBase}/api/media/podcasts/import`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ audioPath: escapeAudioLink }),
    })).status, 403, 'local podcast audioPath symlink escape must be 403');
    assert.strictEqual((await fetch(`${localBase}/api/media/podcasts/import`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ ttmlPath: outsideFakeTtml }),
    })).status, 403, 'local podcast ttmlPath outside managed dirs must be 403');

    const rPodOk = await fetch(`${localBase}/api/media/podcasts/import`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ audioPath: allowedAudio, ttmlPath: allowedTtml }),
    });
    assert.strictEqual(rPodOk.status, 200, 'local podcast inside Apple Podcasts root must be allowed');
    const okPod = (await rPodOk.json()).podcast;
    assert.strictEqual((await fetch(`${localBase}/api/media/podcasts/${okPod.id}/audio`, {
      headers: { Cookie: 'wp_session=valid' },
    })).status, 200, 'streaming audio inside Apple Podcasts root must be allowed');

    // Pre-existing tampered doc.audioPath pointing outside allowed roots must be blocked at read time
    const tamperedPathDoc = pStore.importPodcast({ source: 'local', title: 'Tampered Path', audioPath: outsideFakeAudio });
    assert.strictEqual((await fetch(`${localBase}/api/media/podcasts/${tamperedPathDoc.id}/audio`, {
      headers: { Cookie: 'wp_session=valid' },
    })).status, 403, 'GET /:id/audio must block tampered audioPath outside managed dirs');

    // Public mode blocks ALL local paths including body.ttmlPath
    assert.strictEqual((await fetch(`${publicBase}/api/media/novels/import`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ filePath: allowedNovelTxt }),
    })).status, 403, 'public novel import with filePath must be 403');
    assert.strictEqual((await fetch(`${publicBase}/api/media/podcasts/import`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ audioPath: allowedAudio }),
    })).status, 403, 'public podcast import with audioPath must be 403');
    assert.strictEqual((await fetch(`${publicBase}/api/media/podcasts/import`, {
      method: 'POST', headers: authHeaders, body: JSON.stringify({ ttmlPath: allowedTtml }),
    })).status, 403, 'public podcast import with ttmlPath must be 403');

    // 5. apple-now TTL cache + coalescing + podcasts.list() mtime cache
    let probeCount = 0;
    podcastStoreMod.setAppleRuntimeHandlersForTest({
      probe: () => { probeCount++; return { appRunning: false, playing: false }; },
    });
    await Promise.all([
      fetch(`${localBase}/api/media/podcasts/apple-now`, { headers: { Cookie: 'wp_session=valid' } }),
      fetch(`${localBase}/api/media/podcasts/apple-now`, { headers: { Cookie: 'wp_session=valid' } }),
      fetch(`${localBase}/api/media/podcasts/apple-now`, { headers: { Cookie: 'wp_session=valid' } }),
    ]);
    assert.strictEqual(probeCount, 1, `concurrent apple-now must coalesce to 1 probe, got ${probeCount}`);
    await fetch(`${localBase}/api/media/podcasts/apple-now`, { headers: { Cookie: 'wp_session=valid' } });
    assert.strictEqual(probeCount, 1, `subsequent apple-now within TTL must hit cache, got ${probeCount}`);

    // podcasts.list() mtime cache: second call does not re-read unchanged JSON, and save/remove invalidates immediately
    const list1 = pStore.list();
    const list2 = pStore.list();
    assert.strictEqual(list1.length, list2.length);
    assert.strictEqual(list1[0], list2[0], 'podcasts.list() must return cached summary reference for unchanged files');
    const updatedDoc = pStore.get(okPod.id);
    updatedDoc.title = 'Updated Cache Title';
    pStore.save(updatedDoc);
    const list3 = pStore.list();
    assert.strictEqual(list3.find(x => x.id === okPod.id).title, 'Updated Cache Title', 'save() must invalidate list() cache');
    assert.strictEqual(pStore.remove(okPod.id), true);
    assert.strictEqual(pStore.list().some(x => x.id === okPod.id), false, 'remove() must invalidate list() cache');

    // 6. Frontend js/media-*.js checks: pollAppleNow skips when non-podcast OR hidden, pet-subtitle.php uses csrfHeaders(true)
    const mcSrc = readAllMediaChannelsSource();
    assert.ok(mcSrc.includes("S.activeChannel !== 'podcast' || document.hidden"), 'pollAppleNow must skip when non-podcast OR hidden');
    assert.ok(!/fetch\('pet-subtitle\.php',\s*\{\s*method:\s*'POST',\s*headers:\s*\{\s*'Content-Type'/.test(mcSrc), 'pet-subtitle.php must use csrfHeaders(true)');
  } finally {
    podcastStoreMod.setAppleRuntimeHandlersForTest({});
    shazamAligner._setTestAllowPrivate(false);
    if (prevAppleRoot === undefined) delete process.env.WORDPAPER_APPLE_PODCASTS_ROOT;
    else process.env.WORDPAPER_APPLE_PODCASTS_ROOT = prevAppleRoot;
    if (localSrv) await new Promise(r => localSrv.close(r));
    if (publicSrv) await new Promise(r => publicSrv.close(r));
    if (localMockSrv) await new Promise(r => localMockSrv.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}


async function testWave2MediaPerfAndEmojiRegressions() {
  const shazamAligner = require('../lib/media/shazam-aligner');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-w2-media-perf-'));
  try {
    // 1. NovelStore: LRU cap <= 3 + lightweight .progress.json sidecar + cross-instance sync + cleanup
    const storeA = novelStoreMod.createNovelStore(tmpDir);
    const storeB = novelStoreMod.createNovelStore(tmpDir);
    const created = [];
    for (let i = 0; i < 5; i++) {
      const longText = Array.from({ length: 12 }, (_, p) => `Chapter ${p + 1}\nBook ${i + 1} paragraph ${p + 1} with abundant vocabulary and substantial literary text for pagination testing.`).join('\n\n');
      const doc = storeA.importNovel({ title: `Book ${i + 1}`, author: 'Tester', format: 'txt', content: longText });
      created.push(doc);
    }
    created.forEach(d => storeA.get(d.id));
    assert.ok(storeA.cacheSize() <= 3, `novel docCache must be bounded <= 3, got ${storeA.cacheSize()}`);

    const first = created[0];
    const mainPath = path.join(tmpDir, 'media', 'novels', `${first.id}.json`);
    const sidecarPath = path.join(tmpDir, 'media', 'novels', `${first.id}.progress.json`);
    const statBefore = fs.statSync(mainPath);

    // Ensure measurable clock gap before turnPage
    await new Promise(r => setTimeout(r, 20));
    const turned1 = storeA.turnPage(first.id, 1);
    assert.strictEqual(turned1.doc.pageIndex, 1);
    assert.ok(fs.existsSync(sidecarPath), 'turnPage must write lightweight .progress.json sidecar');
    assert.ok(fs.statSync(sidecarPath).size < 512, 'sidecar progress file must be tiny');
    const statAfterTurn = fs.statSync(mainPath);
    assert.strictEqual(statAfterTurn.mtimeMs, statBefore.mtimeMs, 'turnPage must NOT rewrite full main novel JSON');
    assert.strictEqual(statAfterTurn.ino, statBefore.ino, 'turnPage must NOT replace main novel JSON inode');

    // Cross-process / second store instance picks up sidecar progress
    assert.strictEqual(storeB.get(first.id).pageIndex, 1, 'storeB.get must merge sidecar progress');
    await new Promise(r => setTimeout(r, 20));
    storeB.turnPage(first.id, 1);
    assert.strictEqual(storeA.get(first.id).pageIndex, 2, 'storeA.get must detect external sidecar progress update');
    const listed = storeA.list();
    assert.strictEqual(listed.length, 5, 'list() must ignore .progress.json sidecar files');
    assert.strictEqual(listed.find(x => x.id === first.id).pageIndex, 2, 'list() must reflect sidecar pageIndex');

    // Full save() consolidates progress into main JSON and cleans up sidecar
    const fullDoc = storeA.get(first.id);
    fullDoc.title = 'Book 1 Consolidated';
    storeA.save(fullDoc);
    assert.strictEqual(fs.existsSync(sidecarPath), false, 'full save() must remove stale .progress.json sidecar');
    assert.strictEqual(storeB.get(first.id).pageIndex, 2);

    // remove() cleans up both main JSON and sidecar
    storeA.turnPage(first.id, -1);
    assert.strictEqual(fs.existsSync(sidecarPath), true);
    assert.strictEqual(storeA.remove(first.id), true);
    assert.strictEqual(fs.existsSync(mainPath), false);
    assert.strictEqual(fs.existsSync(sidecarPath), false, 'remove() must also delete .progress.json sidecar');

    // 2. VocabMatcher: cached library Map index reused in O(1)
    const idx1 = vocabMatcher.getLibraryIndex('ielts');
    const idx2 = vocabMatcher.getLibraryIndex('ielts');
    assert.strictEqual(idx1, idx2, 'getLibraryIndex must return cached Map instance');
    assert.ok(idx1 instanceof Map && idx1.size > 100, 'getLibraryIndex must return populated Map');
    const ieltsWords = vocabMatcher.loadLibraryWords('ielts');
    const sampleEntry = ieltsWords.find(w => w && w.word && /^[a-z]{7,}$/i.test(w.word));
    const matched = vocabMatcher.matchVocabulary(`We studied ${sampleEntry.word} thoroughly today.`, ieltsWords);
    assert.ok(matched.matches.some(m => String(m.word).toLowerCase() === sampleEntry.word.toLowerCase()), 'matchVocabulary must match via cached index');
    const hit = vocabMatcher.lookupWordInLibraries(sampleEntry.word, 'ielts');
    assert.ok(hit && hit.word, 'lookupWordInLibraries must still resolve built-in words');

    // 3. ShazamAligner: pinnedAudioMap & adIntervalCache bounded to <= 32
    for (let i = 0; i < 45; i++) {
      shazamAligner.rememberPinnedUrl(`https://example.com/feed-${i}.mp3`, `https://cdn.example.com/pin-${i}.mp3`);
      shazamAligner._recordAdIntervalForTest(`pod-${i}`, { adStart: 10 + i, adEnd: 35 + i, offsetAfter: 0 });
    }
    const stats = shazamAligner._cacheStatsForTest();
    assert.ok(stats.pinned <= 32, `pinnedAudioMap must be capped <= 32, got ${stats.pinned}`);
    assert.ok(stats.adIntervals <= 32, `adIntervalCache must be capped <= 32, got ${stats.adIntervals}`);

    // 4. Frontend js/media-*.js: 4-way classic IIFE split, zero Emojis, icon preservation, delegated podcast cues
    const mcSrc = readAllMediaChannelsSource();
    const orchLines = fs.readFileSync(path.join(__dirname, '..', 'js', 'media-channels.js'), 'utf8').split(/\r?\n/).length;
    assert.ok(orchLines < 500, `js/media-channels.js orchestrator must be < 500 lines, got ${orchLines}`);
    for (const rel of MEDIA_JS_FILES) {
      const partSrc = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
      assert.strictEqual(/^\s*(?:import|export)\s/m.test(partSrc), false, `${rel} must remain classic IIFE (zero ESM)`);
    }
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u2600-\u2712\u2714-\u27BF\u23E9-\u23FA\u2B50\u2B55\u231A-\u231B\uFE0F]/u;
    assert.strictEqual(emojiRe.test(mcSrc), false, 'js/media-*.js must contain zero runtime Emojis');
    assert.ok(mcSrc.includes('function setButtonLabel('), 'setButtonLabel helper must exist to preserve icon buttons');
    assert.ok(mcSrc.includes("setButtonLabel(btn, '暂停预翻译')"), 'pretranslate pause must preserve icon via setButtonLabel');
    assert.ok(mcSrc.includes("setButtonLabel(btn, '退出实时桌面态')"), 'live desktop toggle must preserve icon via setButtonLabel');
    assert.ok(mcSrc.includes("setButtonLabel(btn, '跳过广告')"), 'skip-ad button must preserve icon via setButtonLabel');
    assert.ok(mcSrc.includes('function bindPodcastCueListDelegation('), 'podcast cue list must use container event delegation');
    assert.ok(mcSrc.includes('document.createDocumentFragment()'), 'renderPodcastDeck must batch append via DocumentFragment');
    assert.ok(mcSrc.includes("el.style.contentVisibility = 'auto'"), 'podcast cues must enable content-visibility: auto');
    const podSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'media-podcast.js'), 'utf8');
    const karaFn = podSrc.slice(podSrc.indexOf('function renderKaraokeParagraph('), podSrc.indexOf('function findWordIndex('));
    assert.strictEqual(karaFn.includes('addEventListener'), false, 'renderKaraokeParagraph must not bind per-word listeners');
    const hiFn = podSrc.slice(podSrc.indexOf('function highlightActiveCue('), podSrc.indexOf('function updateLiveDesktopButtonUI('));
    assert.strictEqual(hiFn.includes("$$('.podcast-cue.active'"), false, 'highlightActiveCue must reuse cached activeCueEl');
    const { html: dlwHtml } = readDesktopLiveWallpaperAssets();
    assert.strictEqual(/<style>[\s\S]*<\/style>/.test(dlwHtml), false, 'desktop-live-wallpaper.html must externalize <style>');
    assert.strictEqual(/<script>[\s\S]*<\/script>/.test(dlwHtml), false, 'desktop-live-wallpaper.html must externalize <script>');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

(async () => {
  testVocabMatcher();
  testBasicWordFilterAndVocabMatcher();
  testNovelStoreAndPagination();
  testPodcastParsers();
  testTranslatorArrayParser();
  testNovelAndPodcastRenderers();
  testMediaChannelsVocabFilter();
  testPodcastPreviewRendererLayouts();
  assert.ok(['valid', 'unsigned', 'unknown'].includes(podcastStoreMod.checkBundleSignatureState()), 'checkBundleSignatureState must return a valid enum state');
  await testShazamAdSkipAlgorithms();
  await testPodcastAdHttpRoutesAndBackfill();
  await testCompanionAndLiveWallpaperIntegration();
  await testApplePodcastsSeamlessTakeover();
  await testV277BilingualOrderNovelPagingAndPatrick();
  await testV279NovelVocabCaptureAndWordNotes();
  testV2710NovelDenseBilingualAutoFit();
  await testMediaSecurityAndCacheRegressions();
  await testWave2MediaPerfAndEmojiRegressions();
  console.log('✓ test_media_channels passed');
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
