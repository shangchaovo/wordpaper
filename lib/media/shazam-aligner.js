'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const aiModel = require('../ai-model');

const FORBIDDEN_HOST_SUFFIXES = ['.local', '.localhost', '.ts.net', '.internal'];
const MAX_SLICE_BYTES = 5 * 1024 * 1024;
let allowPrivateForTest = false;
function _setTestAllowPrivate(allow) { allowPrivateForTest = Boolean(allow); }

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

// Cached detected DAI ad intervals keyed by `${podcastId}|${sourceKey}` (auto-invalidates if pinnedUrl changes!)
// value: { updatedAt, intervals: [{ adStart, adEnd, adDuration, offsetBefore, offsetAfter, resumeTtml }] }
const adIntervalCache = new Map();
const MAX_CACHE_ENTRIES = 32;
const MIN_AD_DURATION_SEC = 4.5;

function pruneBoundedCache(map, ttlMs, tsField, maxEntries = MAX_CACHE_ENTRIES, preserveKey = '') {
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (!v || (now - (Number(v[tsField]) || 0)) > ttlMs) {
      map.delete(k);
    }
  }
  while (map.size > maxEntries || (preserveKey && !map.has(preserveKey) && map.size >= maxEntries)) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

let testQueryOverride = null;
function _setTestQueryWorker(fn) {
  testQueryOverride = typeof fn === 'function' ? fn : null;
}
function _clearAdCache() {
  adIntervalCache.clear();
  pinnedAudioMap.clear();
}

function isAvailable() {
  if (testQueryOverride) return true;
  return process.platform === 'darwin' && fs.existsSync(resolveHelperBin('shazam-align'));
}

