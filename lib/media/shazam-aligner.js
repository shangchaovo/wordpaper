'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');

function resolveHelperBin(name) {
  const candidates = [
    path.join(__dirname, '..', '..', 'bin', name),
    path.join(__dirname, '..', 'native-bin', name),
  ];
  if (process.env.WORDPAPER_BUNDLE_RESOURCES) {
    candidates.push(path.join(process.env.WORDPAPER_BUNDLE_RESOURCES, 'bin', name));
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(__dirname, '..', '..', 'bin', name);
}

const BIN_PATH = resolveHelperBin('shazam-align');
const PIN_TTL_MS = 20 * 60 * 1000;
const IDLE_KILL_MS = 180 * 1000;

const MPEG1_L3_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MPEG2_L3_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];

// Pinned remote audio info keyed by podcastId (prevents Megaphone DAI from switching ad variants across Range seeks!)
// value: { origUrl, pinnedUrl, totalBytes, firstFrame, byteRate, probedAt }
const pinnedAudioMap = new Map();

function isAvailable() {
  return process.platform === 'darwin' && fs.existsSync(resolveHelperBin('shazam-align'));
}

function httpGetBuffer(urlStr, headers = {}, depth = 0) {
  return new Promise((resolve, reject) => {
    if (depth > 6) return reject(new Error('Too many redirects'));
    let parsed;
    try { parsed = new URL(urlStr); } catch { return reject(new Error('Invalid URL')); }
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.request(parsed, {
      method: 'GET',
      headers: Object.assign({
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) WordPaper/2.6',
        Accept: '*/*',
      }, headers),
      timeout: 15000,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, parsed).toString();
        return resolve(httpGetBuffer(nextUrl, headers, depth + 1));
      }
      if (res.statusCode >= 400) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total <= 2 * 1024 * 1024) chunks.push(c);
      });
      res.on('end', () => resolve({
        url: parsed.toString(),
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Audio slice timeout')); });
    req.end();
  });
}

function parseContentRangeTotal(cr) {
  const m = /\/(\d+)\s*$/.exec(String(cr || ''));
  return m ? parseInt(m[1], 10) : 0;
}

function parseId3v2Size(buf) {
  if (!buf || buf.length < 10) return 0;
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) { // 'ID3'
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    const hasFooter = (buf[5] & 0x10) !== 0;
    return 10 + size + (hasFooter ? 10 : 0);
  }
  return 0;
}

function parseFirstMp3Frame(buf) {
  for (let i = 0; i + 4 < buf.length; i++) {
    if (buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0) {
      const versionBits = (buf[i + 1] >> 3) & 0x03; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
      const layerBits = (buf[i + 1] >> 1) & 0x03;   // 1 = Layer III
      const brIdx = (buf[i + 2] >> 4) & 0x0f;
      if (versionBits === 1 || layerBits !== 1 || brIdx === 0 || brIdx === 15) continue;
      const kbps = versionBits === 3 ? MPEG1_L3_BITRATES[brIdx] : MPEG2_L3_BITRATES[brIdx];
      if (!kbps) continue;
      return { offset: i, kbps, byteRate: (kbps * 1000) / 8 };
    }
  }
  return null;
}

/* Resolve & pin remote DAI podcast CDN URL + probe exact ID3v2 offset & CBR byte rate (cached 20m). */
async function ensurePinnedAudio(podcastId, remoteUrl, fallbackDurationSec = 0) {
  const key = String(podcastId || remoteUrl || '');
  const cached = pinnedAudioMap.get(key);
  if (cached && cached.origUrl === remoteUrl && cached.byteRate > 0 && (Date.now() - cached.probedAt) < PIN_TTL_MS) {
    return cached;
  }
  const startUrl = (cached && cached.origUrl === remoteUrl && cached.pinnedUrl && (Date.now() - cached.probedAt) < PIN_TTL_MS)
    ? cached.pinnedUrl
    : remoteUrl;
  // 1) Resolve redirect with tiny 10-byte range request so we pin the EXACT DAI-spliced MP3 variant!
  const r0 = await httpGetBuffer(startUrl, { Range: 'bytes=0-9' });
  const pinnedUrl = r0.url || remoteUrl;
  const totalBytes = parseContentRangeTotal(r0.headers['content-range']) || parseInt(r0.headers['content-length'] || '0', 10) || 0;
  const id3Size = parseId3v2Size(r0.body);

  // 2) Probe first MPEG frame right after ID3v2 tag (4 KB)
  let firstFrame = id3Size;
  let byteRate = 0;
  let isVbr = false;
  try {
    const r1 = await httpGetBuffer(pinnedUrl, { Range: `bytes=${id3Size}-${id3Size + 4095}` });
    const frame = parseFirstMp3Frame(r1.body);
    if (frame) {
      firstFrame = id3Size + frame.offset;
      byteRate = frame.byteRate;
    }
    if (r1.body.includes(Buffer.from('Xing')) || r1.body.includes(Buffer.from('VBRI'))) {
      isVbr = true;
    }
  } catch {}

  if ((!byteRate || isVbr) && totalBytes > firstFrame && fallbackDurationSec > 10) {
    byteRate = (totalBytes - firstFrame) / fallbackDurationSec;
  }
  const info = {
    origUrl: remoteUrl,
    pinnedUrl,
    totalBytes,
    firstFrame,
    byteRate,
    isVbr,
    probedAt: Date.now(),
  };
  pinnedAudioMap.set(key, info);
  return info;
}

