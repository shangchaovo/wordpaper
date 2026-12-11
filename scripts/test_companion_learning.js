#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = http.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)); });
  });
}

async function waitForServer(base) {
  for (let i = 0; i < 60; i++) {
    try { const response = await fetch(base + '/status.json'); if (response.ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('test companion did not start');
}

async function json(base, url, options) {
  const opts = options ? { ...options } : {};
  if (opts.method && opts.method !== 'GET' && opts.method !== 'HEAD') {
    const h = { ...(opts.headers || {}) };
    if (!('Origin' in h) && !('origin' in h) && !('X-WordPaper-Local' in h) && !('x-wordpaper-local' in h)) {
      h['X-WordPaper-Local'] = '1';
    }
    opts.headers = h;
  }
  const response = await fetch(base + url, opts);
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wordpaper-companion-test-'));
  const statePath = path.join(temp, 'state.json');
  const configPath = path.join(temp, 'config.json');
  const customWordsPath = path.join(temp, 'custom-words.json');
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'companion.js')], {
    cwd: path.join(__dirname, '..'), stdio: 'ignore',
    env: Object.assign({}, process.env, {
      WORDPAPER_TEST_MODE: '1', WORDPAPER_PORT: String(port),
      WORDPAPER_COMPANION_DATA_DIR: temp,
      WORDPAPER_STATE_PATH: statePath, WORDPAPER_CONFIG_PATH: configPath, WORDPAPER_CUSTOM_WORDS_PATH: customWordsPath,
    }),
  });
  try {
    await waitForServer(base);
    const sync = await json(base, '/pet-sync.php', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ library: 'jlpt_n5', wordsPerGroup: 5, uiTheme: 'darkliquid', knownWords: [] }),
    });
    assert.equal(sync.status, 200); assert.equal(sync.data.words, 6, 'odd pet counts must fill the final two-column slot');
    assert.equal(sync.data.uiTheme, 'darkliquid');
    assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).uiTheme, 'darkliquid', 'pet theme must persist atomically');
    await json(base, '/pet-render.php?w=320&h=360', { method: 'POST' });

    const stateBefore = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const pageBefore = stateBefore.petDecksByLibrary.jlpt_n5.pages[stateBefore.petDecksByLibrary.jlpt_n5.index];
    const themeOnlyKeys = pageBefore.words.map(word => `${word.word}|${word.meaning}`);
    const themeOnly = await json(base, '/pet-sync.php', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ library: 'jlpt_n5', wordsPerGroup: 5, uiTheme: 'liquid', knownWords: [] }),
    });
    assert.equal(themeOnly.data.uiTheme, 'liquid');
    const afterThemeOnly = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.deepEqual(afterThemeOnly.petDecksByLibrary.jlpt_n5.pages[afterThemeOnly.petDecksByLibrary.jlpt_n5.index].words.map(word => `${word.word}|${word.meaning}`), themeOnlyKeys, 'theme switch must not replace the learning queue');
    const invalidTheme = await json(base, '/pet-sync.php', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ library: 'jlpt_n5', wordsPerGroup: 5, uiTheme: 'neon', knownWords: [] }),
    });
    assert.equal(invalidTheme.data.uiTheme, 'liquid', 'invalid themes must preserve the current pet theme');
    const firstWord = pageBefore.words[0];
    const key = String(firstWord.word || '') + '|' + String(firstWord.meaning || '');
    const getMutation = await fetch(base + `/remember.php?i=0&key=${encodeURIComponent(key)}`);
    assert.equal(getMutation.status, 405, 'GET must never mutate learning state');
    const crossOrigin = await fetch(base + `/remember.php?i=0&key=${encodeURIComponent(key)}`, { method: 'POST', headers: { Origin: 'https://example.com' } });
    assert.equal(crossOrigin.status, 403, 'external origins must not mutate local learning state');

    const learned = await json(base, `/remember.php?i=0&key=${encodeURIComponent(key)}`, { method: 'POST' });
    assert.equal(learned.status, 200); assert.equal(learned.data.visibleWords, 6); assert.equal(learned.data.refilled, true);
    const staleRetry = await json(base, `/remember.php?i=0&key=${encodeURIComponent(key)}`, { method: 'POST' });
    assert.equal(staleRetry.status, 409, 'replayed click must not learn the replacement word');

    const afterFirst = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const currentPage = afterFirst.petDecksByLibrary.jlpt_n5.pages[afterFirst.petDecksByLibrary.jlpt_n5.index];
    const replacement = currentPage.words[0];
    const replacementKey = String(replacement.word || '') + '|' + String(replacement.meaning || '');
    assert.notEqual(replacementKey, key, 'the removed word slot must contain a different candidate');
    const learnedAgain = await json(base, `/remember.php?i=0&key=${encodeURIComponent(replacementKey)}`, { method: 'POST' });
    assert.equal(learnedAgain.status, 200); assert.equal(learnedAgain.data.visibleWords, 6, 'continuous learning must refill every click');

    const reset = await json(base, '/pet-memory-events.json?after=999999&stream=old-stream');
    assert.equal(reset.data.reset, true); assert.equal(reset.data.snapshot.length, 2, 'snapshot must recover truncated/reset streams');
    const stream = await json(base, `/pet-memory-events.json?after=0&stream=${encodeURIComponent(reset.data.streamId)}`);
    assert.equal(stream.data.events.length, 2);

    const next = await json(base, '/pet-page.php?dir=1', { method: 'POST' });
    const previous = await json(base, '/pet-page.php?dir=-1', { method: 'POST' });
    assert.equal(next.status, 200); assert(next.data.page >= 2); assert.equal(next.data.words, 6);
    assert.equal(previous.data.page, 1); assert.equal(previous.data.words, 6);

    await json(base, '/pet-sync.php', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ library: 'cet6', wordsPerGroup: 4, uiTheme: 'darkliquid', knownWords: [] }),
    });
    await json(base, '/pet-render.php?w=320&h=360', { method: 'POST' });
    const stateCet6 = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert(stateCet6.petDecksByLibrary.jlpt_n5 && stateCet6.petDecksByLibrary.cet6, 'library decks must be isolated');
    assert(stateCet6.petLearnedByLibrary.jlpt_n5, 'first-pass learned state must be namespaced by library');

    const customWords = [
      { word: 'komorebi', phonetic: '/custom-1/', pos: 'n.', meaning: '叶隙间的阳光' },
      { word: 'sobremesa', phonetic: '/custom-2/', pos: 'n.', meaning: '餐后闲谈' },
    ];
    const customSync = await json(base, '/pet-sync.php', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ library: 'custom', wordsPerGroup: 4, knownWords: [], customWords }),
    });
    assert.equal(customSync.status, 200); assert.equal(customSync.data.words, 2);
    assert.deepEqual(JSON.parse(fs.readFileSync(customWordsPath, 'utf8')).map(word => word.word), ['komorebi', 'sobremesa']);
    const stateCustom = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(stateCustom.petDecksByLibrary.custom.pages[0].words.length, 2, 'custom words must enter the pet deck');
    JSON.parse(fs.readFileSync(statePath, 'utf8'));
    console.log('PASS companion learning (6 continuous slots, theme sync, repeated refill, prev/next, custom library, POST/local-only, stale retry, stream snapshot, library isolation, atomic JSON)');
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(temp, { recursive: true, force: true });
  }

  // ---- Wave 1 security hardening regression suite (Host, /api/export proxy, write endpoints, readBody 413, OCR temp, security headers) ----
  const secTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'wordpaper-companion-sec-'));
  const mockHits = [];
  const mockMain = http.createServer((req, res) => {
    mockHits.push({ method: req.method, url: req.url, cookie: req.headers.cookie || '', origin: req.headers.origin || '' });
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="export.json"' });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise(resolve => mockMain.listen(0, '127.0.0.1', resolve));
  const mainPort = mockMain.address().port;
  const webOrigin = `http://localhost:${mainPort}`;
  const secPort = await freePort();
  const secBase = `http://127.0.0.1:${secPort}`;
  const secChild = spawn(process.execPath, [path.join(__dirname, '..', 'companion.js')], {
    cwd: path.join(__dirname, '..'), stdio: 'ignore',
    env: Object.assign({}, process.env, {
      WORDPAPER_TEST_MODE: '1', WORDPAPER_PORT: String(secPort),
      WORDPAPER_WEB_ORIGIN: webOrigin,
      WORDPAPER_COMPANION_DATA_DIR: secTemp,
      WORDPAPER_STATE_PATH: path.join(secTemp, 'state.json'),
      WORDPAPER_CONFIG_PATH: path.join(secTemp, 'config.json'),
      WORDPAPER_CUSTOM_WORDS_PATH: path.join(secTemp, 'custom-words.json'),
    }),
  });

  function rawReq(portNum, { method = 'GET', path: reqPath = '/status.json', headers = {}, body = null, chunked = false }) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (val) => { if (!settled) { settled = true; resolve(val); } };
      const fail = (err) => { if (!settled) { settled = true; reject(err); } };
      // Use a raw TCP socket when sending a request body so an immediate 413 + close
      // from the server can never race with Node's http.ClientRequest write EPIPE on Linux.
      if (body) {
        const sock = net.connect({ host: '127.0.0.1', port: portNum });
        const received = [];
        const parseAndFinish = () => {
          if (settled) return;
          const text = Buffer.concat(received).toString('utf8');
          const sep = text.indexOf('\r\n\r\n');
          if (sep === -1) return false;
          const headLines = text.slice(0, sep).split('\r\n');
          const m = /^HTTP\/\d\.\d\s+(\d{3})/.exec(headLines[0] || '');
          if (!m) return false;
          const parsedHeaders = {};
          for (let i = 1; i < headLines.length; i++) {
            const idx = headLines[i].indexOf(':');
            if (idx > 0) parsedHeaders[headLines[i].slice(0, idx).trim().toLowerCase()] = headLines[i].slice(idx + 1).trim();
          }
          done({ status: Number(m[1]), headers: parsedHeaders, body: text.slice(sep + 4) });
          return true;
        };
        let stopWriting = false;
        sock.on('data', (chunk) => {
          received.push(chunk);
          if (Buffer.concat(received).includes('\r\n\r\n')) {
            stopWriting = true;
            try { sock.end(); } catch {}
          }
        });
        sock.on('end', () => { if (!parseAndFinish()) fail(new Error('Incomplete HTTP response')); });
        sock.on('close', () => { if (!parseAndFinish()) fail(new Error('Socket closed before HTTP response')); });
        sock.on('error', (err) => {
          if (err && (err.code === 'EPIPE' || err.code === 'ECONNRESET')) {
            if (!parseAndFinish()) setTimeout(() => { if (!parseAndFinish()) fail(err); }, 100);
            return;
          }
          fail(err);
        });
        sock.on('connect', () => {
          const hdrLines = [`${method} ${reqPath} HTTP/1.1`];
          for (const [k, v] of Object.entries(headers)) hdrLines.push(`${k}: ${v}`);
          if (!Object.keys(headers).some(k => k.toLowerCase() === 'connection')) hdrLines.push('Connection: close');
          const headBuf = Buffer.from(hdrLines.join('\r\n') + '\r\n\r\n', 'utf8');
          const safeWrite = (buf) => {
            if (settled || sock.destroyed || !sock.writable) return false;
            try { return sock.write(buf); } catch { return false; }
          };
          safeWrite(headBuf);
          const step = 32 * 1024;
          let off = 0;
          const pump = () => {
            if (settled || stopWriting || sock.destroyed || !sock.writable) return;
            if (off >= body.length) {
              if (chunked) safeWrite(Buffer.from('0\r\n\r\n', 'utf8'));
              try { sock.end(); } catch {}
              return;
            }
            const slice = body.subarray(off, off + step);
            off += step;
            const frame = chunked
              ? Buffer.concat([Buffer.from(slice.length.toString(16) + '\r\n', 'utf8'), slice, Buffer.from('\r\n', 'utf8')])
              : slice;
            if (safeWrite(frame)) setImmediate(pump);
            else sock.once('drain', pump);
          };
          setTimeout(pump, chunked ? 0 : 10);
        });
        return;
      }
      const req = http.request({ host: '127.0.0.1', port: portNum, method, path: reqPath, headers }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('close', () => done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', fail);
      req.end();
    });
  }

  try {
    await waitForServer(secBase);

    // 1. Security headers + Host allowlist (421)
    for (const badHost of [`evil.example:${secPort}`, '127.0.0.1:9999', '127.0.0.1', 'localhost']) {
      const r = await rawReq(secPort, { path: '/status.json', headers: { Host: badHost } });
      assert.equal(r.status, 421, `bad Host ${badHost} must return 421`);
      assert.equal(r.headers['x-content-type-options'], 'nosniff');
      assert.equal(r.headers['x-frame-options'], 'DENY');
      assert.equal(r.headers['referrer-policy'], 'same-origin');
    }
    for (const goodHost of [`127.0.0.1:${secPort}`, `localhost:${secPort}`, `[::1]:${secPort}`]) {
      const r = await rawReq(secPort, { path: '/status.json', headers: { Host: goodHost } });
      assert.equal(r.status, 200, `valid Host ${goodHost} must succeed`);
      assert.equal(r.headers['x-content-type-options'], 'nosniff');
      assert.equal(r.headers['x-frame-options'], 'DENY');
      assert.equal(r.headers['referrer-policy'], 'same-origin');
    }

    // 2. S2 /api/export/* proxy hardening
    const badExports = [
      ['GET', '/api/export/../../healthz', {}, 400],
      ['GET', '/api/export/%2e%2e/%2e%2e/healthz', {}, 400],
      ['GET', '/api/export/%2E%2E/api/unpair', {}, 400],
      ['GET', '/api/export/..\\..\\healthz', {}, 400],
      ['POST', '/api/export/progress', { Origin: secBase }, 405],
      ['POST', '/api/export/../../api/unpair', {}, 405],
      ['GET', '/api/export/other', {}, 404],
      ['GET', '/api/export/progress?format=csv', { Origin: 'https://evil.example' }, 403],
      ['GET', '/api/export/progress?format=csv', { Origin: 'http://localhost:1' }, 403],
    ];
    for (const [method, p, hdrs, expected] of badExports) {
      const r = await rawReq(secPort, { method, path: p, headers: { Host: `127.0.0.1:${secPort}`, ...hdrs } });
      assert.equal(r.status, expected, `${method} ${p} must return ${expected}, got ${r.status}`);
    }
    assert.equal(mockHits.length, 0, 'blocked export requests must never reach main server');

    const okExport1 = await rawReq(secPort, {
      method: 'GET', path: '/api/export/progress?format=csv',
      headers: { Host: `127.0.0.1:${secPort}`, Origin: secBase, Cookie: 'wp_session=abc' },
    });
    assert.equal(okExport1.status, 200, 'valid /api/export/progress must proxy');
    assert.equal(mockHits[0].url, '/api/export/progress?format=csv');
    assert.equal(mockHits[0].cookie, 'wp_session=abc');
    assert.equal(mockHits[0].origin, secBase);

    const okExport2 = await rawReq(secPort, {
      method: 'GET', path: '/api/export',
      headers: { Host: `127.0.0.1:${secPort}`, Cookie: 'wp_session=abc' },
    });
    assert.equal(okExport2.status, 200, 'direct backup link /api/export must proxy');
    assert.equal(mockHits[1].url, '/api/export');

    // 3. Write endpoint hardening (GET 405, foreign/null/other-port/no-header POST 403, valid callers allowed)
    const writeEndpoints = ['/set-wallpaper.php', '/ocr.php', '/next.php', '/prev.php', '/pet.php?action=status', '/pet-render.php?w=320&h=360', '/pet-size.php?w=320&h=360'];
    for (const ep of writeEndpoints) {
      assert.equal((await fetch(secBase + ep)).status, 405, `GET ${ep} must be 405`);
      assert.equal((await fetch(secBase + ep, { method: 'POST', headers: { Origin: 'https://evil.example' } })).status, 403, `foreign Origin POST ${ep} must be 403`);
      assert.equal((await fetch(secBase + ep, { method: 'POST', headers: { Origin: 'http://localhost:1' } })).status, 403, `other-port Origin POST ${ep} must be 403`);
      assert.equal((await fetch(secBase + ep, { method: 'POST', headers: { Origin: 'null' } })).status, 403, `null Origin POST ${ep} must be 403`);
      assert.equal((await fetch(secBase + ep, { method: 'POST' })).status, 403, `no-Origin no-local-header POST ${ep} must be 403`);
    }
    for (const headEp of ['/ocr.php', '/set-wallpaper.php', '/pet.php', '/pet-size.php', '/next.php', '/prev.php']) {
      assert.equal((await fetch(secBase + headEp, { method: 'HEAD', headers: { Origin: 'https://evil.example' } })).status, 403, `foreign Origin HEAD ${headEp} must be 403`);
      const probe = await fetch(secBase + headEp, { method: 'HEAD' });
      assert.equal(probe.status, process.platform === 'darwin' ? 200 : 404, `proxy HEAD probe ${headEp} must stay working`);
    }
    // Legitimate callers: companion Origin, webOrigin, X-WordPaper-Local, X-WordPaper-User-Id (server proxy)
    assert.equal((await fetch(secBase + '/pet.php?action=status', { method: 'POST', headers: { Origin: secBase } })).status, 200);
    assert.equal((await fetch(secBase + '/pet.php?action=status', { method: 'POST', headers: { Origin: webOrigin } })).status, 200);
    assert.equal((await fetch(secBase + '/pet.php?action=status', { method: 'POST', headers: { 'X-WordPaper-Local': '1' } })).status, 200);
    assert.equal((await fetch(secBase + '/pet.php?action=status', { method: 'POST', headers: { 'X-WordPaper-User-Id': '7' } })).status, 200);
    assert.equal((await fetch(secBase + '/next.php', { method: 'POST', headers: { 'X-WordPaper-Local': '1' } })).status, 200);
    assert.equal((await fetch(secBase + '/pet-render.php?w=320&h=360', { method: 'POST', headers: { 'X-WordPaper-Local': '1' } })).status, 200);

    // 4. readBody size limit -> 413 (both Content-Length and chunked)
    const oversized = Buffer.alloc(2 * 1024 * 1024 + 1024, 0x61);
    const tooBigDeclared = await rawReq(secPort, {
      method: 'POST', path: '/pet-shortcuts.php',
      headers: { Host: `127.0.0.1:${secPort}`, 'X-WordPaper-Local': '1', 'Content-Type': 'application/json', 'Content-Length': String(oversized.length) },
      body: oversized,
    });
    assert.equal(tooBigDeclared.status, 413, 'oversized Content-Length body must return 413');
    const tooBigChunked = await rawReq(secPort, {
      method: 'POST', path: '/pet-shortcuts.php',
      headers: { Host: `127.0.0.1:${secPort}`, 'X-WordPaper-Local': '1', 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' },
      body: oversized, chunked: true,
    });
    assert.equal(tooBigChunked.status, 413, 'oversized chunked body must return 413');

    // 5. OCR temp file isolation (no fixed /tmp/dw_ocr.png) + JXA X-WordPaper-Local verification
    const emptyOcr = await fetch(secBase + '/ocr.php', { method: 'POST', headers: { Origin: secBase }, body: Buffer.alloc(0) });
    assert.equal(emptyOcr.status, 400);
    const compSrc = fs.readFileSync(path.join(__dirname, '..', 'companion.js'), 'utf8');
    assert.ok(!compSrc.includes("path.join(os.tmpdir(), 'dw_ocr.png')"), 'OCR must not use fixed /tmp/dw_ocr.png');
    assert.ok(compSrc.includes('dw_ocr-${process.pid}-'), 'OCR temp file must include process.pid and random suffix');
    assert.ok(compSrc.includes("flag: 'wx'"), 'OCR temp file must be created exclusively (wx)');

    console.log('PASS companion Wave 1 security hardening (Host 421, /api/export proxy allowlist, write endpoint POST+Origin/Local, readBody 413, OCR random temp, security headers)');

    // Wave 2 performance regressions:
    // 1. /pet-patrick.json returns merged owner heartbeat fields + normalized shortcuts
    const patRes = await fetch(secBase + '/pet-patrick.json?after=0');
    assert.equal(patRes.status, 200);
    const patJson = await patRes.json();
    assert.equal(patJson.ok, true);
    assert.ok(patJson.ownerPid && /^\d+$/.test(String(patJson.ownerPid)), '/pet-patrick.json must include numeric ownerPid');
    assert.equal(typeof patJson.petMode, 'string', '/pet-patrick.json must include petMode');
    assert.equal(typeof patJson.closed, 'boolean', '/pet-patrick.json must include closed boolean');
    assert.ok(patJson.shortcuts && typeof patJson.shortcuts === 'object', '/pet-patrick.json must include shortcuts');

    // 2. /pet-word-status.json reuses currentWordStatus and returns word status array
    const wsRes = await fetch(secBase + '/pet-word-status.json');
    assert.equal(wsRes.status, 200);
    const wsJson = await wsRes.json();
    assert.equal(wsJson.ok, true);
    assert.ok(Array.isArray(wsJson.words) && wsJson.words.length > 0, '/pet-word-status.json must return non-empty words array');

    // 3. /desktop-live-podcast.json conditional bgImage via bgVer / ?bgver=
    const bgA = 'data:image/png;base64,AAAA';
    const bgB = 'data:image/png;base64,BBBB';
    const postBg = async (bgImage) => fetch(secBase + '/desktop-live-podcast.php', {
      method: 'POST',
      headers: { Origin: secBase, 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: true, channel: 'podcast', bgImage }),
    });
    assert.equal((await postBg(bgA)).status, 200);
    const fullNoParam = await (await fetch(secBase + '/desktop-live-podcast.json')).json();
    assert.equal(fullNoParam.bgVer, 1, 'first bgImage change must bump bgVer to 1');
    assert.equal(fullNoParam.bgImage, bgA, 'omitting bgver must return bgImage for backward compatibility');
    const missParam = await (await fetch(secBase + '/desktop-live-podcast.json?bgver=0')).json();
    assert.equal(missParam.bgVer, 1);
    assert.equal(missParam.bgImage, bgA, 'stale bgver must return bgImage');
    const hitParam = await (await fetch(secBase + '/desktop-live-podcast.json?bgver=1')).json();
    assert.equal(hitParam.bgVer, 1);
    assert.equal(hitParam.bgImage, undefined, 'matching bgver must omit bgImage');
    // Posting the same bgImage must not bump bgVer
    assert.equal((await postBg(bgA)).status, 200);
    const sameBg = await (await fetch(secBase + '/desktop-live-podcast.json?bgver=1')).json();
    assert.equal(sameBg.bgVer, 1, 'identical bgImage must not bump bgVer');
    assert.equal(sameBg.bgImage, undefined);
    // Posting a new bgImage bumps bgVer and old client gets the update
    assert.equal((await postBg(bgB)).status, 200);
    const updatedBg = await (await fetch(secBase + '/desktop-live-podcast.json?bgver=1')).json();
    assert.equal(updatedBg.bgVer, 2, 'changed bgImage must bump bgVer to 2');
    assert.equal(updatedBg.bgImage, bgB, 'stale bgver=1 must receive updated bgImage');

    // 4. Static invariants for Wave 2 caches & wallpaper SSE fallback polling
    assert.ok(compSrc.includes('wordsFileCache'), 'companion.js must cache loaded word files');
    assert.ok(compSrc.includes('_sharedSrsDb'), 'companion.js must reuse shared SRS SQLite connection');
    assert.ok(compSrc.includes('getCachedSrsIndex'), 'companion.js must cache SRS index');
    const liveJsPath = path.join(__dirname, '..', 'js', 'desktop-live-wallpaper.js');
    const liveHtml = fs.readFileSync(path.join(__dirname, '..', 'desktop-live-wallpaper.html'), 'utf8')
      + (fs.existsSync(liveJsPath) ? '\n' + fs.readFileSync(liveJsPath, 'utf8') : '');
    assert.ok(liveHtml.includes('bgver='), 'desktop-live-wallpaper.html must pass bgver param');
    assert.ok(liveHtml.includes('60000') && liveHtml.includes('12000'), 'desktop-live-wallpaper.html must adapt fallback poll interval for SSE');

    console.log('PASS companion Wave 2 performance (merged heartbeat, word-status dedup, bgVer delta transfer, caches)');
  } finally {
    secChild.kill('SIGTERM');
    await new Promise(resolve => mockMain.close(resolve));
    fs.rmSync(secTemp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