async function resolveSafeAudioUrl(urlStr) {
  let parsed;
  try { parsed = new URL(String(urlStr || '').trim()); } catch { throw new Error('Invalid URL'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.href.length > 4096) {
    throw new Error('Unsupported audio URL');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!allowPrivateForTest && (!host || host === 'localhost' || FORBIDDEN_HOST_SUFFIXES.some(s => host.endsWith(s)))) {
    throw new Error('Private audio endpoint rejected');
  }
  const selected = await aiModel.resolveProviderAddress(host, allowPrivateForTest);
  return { parsed, selected };
}

async function httpGetBuffer(urlStr, headers = {}, depth = 0) {
  if (depth > 6) throw new Error('Too many redirects');
  const { parsed, selected } = await resolveSafeAudioUrl(urlStr);
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.request(parsed, {
      method: 'GET',
      headers: Object.assign({
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) WordPaper/2.6',
        Accept: '*/*',
      }, headers),
      timeout: 15000,
      lookup: (_host, opts, cb) => cb(null, opts && opts.all ? [selected] : selected.address, selected.family),
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        let nextUrl;
        try { nextUrl = new URL(res.headers.location, parsed).toString(); }
        catch { return done(new Error('Invalid redirect URL')); }
        httpGetBuffer(nextUrl, headers, depth + 1).then(v => done(null, v), e => done(e));
        return;
      }
      if (res.statusCode >= 400) {
        res.resume();
        return done(new Error(`HTTP ${res.statusCode}`));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total > MAX_SLICE_BYTES) {
          req.destroy(new Error('Audio slice too large'));
          return;
        }
        chunks.push(c);
      });
      res.on('error', e => done(e));
      res.on('end', () => done(null, {
        url: parsed.toString(),
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    req.on('error', e => done(e));
    req.on('timeout', () => { req.destroy(); done(new Error('Audio slice timeout')); });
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
  pruneBoundedCache(pinnedAudioMap, PIN_TTL_MS, 'probedAt', MAX_CACHE_ENTRIES, key);
  if (pinnedAudioMap.has(key)) pinnedAudioMap.delete(key);
  pinnedAudioMap.set(key, info);
  return info;
}

function getPinnedUrlSync(podcastId, remoteUrl) {
  const key = String(podcastId || remoteUrl || '');
  const cached = pinnedAudioMap.get(key);
  if (!cached) return '';
  if ((Date.now() - cached.probedAt) >= PIN_TTL_MS) {
    pinnedAudioMap.delete(key);
    return '';
  }
  if (cached.origUrl === remoteUrl) return cached.pinnedUrl;
  return '';
}

function rememberPinnedUrl(podcastId, origUrl, finalUrl, totalBytes = 0) {
  const key = String(podcastId || origUrl || '');
  const prev = pinnedAudioMap.get(key);
  if (prev && prev.origUrl === origUrl && prev.pinnedUrl === finalUrl && prev.byteRate > 0) {
    if (totalBytes > 0) prev.totalBytes = totalBytes;
    prev.probedAt = Date.now();
    pinnedAudioMap.delete(key);
    pinnedAudioMap.set(key, prev);
    return;
  }
  pruneBoundedCache(pinnedAudioMap, PIN_TTL_MS, 'probedAt', MAX_CACHE_ENTRIES, key);
  if (pinnedAudioMap.has(key)) pinnedAudioMap.delete(key);
  pinnedAudioMap.set(key, {
    origUrl,
    pinnedUrl: finalUrl,
    totalBytes: totalBytes || (prev && prev.pinnedUrl === finalUrl && prev.totalBytes) || 0,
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

async function queryWorker(sigPath, filePath, seekSec, dur = 6.5, absSeekSec = null) {
  if (testQueryOverride) {
    return Promise.resolve(testQueryOverride({
      sigPath,
      filePath,
      seekSec,
      dur,
      absSeekSec: absSeekSec == null ? seekSec : absSeekSec,
    }));
  }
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

function getAdCacheEntry(podcastId, sourceKey) {
  const key = `${String(podcastId || '')}|${String(sourceKey || '')}`;
  const entry = adIntervalCache.get(key);
  if (!entry) return [];
  if ((Date.now() - entry.updatedAt) > PIN_TTL_MS) {
    adIntervalCache.delete(key);
    return [];
  }
  return entry.intervals || [];
}

function recordAdInterval(podcastId, sourceKey, interval) {
  if (!interval || !Number.isFinite(interval.adStart) || !Number.isFinite(interval.adEnd)) return;
  if (interval.adEnd - interval.adStart < MIN_AD_DURATION_SEC) return;
  const key = `${String(podcastId || '')}|${String(sourceKey || '')}`;
  pruneBoundedCache(adIntervalCache, PIN_TTL_MS, 'updatedAt', MAX_CACHE_ENTRIES, key);
  if (adIntervalCache.has(key)) adIntervalCache.delete(key);
  const list = getAdCacheEntry(podcastId, sourceKey).slice();
  const clean = {
    adStart: Number(interval.adStart.toFixed(2)),
    adEnd: Number(interval.adEnd.toFixed(2)),
    adDuration: Number((interval.adEnd - interval.adStart).toFixed(2)),
    offsetBefore: Number.isFinite(interval.offsetBefore) ? Number(interval.offsetBefore.toFixed(3)) : null,
    offsetAfter: Number.isFinite(interval.offsetAfter) ? Number(interval.offsetAfter.toFixed(3)) : 0,
    resumeTtml: Number.isFinite(interval.resumeTtml) ? Number(interval.resumeTtml.toFixed(2)) : 0,
  };
  const idx = list.findIndex(x => Math.abs(x.adStart - clean.adStart) < 4 || Math.abs(x.adEnd - clean.adEnd) < 4);
  if (idx >= 0) list[idx] = clean;
  else list.push(clean);
  list.sort((a, b) => a.adStart - b.adStart);
  adIntervalCache.set(key, { updatedAt: Date.now(), intervals: list });
}

function interpretWorkerResp(resp, absT) {
  if (resp && resp.matched && typeof resp.ttmlSec === 'number' && Number.isFinite(resp.ttmlSec)) {
    const offset = Number((resp.ttmlSec - absT).toFixed(3));
    return {
      ok: true,
      aligned: true,
      matched: true,
      adBreak: false,
      audioTime: absT,
      ttmlTime: resp.ttmlSec,
      offset,
      ms: resp.ms || 0,
    };
  }
  return {
    ok: true,
    aligned: true,
    matched: false,
    adBreak: true,
    audioTime: absT,
    ms: (resp && resp.ms) || 0,
  };
}

async function createAudioProber({ podcastId, sigPath, audioPath, audioUrl, durationSec = 0 }) {
  if (!isAvailable()) return { ok: false, reason: 'shazam_unavailable' };
  if (!sigPath || (!testQueryOverride && !fs.existsSync(sigPath))) return { ok: false, reason: 'no_signature' };

  if (audioPath && fs.existsSync(audioPath)) {
    const maxDur = Math.max(0, Number(durationSec) || 0);
    return {
      ok: true,
      sourceKey: 'file:' + audioPath,
      maxDur,
      async probeAt(t, dur = 6.0) {
        const clampedT = Math.max(0, Number(t) || 0);
        const resp = await queryWorker(sigPath, audioPath, clampedT, dur, clampedT);
        return interpretWorkerResp(resp, clampedT);
      },
      async openWindow(winStartSec, winEndSec, sampleDur = 4.0) {
        return {
          probeAt: async (t, dur = sampleDur) => {
            const clampedT = Math.max(0, Number(t) || 0);
            const resp = await queryWorker(sigPath, audioPath, clampedT, dur, clampedT);
            return interpretWorkerResp(resp, clampedT);
          },
          close() {},
        };
      },
    };
  }

  if (!audioUrl) return { ok: false, reason: 'no_audio' };
  const pin = await ensurePinnedAudio(podcastId, audioUrl, durationSec);
  if (!pin.byteRate || pin.byteRate < 1000) {
    return { ok: false, reason: 'unknown_bitrate' };
  }
  const estTotalDur = pin.totalBytes > pin.firstFrame
    ? ((pin.totalBytes - pin.firstFrame) / pin.byteRate)
    : 0;
  const maxDur = Math.max(Number(durationSec) || 0, estTotalDur);

  return {
    ok: true,
    sourceKey: 'url:' + pin.pinnedUrl,
    pinnedUrl: pin.pinnedUrl,
    maxDur,
    async probeAt(t, dur = 6.0) {
      const clampedT = Math.max(0, Number(t) || 0);
      const startByte = Math.max(pin.firstFrame, pin.firstFrame + Math.round(clampedT * pin.byteRate));
      const sliceLen = Math.round(pin.byteRate * Math.max(7.5, dur + 1.5));
      const endByte = pin.totalBytes > 0 ? Math.min(pin.totalBytes - 1, startByte + sliceLen) : (startByte + sliceLen);
      if (endByte - startByte < 12288) {
        return { ok: true, aligned: true, matched: false, adBreak: false, nearEnd: true, audioTime: clampedT, ms: 0 };
      }
      const slice = await httpGetBuffer(pin.pinnedUrl, { Range: `bytes=${startByte}-${endByte}` });
      const tmpFile = path.join(os.tmpdir(), `wp_shz_${process.pid}_${crypto.randomBytes(4).toString('hex')}.mp3`);
      try {
        fs.writeFileSync(tmpFile, slice.body);
        const resp = await queryWorker(sigPath, tmpFile, 0.0, dur, clampedT);
        return interpretWorkerResp(resp, clampedT);
      } finally {
        try { fs.unlinkSync(tmpFile); } catch {}
      }
    },
    async openWindow(winStartSec, winEndSec, sampleDur = 4.0) {
      const baseSec = Math.max(0, Number(winStartSec) || 0);
      const spanSec = Math.max(sampleDur + 2.0, (Math.max(baseSec, Number(winEndSec) || baseSec) - baseSec) + sampleDur + 1.5);
      const startByte = Math.max(pin.firstFrame, pin.firstFrame + Math.round(baseSec * pin.byteRate));
      const sliceLen = Math.round(pin.byteRate * spanSec);
      const endByte = pin.totalBytes > 0 ? Math.min(pin.totalBytes - 1, startByte + sliceLen) : (startByte + sliceLen);
      if (endByte - startByte < 12288) {
        return {
          probeAt: async (t) => ({ ok: true, aligned: true, matched: false, adBreak: false, nearEnd: true, audioTime: t, ms: 0 }),
          close() {},
        };
      }
      const slice = await httpGetBuffer(pin.pinnedUrl, { Range: `bytes=${startByte}-${endByte}` });
      const tmpFile = path.join(os.tmpdir(), `wp_shz_win_${process.pid}_${crypto.randomBytes(4).toString('hex')}.mp3`);
      fs.writeFileSync(tmpFile, slice.body);
      return {
        probeAt: async (t, dur = sampleDur) => {
          const clampedT = Math.max(baseSec, Number(t) || baseSec);
          const localSeek = Math.max(0, clampedT - baseSec);
          const resp = await queryWorker(sigPath, tmpFile, localSeek, dur, clampedT);
          return interpretWorkerResp(resp, clampedT);
        },
        close() {
          try { fs.unlinkSync(tmpFile); } catch {}
        },
      };
    },
  };
}

/* Proactive DAI ad lookahead scanner:
 * Checks 1 single point `audioTime + lookaheadSec` during normal playback.
 * Only when an offset drop >= 4.5s or adBreak miss is detected does it locate `offsetAfter`,
 * verify `adDuration = currentOffset - offsetAfter >= 4.5s` (0 false skips on laughter/music/pauses!),
 * binary-search `adStart` over a single local/Range slice, and compute exact `adEnd = adStart + adDuration`. */
async function scanUpcomingAd({
  podcastId,
  sigPath,
  audioPath,
  audioUrl,
  audioTime = 0,
  durationSec = 0,
  currentOffset,
  lookaheadSec = 35,
}) {
  const hasCurOff = currentOffset !== null && currentOffset !== undefined && currentOffset !== '';
  const curOff = hasCurOff ? Number(currentOffset) : NaN;
  if (!Number.isFinite(curOff)) {
    return { ok: false, adAhead: false, reason: 'missing_current_offset' };
  }
  const prober = await createAudioProber({ podcastId, sigPath, audioPath, audioUrl, durationSec });
  if (!prober.ok) return { ok: false, adAhead: false, reason: prober.reason };

  const t0 = Math.max(0, Number(audioTime) || 0);
  const horizon = Math.max(12, Math.min(60, Number(lookaheadSec) || 35));
  const cachedList = getAdCacheEntry(podcastId, prober.sourceKey);
  const cachedHit = cachedList.find(iv => iv.adEnd > t0 + 1.0 && iv.adStart <= t0 + horizon + 5.0);
  if (cachedHit) {
    return Object.assign({ ok: true, adAhead: true, cached: true }, cachedHit);
  }

  if (prober.maxDur > 20 && (t0 + horizon) >= (prober.maxDur - 4.0)) {
    return { ok: true, adAhead: false, reason: 'near_end' };
  }

  const tAhead = t0 + horizon;
  const pAhead = await prober.probeAt(tAhead, 6.0);
  if (pAhead.nearEnd) {
    return { ok: true, adAhead: false, reason: 'near_end' };
  }
  // Fast path (99% of checks): if tAhead matches the original episode with < MIN_AD_DURATION_SEC
  // offset drop, there is mathematically no >= 4.5s ad inserted anywhere in [t0, tAhead].
  if (pAhead.matched && (curOff - pAhead.offset) < MIN_AD_DURATION_SEC) {
    return { ok: true, adAhead: false, offset: pAhead.offset };
  }

  // Locate post-ad clean show anchor (tPost, ttmlPost, offsetAfter)
  let postMatch = null;
  if (pAhead.matched) {
    postMatch = pAhead;
  } else {
    const forwardSteps = [75, 125, 185, 255, 340, 430];
    for (const step of forwardSteps) {
      const candT = t0 + step;
      if (prober.maxDur > 20 && candT >= prober.maxDur - 4.0) break;
      const p = await prober.probeAt(candT, 6.0);
      if (p.nearEnd) break;
      if (p.matched) {
        postMatch = p;
        break;
      }
    }
  }

  if (!postMatch) {
    return { ok: true, adAhead: false, reason: 'no_post_match' };
  }

  // Mathematical safety redline: if offset did NOT drop by >= 4.5s, the non-matching region
  // was just music, laughter, or a pause inside the original episode — NEVER skip it!
  const rawDelta = curOff - postMatch.offset;
  if (rawDelta < MIN_AD_DURATION_SEC) {
    return { ok: true, adAhead: false, reason: 'not_ad_break', offsetAfter: postMatch.offset };
  }

  // Binary-search exact adStart inside [t0, min(tAhead, postMatch.audioTime)] using 1 single Range slice
  const searchHi = Math.min(tAhead, postMatch.audioTime);
  let bLo = t0;
  let bHi = Math.max(t0 + 0.5, searchHi);
  const win = await prober.openWindow(bLo, bHi, 3.8);
  try {
    for (let iter = 0; iter < 7 && (bHi - bLo) > 0.45; iter++) {
      const mid = Number(((bLo + bHi) / 2).toFixed(3));
      const pm = await win.probeAt(mid, 3.8);
      const isPreClean = pm.matched && Math.abs(pm.offset - curOff) < 1.8;
      if (isPreClean) bLo = mid;
      else bHi = mid;
    }
  } finally {
    win.close();
  }

  let adStart = Number(bHi.toFixed(2));
  let offsetAfter = postMatch.offset;
  let adDuration = Number((curOff - offsetAfter).toFixed(2));
  let adEnd = Number((adStart + adDuration).toFixed(2));

  // Secondary confirmation & VBR/window-overlap refinement at adEnd + 0.8s:
  // If ShazamKit's 3.8s clip overlap caused adStart to stop ~1-3.5s early, adEnd + 0.8s
  // could still touch the tail of the ad; step forward up to 3x (+1.4s) until post-ad clean show confirms.
  let confirmed = false;
  let hitNearEnd = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    const probeT = Number((adEnd + 0.8).toFixed(2));
    if (prober.maxDur > 20 && probeT >= prober.maxDur - 3.5) {
      hitNearEnd = true;
      break;
    }
    const confirm = await prober.probeAt(probeT, 5.0);
    if (confirm.nearEnd) {
      hitNearEnd = true;
      break;
    }
    if (confirm.matched && (curOff - confirm.offset) >= MIN_AD_DURATION_SEC) {
      offsetAfter = confirm.offset;
      const expectedResumeTtml = adStart + curOff;
      const refinedEnd = probeT - (confirm.ttmlTime - expectedResumeTtml);
      adEnd = Number(Math.max(adStart + MIN_AD_DURATION_SEC, refinedEnd).toFixed(2));
      adDuration = Number((adEnd - adStart).toFixed(2));
      confirmed = true;
      break;
    }
    adStart = Number((adStart + 1.4).toFixed(2));
    adEnd = Number((adStart + (curOff - offsetAfter)).toFixed(2));
  }
  if (!confirmed && !hitNearEnd) {
    return { ok: true, adAhead: false, reason: 'unconfirmed_ad_end' };
  }

  const resumeTtml = Number(Math.max(0, adEnd + offsetAfter).toFixed(2));
  const result = {
    ok: true,
    adAhead: true,
    adStart,
    adEnd,
    adDuration: Number((adEnd - adStart).toFixed(2)),
    offsetBefore: Number(curOff.toFixed(3)),
    offsetAfter: Number(offsetAfter.toFixed(3)),
    resumeTtml,
  };
  recordAdInterval(podcastId, prober.sourceKey, result);
  return result;
}

/* Instant skip target resolver when playback is ALREADY inside an ad break
 * (episode Pre-roll at 0:00, manual seek into a mid-roll ad, or clicking "⏭ 跳过广告"). */
async function findAdSkipTarget({
  podcastId,
  sigPath,
  audioPath,
  audioUrl,
  audioTime = 0,
  durationSec = 0,
  prevOffset = null,
}) {
  const prober = await createAudioProber({ podcastId, sigPath, audioPath, audioUrl, durationSec });
  if (!prober.ok) return { ok: false, skipped: false, reason: prober.reason };

  const t0 = Math.max(0, Number(audioTime) || 0);
  const cachedList = getAdCacheEntry(podcastId, prober.sourceKey);
  const cachedHit = cachedList.find(iv => t0 >= iv.adStart - 2.0 && t0 < iv.adEnd - 0.5);
  if (cachedHit) {
    return {
      ok: true,
      skipped: true,
      cached: true,
      adStart: cachedHit.adStart,
      adEnd: cachedHit.adEnd,
      skippedSec: Number(Math.max(0, cachedHit.adEnd - t0).toFixed(2)),
      offsetAfter: cachedHit.offsetAfter,
      ttmlTime: cachedHit.resumeTtml,
    };
  }

  // Step forward to bracket the first post-ad clean show match [lastMissT, postMatch.audioTime]
  const steps = [25, 55, 95, 145, 205, 275, 360, 450];
  let lastMissT = t0;
  let postMatch = null;
  for (const step of steps) {
    const candT = t0 + step;
    if (prober.maxDur > 20 && candT >= prober.maxDur - 3.5) break;
    const p = await prober.probeAt(candT, 6.0);
    if (p.nearEnd) break;
    if (p.matched) {
      postMatch = p;
      break;
    }
    lastMissT = candT;
  }

  if (!postMatch) {
    return { ok: true, skipped: false, reason: 'no_post_match' };
  }

  const hasPrevOffset = prevOffset !== null && prevOffset !== undefined && prevOffset !== '' && Number.isFinite(Number(prevOffset));
  const prevOffNum = hasPrevOffset ? Number(prevOffset) : null;
  if (hasPrevOffset && (prevOffNum - postMatch.offset) < MIN_AD_DURATION_SEC) {
    return { ok: true, skipped: false, reason: 'not_ad_break', offsetAfter: postMatch.offset };
  }

  let offsetAfter = postMatch.offset;
  let adEnd = null;
  let preRoll = false;

  // Case 1: Pre-roll ad before TTML 00:00 (clean episode audio 0.0s begins directly at -offsetAfter!)
  if (t0 < 15 && offsetAfter <= -MIN_AD_DURATION_SEC && postMatch.ttmlTime <= postMatch.audioTime) {
    const preRollEndGuess = -offsetAfter;
    if (preRollEndGuess > t0 + 0.5) {
      const confirm = await prober.probeAt(preRollEndGuess + 0.8, 5.0);
      if (confirm.matched && confirm.offset <= -MIN_AD_DURATION_SEC) {
        offsetAfter = confirm.offset;
        adEnd = Number(Math.max(t0 + 0.5, -offsetAfter).toFixed(2));
        preRoll = true;
      }
    }
  }

  // Case 2: Mid-roll cold entry (or fallback) -> narrow to <= 45s, then 1 single Range slice binary search
  if (adEnd === null) {
    let bLo = lastMissT;
    let bHi = postMatch.audioTime;
    while ((bHi - bLo) > 45.0) {
      const mid = Number(((bLo + bHi) / 2).toFixed(2));
      const pm = await prober.probeAt(mid, 5.0);
      if (pm.matched) {
        bHi = mid;
        offsetAfter = pm.offset;
      } else {
        bLo = mid;
      }
    }
    const win = await prober.openWindow(bLo, bHi, 3.8);
    try {
      for (let iter = 0; iter < 7 && (bHi - bLo) > 0.45; iter++) {
        const mid = Number(((bLo + bHi) / 2).toFixed(3));
        const pm = await win.probeAt(mid, 3.8);
        if (pm.matched) {
          bHi = mid;
          offsetAfter = pm.offset;
        } else {
          bLo = mid;
        }
      }
    } finally {
      win.close();
    }
    adEnd = Number(Math.max(t0 + 0.5, bHi).toFixed(2));
    const probeT = Number((adEnd + 0.8).toFixed(2));
    if (!(prober.maxDur > 20 && probeT >= prober.maxDur - 3.5)) {
      const confirm = await prober.probeAt(probeT, 5.0);
      if (confirm.matched) offsetAfter = confirm.offset;
    }
  }

  const ttmlTime = Number(Math.max(0, adEnd + offsetAfter).toFixed(2));
  const estAdStart = preRoll
    ? 0
    : (hasPrevOffset ? Number(Math.max(0, adEnd - (prevOffNum - offsetAfter)).toFixed(2)) : t0);

  recordAdInterval(podcastId, prober.sourceKey, {
    adStart: estAdStart,
    adEnd,
    offsetBefore: prevOffNum,
    offsetAfter,
    resumeTtml: ttmlTime,
  });

  return {
    ok: true,
    skipped: true,
    preRoll,
    adStart: estAdStart,
    adEnd,
    skippedSec: Number(Math.max(0, adEnd - t0).toFixed(2)),
    offsetAfter: Number(offsetAfter.toFixed(3)),
    ttmlTime,
  };
}

/* Align exact audio playback timestamp to Apple Podcasts official TTML timestamp using native ShazamKit. */
async function alignPodcastTimestamp({ podcastId, sigPath, audioPath, audioUrl, audioTime = 0, durationSec = 0 }) {
  const prober = await createAudioProber({ podcastId, sigPath, audioPath, audioUrl, durationSec });
  if (!prober.ok) return { ok: false, aligned: false, reason: prober.reason };
  const t = Math.max(0, Number(audioTime) || 0);
  const res = await prober.probeAt(t, 6.5);
  if (res.nearEnd) {
    return { ok: true, aligned: true, matched: false, adBreak: false, audioTime: t, ms: 0 };
  }
  return res;
}

process.on('exit', killWorker);

module.exports = {
  isAvailable,
  ensurePinnedAudio,
  getPinnedUrlSync,
  rememberPinnedUrl,
  alignPodcastTimestamp,
  scanUpcomingAd,
  findAdSkipTarget,
  _setTestQueryWorker,
  _clearAdCache,
  _setTestAllowPrivate,
  _recordAdIntervalForTest: recordAdInterval,
  _cacheStatsForTest: () => ({ pinned: pinnedAudioMap.size, adIntervals: adIntervalCache.size, max: MAX_CACHE_ENTRIES }),
};