function getPinnedUrlSync(podcastId, remoteUrl) {
  const cached = pinnedAudioMap.get(String(podcastId || remoteUrl || ''));
  if (cached && cached.origUrl === remoteUrl && (Date.now() - cached.probedAt) < PIN_TTL_MS) {
    return cached.pinnedUrl;
  }
  return '';
}

function rememberPinnedUrl(podcastId, origUrl, finalUrl, totalBytes = 0) {
  const key = String(podcastId || origUrl || '');
  const prev = pinnedAudioMap.get(key);
  if (prev && prev.origUrl === origUrl && prev.pinnedUrl === finalUrl && prev.byteRate > 0) {
    if (totalBytes > 0) prev.totalBytes = totalBytes;
    prev.probedAt = Date.now();
    return;
  }
  pinnedAudioMap.set(key, {
    origUrl,
    pinnedUrl: finalUrl,
    totalBytes: totalBytes || (prev && prev.totalBytes) || 0,
    firstFrame: (prev && prev.pinnedUrl === finalUrl && prev.firstFrame) || 0,
    byteRate: (prev && prev.pinnedUrl === finalUrl && prev.byteRate) || 0,
    isVbr: false,
    probedAt: Date.now(),
  });
}

// Persistent single active ShazamKit worker (auto-exits when idle -> 0% CPU!)
let worker = null; // { sigPath, proc, readyPromise, pending: Map<id, {resolve,reject,timer}>, nextId, idleTimer, buf }

function killWorker() {
  if (!worker) return;
  const w = worker;
  worker = null;
  clearTimeout(w.idleTimer);
  try { w.proc.stdin.end('quit\n'); } catch {}
  try { w.proc.kill('SIGTERM'); } catch {}
  for (const [, p] of w.pending) {
    clearTimeout(p.timer);
    p.reject(new Error('Shazam worker closed'));
  }
  w.pending.clear();
}

function getOrStartWorker(sigPath) {
  if (worker && worker.sigPath === sigPath && !worker.proc.killed && worker.proc.exitCode === null) {
    clearTimeout(worker.idleTimer);
    worker.idleTimer = setTimeout(killWorker, IDLE_KILL_MS);
    if (worker.idleTimer.unref) worker.idleTimer.unref();
    return worker;
  }
  killWorker();
  const proc = spawn(resolveHelperBin('shazam-align'), [sigPath], { stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  let resolveReady, rejectReady;
  const readyPromise = new Promise((res, rej) => { resolveReady = res; rejectReady = rej; });
  let isReady = false;
  let lineBuf = '';

  const w = {
    sigPath,
    proc,
    readyPromise,
    pending,
    nextId: 1,
    refDuration: 0,
    idleTimer: null,
  };
  w.idleTimer = setTimeout(killWorker, IDLE_KILL_MS);
  if (w.idleTimer.unref) w.idleTimer.unref();

  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    lineBuf += chunk;
    let nl;
    while ((nl = lineBuf.indexOf('\n')) !== -1) {
      const line = lineBuf.slice(0, nl).trim();
      lineBuf = lineBuf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (!isReady && msg.ready) {
        isReady = true;
        w.refDuration = Number(msg.refDuration) || 0;
        resolveReady(w);
        continue;
      }
      if (msg.id != null && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      } else if (!isReady && msg.error) {
        isReady = true;
        rejectReady(new Error(msg.error));
      }
    }
  });
  proc.on('exit', () => {
    if (worker === w) worker = null;
    clearTimeout(w.idleTimer);
    if (!isReady) rejectReady(new Error('Shazam worker exited early'));
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error('Shazam worker exited'));
    }
    pending.clear();
  });
  proc.on('error', (err) => {
    if (worker === w) worker = null;
    if (!isReady) rejectReady(err);
  });

  worker = w;
  return w;
}

async function queryWorker(sigPath, filePath, seekSec, dur = 6.5) {
  const w = getOrStartWorker(sigPath);
  await w.readyPromise;
  const id = w.nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      w.pending.delete(id);
      reject(new Error('Shazam alignment timeout'));
    }, 8000);
    w.pending.set(id, { resolve, reject, timer });
    try {
      w.proc.stdin.write(JSON.stringify({ id, file: filePath, seekSec, dur }) + '\n');
    } catch (err) {
      w.pending.delete(id);
      clearTimeout(timer);
      reject(err);
    }
  });
}

/* Align exact audio playback timestamp to Apple Podcasts official TTML timestamp using native ShazamKit. */
async function alignPodcastTimestamp({ podcastId, sigPath, audioPath, audioUrl, audioTime = 0, durationSec = 0 }) {
  if (!isAvailable()) return { ok: false, aligned: false, reason: 'shazam_unavailable' };
  if (!sigPath || !fs.existsSync(sigPath)) return { ok: false, aligned: false, reason: 'no_signature' };
  const t = Math.max(0, Number(audioTime) || 0);

  // Path 1: Local cached audio file -> direct frame-accurate AVAudioFile seek (~38ms!)
  if (audioPath && fs.existsSync(audioPath)) {
    const resp = await queryWorker(sigPath, audioPath, t, 6.5);
    if (resp && resp.matched && typeof resp.ttmlSec === 'number') {
      const offset = Number((resp.ttmlSec - t).toFixed(3));
      return { ok: true, aligned: true, matched: true, adBreak: false, audioTime: t, ttmlTime: resp.ttmlSec, offset, ms: resp.ms || 0 };
    }
    return { ok: true, aligned: true, matched: false, adBreak: true, audioTime: t, ms: (resp && resp.ms) || 0 };
  }

  // Path 2: Remote streaming MP3 -> fetch exact 8s byte slice from SAME pinned CDN URL!
  if (!audioUrl) return { ok: false, aligned: false, reason: 'no_audio' };
  const pin = await ensurePinnedAudio(podcastId, audioUrl, durationSec);
  if (!pin.byteRate || pin.byteRate < 1000) {
    return { ok: false, aligned: false, reason: 'unknown_bitrate' };
  }
  const startByte = Math.max(pin.firstFrame, pin.firstFrame + Math.round(t * pin.byteRate));
  const sliceLen = Math.round(pin.byteRate * 8.0);
  const endByte = pin.totalBytes > 0 ? Math.min(pin.totalBytes - 1, startByte + sliceLen) : (startByte + sliceLen);
  if (endByte - startByte < 16384) {
    return { ok: true, aligned: true, matched: false, adBreak: false, audioTime: t, ms: 0 };
  }
  const slice = await httpGetBuffer(pin.pinnedUrl, { Range: `bytes=${startByte}-${endByte}` });
  const tmpFile = path.join(os.tmpdir(), `wp_shz_${process.pid}_${crypto.randomBytes(4).toString('hex')}.mp3`);
  try {
    fs.writeFileSync(tmpFile, slice.body);
    const resp = await queryWorker(sigPath, tmpFile, 0.0, 6.5);
    if (resp && resp.matched && typeof resp.ttmlSec === 'number') {
      const offset = Number((resp.ttmlSec - t).toFixed(3));
      return { ok: true, aligned: true, matched: true, adBreak: false, audioTime: t, ttmlTime: resp.ttmlSec, offset, ms: resp.ms || 0 };
    }
    return { ok: true, aligned: true, matched: false, adBreak: true, audioTime: t, ms: (resp && resp.ms) || 0 };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

process.on('exit', killWorker);

module.exports = {
  isAvailable,
  ensurePinnedAudio,
  getPinnedUrlSync,
  rememberPinnedUrl,
  alignPodcastTimestamp,
};
