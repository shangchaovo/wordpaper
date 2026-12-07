'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const vocabMatcher = require('./vocab-matcher');

const APPLE_PODCASTS_ROOT = path.join(
  os.homedir(),
  'Library', 'Group Containers', '243LU875E5.groups.com.apple.podcasts'
);
const APPLE_PODCASTS_DB = path.join(APPLE_PODCASTS_ROOT, 'Documents', 'MTLibrary.sqlite');
const APPLE_PODCASTS_CACHE = path.join(APPLE_PODCASTS_ROOT, 'Library', 'Cache');

function decodeXml(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return ''; } })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } });
}

function parseTimestamp(str) {
  const s = String(str || '').trim().replace(',', '.');
  if (!s) return 0;
  if (/^\d+(?:\.\d+)?s?$/i.test(s)) return parseFloat(s) || 0;
  const parts = s.split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

/* Parse Apple Podcasts TTML: prefer sentence-level spans (2-6s each) with word spans inside; fall back to <p>. */
function parseTtml(xml) {
  const src = String(xml || '');
  const cues = [];

  function extractWords(fragment) {
    const words = [];
    const wordRe = /<span\b[^>]*podcasts:unit="word"[^>]*>([\s\S]*?)<\/span>/gi;
    let wm;
    while ((wm = wordRe.exec(fragment)) !== null) {
      const tok = decodeXml(wm[1].replace(/<[^>]+>/g, '')).trim();
      if (tok) words.push(tok);
    }
    if (words.length) {
      return words.join(' ')
        .replace(/\s+([.,!?;:)\]}%'"’”])/g, '$1')
        .replace(/([(\[{‘“])\s+/g, '$1')
        .trim();
    }
    return decodeXml(fragment.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  }

  // Walk <p> blocks so sentence spans inherit parent <p> begin/end when absent
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let pm;
  while ((pm = pRe.exec(src)) !== null) {
    const pAttrs = pm[1];
    const pBody = pm[2];
    const pBegin = /\bbegin="([^"]+)"/i.exec(pAttrs)?.[1] || '';
    const pEnd = /\bend="([^"]+)"/i.exec(pAttrs)?.[1] || '';

    if (/podcasts:unit="sentence"/i.test(pBody)) {
      const tokenRe = /<(\/?)span\b([^>]*)>/gi;
      let depth = 0;
      let sentBegin = '';
      let sentEnd = '';
      let sentBodyStart = -1;
      let sm;
      let addedFromP = 0;
      while ((sm = tokenRe.exec(pBody)) !== null) {
        const isClose = sm[1] === '/';
        const attrs = sm[2] || '';
        const selfClose = /\/\s*$/.test(attrs);
        if (!isClose) {
          if (depth === 0 && /podcasts:unit="sentence"/i.test(attrs)) {
            sentBegin = /\bbegin="([^"]+)"/i.exec(attrs)?.[1] || pBegin;
            sentEnd = /\bend="([^"]+)"/i.exec(attrs)?.[1] || pEnd;
            sentBodyStart = sm.index + sm[0].length;
            depth = selfClose ? 0 : 1;
          } else if (depth > 0 && !selfClose) {
            depth += 1;
          }
        } else if (depth > 0) {
          depth -= 1;
          if (depth === 0 && sentBodyStart >= 0) {
            const body = pBody.slice(sentBodyStart, sm.index);
            const text = extractWords(body);
            if (text) {
              const startSec = parseTimestamp(sentBegin);
              const endSec = Math.max(startSec + 0.4, parseTimestamp(sentEnd) || (startSec + 4));
              cues.push({ id: `c${cues.length + 1}`, startSec, endSec, text, translations: {} });
              addedFromP += 1;
            }
            sentBodyStart = -1;
          }
        }
      }
      if (addedFromP > 0) continue;
    }

    const text = extractWords(pBody);
    if (!text) continue;
    const startSec = parseTimestamp(pBegin);
    cues.push({
      id: `c${cues.length + 1}`,
      startSec,
      endSec: Math.max(startSec + 0.4, parseTimestamp(pEnd) || (startSec + 4)),
      text,
      translations: {},
    });
  }
  return cues;
}

function parseSrtOrVtt(raw) {
  const blocks = String(raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/^WEBVTT[^\n]*\n+/i, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/);
  const cues = [];
  for (const blk of blocks) {
    const lines = blk.split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    const tsIdx = lines.findIndex(l => l.includes('-->'));
    if (tsIdx === -1) continue;
    const [a, b] = lines[tsIdx].split('-->').map(s => s.trim().split(/\s+/)[0]);
    const text = lines.slice(tsIdx + 1).join(' ').replace(/<[^>]+>/g, '').trim();
    if (!text) continue;
    const startSec = parseTimestamp(a);
    const endSec = Math.max(startSec + 0.5, parseTimestamp(b));
    cues.push({ id: `c${cues.length + 1}`, startSec, endSec, text, translations: {} });
  }
  return cues;
}

function parseLrc(raw) {
  const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');
  const items = [];
  for (const line of lines) {
    const m = /^\[(\d+:\d+(?:\.\d+)?)\]\s*(.*)$/.exec(line.trim());
    if (!m || !m[2].trim()) continue;
    items.push({ startSec: parseTimestamp(m[1]), text: m[2].trim() });
  }
  items.sort((a, b) => a.startSec - b.startSec);
  return items.map((it, i) => ({
    id: `c${i + 1}`,
    startSec: it.startSec,
    endSec: items[i + 1] ? Math.max(it.startSec + 0.5, items[i + 1].startSec) : it.startSec + 4,
    text: it.text,
    translations: {},
  }));
}

function parseSubtitleContent(raw, fileName = '') {
  const s = String(raw || '').trim();
  if (!s) return [];
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.ttml') || /<tt\b/i.test(s)) return parseTtml(s);
  if (lower.endsWith('.lrc') || /^\[\d+:\d+/m.test(s)) return parseLrc(s);
  if (s.includes('-->')) return parseSrtOrVtt(s);
  // Plain text transcript fallback: estimate 4.5s per line
  return s.split(/\n+/).map(l => l.trim()).filter(Boolean).map((text, i) => ({
    id: `c${i + 1}`,
    startSec: i * 4.5,
    endSec: (i + 1) * 4.5,
    text,
    translations: {},
  }));
}

function findCachedTtmlFiles() {
  const ttmlRoot = path.join(APPLE_PODCASTS_CACHE, 'Assets', 'TTML');
  const out = [];
  if (!fs.existsSync(ttmlRoot)) return out;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.name.endsWith('.ttml')) out.push(full);
    }
  };
  walk(ttmlRoot);
  return out;
}

function buildAppleEpisodeUrl(storeCollectionId, storeTrackId) {
  const col = storeCollectionId ? String(storeCollectionId).replace(/\D/g, '') : '';
  const trk = storeTrackId ? String(storeTrackId).replace(/\D/g, '') : '';
  if (col && trk) return `podcast://podcasts.apple.com/podcast/id${col}?i=${trk}`;
  if (col) return `podcast://podcasts.apple.com/podcast/id${col}`;
  return '';
}

function scanApplePodcasts() {
  let permissionRequired = false;
  let errorDetail = '';
  const results = [];
  const seenKey = new Set();

  let audioFiles = [];
  if (fs.existsSync(APPLE_PODCASTS_CACHE)) {
    try {
      audioFiles = fs.readdirSync(APPLE_PODCASTS_CACHE)
        .filter(n => /\.(mp3|m4a|wav|aac|ogg)$/i.test(n))
        .map(n => path.join(APPLE_PODCASTS_CACHE, n));
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        permissionRequired = true;
        errorDetail = errorDetail || `${err.code}: Library/Cache`;
      }
    }
  }

  const ttmlFiles = findCachedTtmlFiles();
  const cachedAudioUuids = audioFiles.map(f => path.basename(f, path.extname(f))).filter(Boolean);
  const cachedTrackIds = ttmlFiles
    .map(f => /(\d{8,})/.exec(path.basename(f))?.[1] || '')
    .filter(Boolean);

  let db = null;
  const metaByUuid = new Map();
  const metaByTrackId = new Map();
  const recentDbEpisodes = [];

  try {
    if (fs.existsSync(APPLE_PODCASTS_DB)) {
      db = new DatabaseSync('file:' + encodeURI(APPLE_PODCASTS_DB) + '?immutable=1', { readOnly: true });
      const baseSelect = `
        SELECT e.ZUUID, e.ZTITLE, p.ZTITLE AS SHOW_TITLE, p.ZFEEDURL, p.ZSTORECOLLECTIONID,
               m.ZDURATION, m.ZTRANSCRIPTIDENTIFIER, m.ZREMOTEURL,
               e.ZSTORETRACKID, e.ZPUBDATE, e.ZLASTDATEPLAYED
        FROM ZMTEPISODE e
        LEFT JOIN ZMTPODCAST p ON e.ZPODCAST = p.Z_PK
        LEFT JOIN ZMTMEDIAENCLOSURE m ON e.ZCURRENTMEDIAENCLOSURE = m.Z_PK
      `;
      const indexRow = (r) => {
        if (!r) return;
        if (r.ZUUID) metaByUuid.set(String(r.ZUUID), r);
        if (r.ZSTORETRACKID) metaByTrackId.set(String(r.ZSTORETRACKID), r);
      };
      // 1) Exact metadata lookup for ALL locally cached audio UUIDs and cached TTML track IDs (no LIMIT truncation)
      if (cachedAudioUuids.length) {
        const ph = cachedAudioUuids.map(() => '?').join(',');
        for (const r of db.prepare(`${baseSelect} WHERE e.ZUUID IN (${ph})`).all(...cachedAudioUuids)) {
          indexRow(r);
        }
      }
      if (cachedTrackIds.length) {
        const ph = cachedTrackIds.map(() => '?').join(',');
        for (const r of db.prepare(`${baseSelect} WHERE CAST(e.ZSTORETRACKID AS TEXT) IN (${ph})`).all(...cachedTrackIds)) {
          indexRow(r);
        }
      }
      // 2) Recently played episodes first, then newest subscribed episodes
      const recentRows = db.prepare(`
        ${baseSelect}
        ORDER BY COALESCE(e.ZLASTDATEPLAYED, 0) DESC, e.ZPUBDATE DESC
        LIMIT 60
      `).all();
      for (const r of recentRows) {
        indexRow(r);
        if (r.ZTITLE && r.ZREMOTEURL) recentDbEpisodes.push(r);
      }
    }
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EACCES' || /unable to open|Operation not permitted|not authorized/i.test(String(err.message || '')))) {
      permissionRequired = true;
      errorDetail = `${err.code || 'EPERM'}: ${err.message || 'MTLibrary.sqlite'}`;
    }
  } finally {
    try { if (db) db.close(); } catch {}
  }

  const usedTtml = new Set();

  // 1. Locally cached audio episodes (+ matched TTML transcript if present)
  for (const full of audioFiles) {
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (st.size < 16 * 1024) continue;
    const stem = path.basename(full, path.extname(full));
    const meta = metaByUuid.get(stem);
    const trackId = meta && meta.ZSTORETRACKID ? String(meta.ZSTORETRACKID) : '';
    const ttmlId = meta && meta.ZTRANSCRIPTIDENTIFIER ? String(meta.ZTRANSCRIPTIDENTIFIER) : '';
    const matchedTtml = ttmlFiles.find(f => (ttmlId && f.includes(ttmlId)) || (trackId && f.includes(trackId))) || '';
    if (matchedTtml) usedTtml.add(matchedTtml);
    seenKey.add(stem);
    results.push({
      uuid: stem,
      title: (meta && meta.ZTITLE) || stem,
      showTitle: (meta && meta.SHOW_TITLE) || 'Apple 播客',
      durationSec: Math.round(Number(meta && meta.ZDURATION) || 0),
      sizeMB: Number((st.size / 1048576).toFixed(1)),
      audioPath: full,
      audioUrl: (meta && meta.ZREMOTEURL) || '',
      feedUrl: (meta && meta.ZFEEDURL) || '',
      appleEpisodeUrl: buildAppleEpisodeUrl(meta && meta.ZSTORECOLLECTIONID, trackId),
      ttmlPath: matchedTtml,
      hasTranscript: Boolean(matchedTtml),
      hasAppleTranscript: Boolean(matchedTtml || ttmlId),
      mtimeMs: st.mtimeMs,
    });
  }

  // 2. Standalone cached Apple Podcasts TTML transcripts (even if MP3 wasn't cached!)
  for (const tf of ttmlFiles) {
    if (usedTtml.has(tf)) continue;
    let st;
    try { st = fs.statSync(tf); } catch { continue; }
    const idMatch = /(\d{8,})/.exec(path.basename(tf));
    const trackId = idMatch ? idMatch[1] : '';
    const meta = trackId ? metaByTrackId.get(trackId) : null;
    const key = (meta && meta.ZUUID) || path.basename(tf);
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    results.push({
      uuid: key,
      title: (meta && meta.ZTITLE) || `Apple 播客字幕 (${trackId || path.basename(tf, '.ttml')})`,
      showTitle: (meta && meta.SHOW_TITLE) || 'Apple 播客 · 已缓存字幕',
      durationSec: Math.round(Number(meta && meta.ZDURATION) || 0),
      sizeMB: 0,
      audioPath: '',
      audioUrl: (meta && meta.ZREMOTEURL) || '',
      feedUrl: (meta && meta.ZFEEDURL) || '',
      appleEpisodeUrl: buildAppleEpisodeUrl(meta && meta.ZSTORECOLLECTIONID, trackId),
      ttmlPath: tf,
      hasTranscript: true,
      hasAppleTranscript: true,
      mtimeMs: st.mtimeMs,
    });
  }

  // 3. Recently played / subscribed episodes from MTLibrary.sqlite with remote audio URLs
  for (const r of recentDbEpisodes.slice(0, 30)) {
    const key = String(r.ZUUID || r.ZSTORETRACKID || r.ZTITLE);
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    const trackId = r.ZSTORETRACKID ? String(r.ZSTORETRACKID) : '';
    const ttmlId = r.ZTRANSCRIPTIDENTIFIER ? String(r.ZTRANSCRIPTIDENTIFIER) : '';
    results.push({
      uuid: key,
      title: String(r.ZTITLE),
      showTitle: String(r.SHOW_TITLE || 'Apple 播客订阅'),
      durationSec: Math.round(Number(r.ZDURATION) || 0),
      sizeMB: 0,
      audioPath: '',
      audioUrl: String(r.ZREMOTEURL || ''),
      feedUrl: String(r.ZFEEDURL || ''),
      appleEpisodeUrl: buildAppleEpisodeUrl(r.ZSTORECOLLECTIONID, trackId),
      ttmlPath: '',
      hasTranscript: false,
      hasAppleTranscript: Boolean(ttmlId),
      mtimeMs: Number(r.ZLASTDATEPLAYED || 0),
    });
  }

  results.sort((a, b) =>
    Number(b.hasTranscript) - Number(a.hasTranscript)
    || Number(b.hasAppleTranscript) - Number(a.hasAppleTranscript)
    || (b.mtimeMs || 0) - (a.mtimeMs || 0)
  );
  return {
    episodes: results,
    permissionRequired: permissionRequired && !results.length,
    errorDetail,
  };
}

/* Detect local Whisper: supports whisper.cpp OR Python openai-whisper (~/.local/bin/whisper). */
function findLocalWhisper() {
  const home = os.homedir();
  const cppBins = [
    path.join(home, 'whisper.cpp', 'build', 'bin', 'whisper-cli'),
    path.join(home, 'whisper.cpp', 'main'),
    '/opt/homebrew/bin/whisper-cli',
    '/usr/local/bin/whisper-cli',
  ];
  const cppBin = cppBins.find(b => { try { fs.accessSync(b, fs.constants.X_OK); return true; } catch { return false; } });
  const modelDirs = [
    path.join(home, 'whisper.cpp', 'models'),
    path.join(home, 'models'),
    path.join(home, '.wordpaper', 'models'),
  ];
  let cppModel = '';
  for (const d of modelDirs) {
    try {
      const found = fs.readdirSync(d).find(f => /^ggml-.*\.bin$/i.test(f));
      if (found) { cppModel = path.join(d, found); break; }
    } catch {}
  }
  if (cppBin && cppModel) return { kind: 'cpp', bin: cppBin, model: cppModel };

  const pyBins = [
    path.join(home, '.local', 'bin', 'whisper'),
    '/opt/homebrew/bin/whisper',
    '/usr/local/bin/whisper',
  ];
  const pyBin = pyBins.find(b => { try { fs.accessSync(b, fs.constants.X_OK); return true; } catch { return false; } });
  if (pyBin) {
    // Prefer already-cached whisper model in ~/.cache/whisper/ (e.g. tiny.pt / base.pt / small.pt)
    let modelName = 'tiny';
    try {
      const cached = fs.readdirSync(path.join(home, '.cache', 'whisper')).filter(f => f.endsWith('.pt'));
      for (const pref of ['base.pt', 'small.pt', 'tiny.pt']) {
        if (cached.includes(pref)) { modelName = pref.replace(/\.pt$/, ''); break; }
      }
    } catch {}
    return { kind: 'python', bin: pyBin, model: modelName };
  }
  return null;
}

function findFfmpeg() {
  const cands = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'];
  return cands.find(b => { try { fs.accessSync(b, fs.constants.X_OK); return true; } catch { return false; } }) || '';
}

/* Streaming chunked Whisper: extract a [startSec, startSec+durationSec] mono 16k WAV directly from
 * a local file OR remote HTTP/HTTPS MP3 URL and transcribe it with local Whisper (~4-6s for 45s!). */
function transcribeAudioChunk(audioSource, startSec, durationSec) {
  return new Promise((resolve, reject) => {
    const ff = findFfmpeg();
    const w = findLocalWhisper();
    if (!ff || !w) {
      return reject(Object.assign(new Error('未检测到 ffmpeg 或本机 Whisper'), { code: 'whisper_missing', status: 409 }));
    }
    const env = Object.assign({}, process.env, {
      PATH: `/opt/homebrew/bin:/usr/local/bin:${os.homedir()}/.local/bin:${process.env.PATH || '/usr/bin:/bin'}`,
    });
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp_wchunk_'));
    const wavPath = path.join(outDir, 'chunk.wav');
    const clean = () => { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {} };
    const ffArgs = [
      '-y', '-loglevel', 'error',
      '-ss', String(Math.max(0, Number(startSec) || 0)),
      '-t', String(Math.max(10, Number(durationSec) || 60)),
      '-i', String(audioSource),
      '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le',
      wavPath,
    ];
    execFile(ff, ffArgs, { timeout: 60000, env }, (ffErr) => {
      if (ffErr || !fs.existsSync(wavPath)) {
        clean();
        return reject(new Error('提取音频分片失败：' + (ffErr ? ffErr.message : '无音频数据')));
      }
      let wavSize = 0;
      try { wavSize = fs.statSync(wavPath).size; } catch {}
      // 16kHz * 2 bytes/sample = 32000 bytes/sec; < 1.5s audio means we hit EOF
      if (wavSize < 48000) {
        clean();
        return resolve({ cues: [], reachedEnd: true, extractedSec: wavSize / 32000 });
      }
      const extractedSec = wavSize / 32000;
      const reachedEnd = extractedSec < Math.max(5, durationSec * 0.72);
      const finishSrt = (srtText) => {
        const offset = Math.max(0, Number(startSec) || 0);
        const cues = parseSrtOrVtt(srtText).map(c => ({
          ...c,
          startSec: Math.round((c.startSec + offset) * 100) / 100,
          endSec: Math.round((c.endSec + offset) * 100) / 100,
        }));
        clean();
        resolve({ cues, reachedEnd, extractedSec });
      };
      if (w.kind === 'python') {
        execFile(w.bin, [wavPath, '--model', w.model, '--output_format', 'srt', '--output_dir', outDir, '--fp16', 'False'], { timeout: 180000, env }, (wErr) => {
          try {
            const srtFile = fs.readdirSync(outDir).find(f => f.endsWith('.srt'));
            if (wErr || !srtFile) { clean(); return reject(new Error('Whisper 分片转写失败')); }
            finishSrt(fs.readFileSync(path.join(outDir, srtFile), 'utf8'));
          } catch (e) { clean(); reject(e); }
        });
      } else {
        const outBase = path.join(outDir, 'out');
        execFile(w.bin, ['-m', w.model, '-f', wavPath, '-osrt', '-of', outBase, '-l', 'auto'], { timeout: 180000, env }, (wErr) => {
          try {
            const srtPath = outBase + '.srt';
            if (wErr || !fs.existsSync(srtPath)) { clean(); return reject(new Error('Whisper 分片转写失败')); }
            finishSrt(fs.readFileSync(srtPath, 'utf8'));
          } catch (e) { clean(); reject(e); }
        });
      }
    });
  });
}

function transcribeWithWhisper(audioPath) {
  return new Promise((resolve, reject) => {
    const w = findLocalWhisper();
    if (!w) {
      return reject(Object.assign(
        new Error('未检测到本机 Whisper（可安装 whisper 或将 ggml-*.bin 放入 ~/models）'),
        { code: 'whisper_missing', status: 409 }
      ));
    }
    const env = Object.assign({}, process.env, {
      PATH: `/opt/homebrew/bin:/usr/local/bin:${os.homedir()}/.local/bin:${process.env.PATH || '/usr/bin:/bin'}`,
    });
    if (w.kind === 'python') {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp_whisper_'));
      execFile(w.bin, [audioPath, '--model', w.model, '--output_format', 'srt', '--output_dir', outDir, '--fp16', 'False'], { timeout: 600000, env }, (wErr) => {
        try {
          const srtFile = fs.readdirSync(outDir).find(f => f.endsWith('.srt'));
          if (wErr || !srtFile) {
            return reject(Object.assign(new Error('本机 Whisper 字幕提取失败：' + (wErr ? wErr.message : '未生成字幕')), { status: 500 }));
          }
          const srt = fs.readFileSync(path.join(outDir, srtFile), 'utf8');
          resolve(parseSrtOrVtt(srt));
        } catch (e) { reject(e); }
        finally { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {} }
      });
      return;
    }
    const wavTmp = path.join(os.tmpdir(), `wp_pod_${Date.now()}.wav`);
    const outBase = path.join(os.tmpdir(), `wp_pod_${Date.now()}_out`);
    execFile('/opt/homebrew/bin/ffmpeg', ['-y', '-i', audioPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavTmp], { timeout: 180000, env }, (ffErr) => {
      if (ffErr) {
        try { fs.unlinkSync(wavTmp); } catch {}
        return reject(Object.assign(new Error('音频转码失败：' + ffErr.message), { status: 500 }));
      }
      execFile(w.bin, ['-m', w.model, '-f', wavTmp, '-osrt', '-of', outBase, '-l', 'auto'], { timeout: 600000, env }, (wErr) => {
        try { fs.unlinkSync(wavTmp); } catch {}
        const srtPath = outBase + '.srt';
        if (wErr || !fs.existsSync(srtPath)) {
          try { fs.unlinkSync(srtPath); } catch {}
          return reject(Object.assign(new Error('本地转写失败：' + (wErr ? wErr.message : '未生成字幕')), { status: 500 }));
        }
        try {
          const srt = fs.readFileSync(srtPath, 'utf8');
          fs.unlinkSync(srtPath);
          resolve(parseSrtOrVtt(srt));
        } catch (e) { reject(e); }
      });
    });
  });
}

function createPodcastStore(dataDir) {
  const dir = path.join(dataDir, 'media', 'podcasts');
  const audioDir = path.join(dir, 'audio');
  fs.mkdirSync(audioDir, { recursive: true, mode: 0o700 });

  function filePath(id) {
    const safe = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safe) throw new Error('invalid podcast id');
    return path.join(dir, safe + '.json');
  }

  function summarizePodcast(doc) {
    return {
      id: doc.id,
      title: doc.title,
      showTitle: doc.showTitle || '本地播客',
      source: doc.source || 'local',
      audioPath: doc.audioPath || '',
      audioUrl: doc.audioUrl || '',
      hasAudio: Boolean((doc.audioPath && fs.existsSync(doc.audioPath)) || doc.audioUrl),
      durationSec: Number(doc.durationSec) || 0,
      cueCount: (doc.cues || []).length,
      displayMode: doc.displayMode || 'bilingual',
      targetLang: doc.targetLang || 'zh',
      vocabLibrary: doc.vocabLibrary || 'ielts',
      translatedLangs: Object.keys((doc.cues && doc.cues[0] && doc.cues[0].translations) || {}),
      vocabSummary: doc.vocabMatch ? {
        uniqueCount: doc.vocabMatch.uniqueCount || 0,
        totalHits: doc.vocabMatch.totalHits || 0,
      } : { uniqueCount: 0, totalHits: 0 },
      updatedAt: doc.updatedAt || doc.createdAt || 0,
    };
  }

  function list() {
    let names;
    try { names = fs.readdirSync(dir); } catch { return []; }
    const out = [];
    for (const n of names) {
      if (!n.endsWith('.json')) continue;
      try {
        const doc = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
        out.push(summarizePodcast(doc));
      } catch {}
    }
    return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function get(id) {
    try { return JSON.parse(fs.readFileSync(filePath(id), 'utf8')); }
    catch { return null; }
  }

  function save(doc) {
    doc.updatedAt = Date.now();
    const target = filePath(doc.id);
    const tmp = target + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(doc));
    fs.renameSync(tmp, target);
    return doc;
  }

  function remove(id) {
    const doc = get(id);
    if (doc && doc.ownedAudio && doc.audioPath && doc.audioPath.startsWith(audioDir)) {
      try { fs.unlinkSync(doc.audioPath); } catch {}
    }
    try { fs.unlinkSync(filePath(id)); return true; } catch { return false; }
  }

  function importPodcast({
    source = 'local',
    title,
    showTitle,
    audioPath,
    audioUrl,
    audioBase64,
    audioFileName,
    ttmlPath,
    subtitleText,
    subtitleFileName,
    durationSec = 0,
    vocabLibrary = 'ielts',
    customWords = [],
    targetLang = 'zh',
  }) {
    const id = 'pod_' + crypto.randomBytes(6).toString('hex');
    let finalAudioPath = '';
    let ownedAudio = false;

    if (audioPath) {
      const resolved = path.resolve(String(audioPath));
      if (!fs.existsSync(resolved)) throw Object.assign(new Error('找不到指定的播客音频文件'), { status: 404 });
      finalAudioPath = resolved;
    } else if (audioBase64) {
      const ext = path.extname(String(audioFileName || '.mp3')).toLowerCase() || '.mp3';
      finalAudioPath = path.join(audioDir, `${id}${ext}`);
      fs.writeFileSync(finalAudioPath, Buffer.from(audioBase64, 'base64'));
      ownedAudio = true;
    }

    let cues = [];
    if (subtitleText && String(subtitleText).trim()) {
      cues = parseSubtitleContent(subtitleText, subtitleFileName || '');
    } else if (ttmlPath && fs.existsSync(ttmlPath)) {
      cues = parseTtml(fs.readFileSync(ttmlPath, 'utf8'));
    }

    const fullText = cues.map(c => c.text).join('\n');
    const libWords = vocabMatcher.loadLibraryWords(vocabLibrary, customWords);
    const vocabMatch = vocabMatcher.matchVocabulary(fullText, libWords);

    const doc = {
      id,
      title: String(title || audioFileName || subtitleFileName || '未命名播客').replace(/\.(mp3|m4a|wav|srt|vtt|ttml)$/i, '').trim(),
      showTitle: String(showTitle || (source === 'apple-podcasts' ? 'Apple 播客' : '本地播客')).trim(),
      source,
      audioPath: finalAudioPath,
      audioUrl: String(audioUrl || '').trim(),
      ownedAudio,
      durationSec: Number(durationSec) || (cues.length ? Math.ceil(cues[cues.length - 1].endSec) : 0),
      displayMode: 'bilingual',
      targetLang: targetLang || 'zh',
      vocabLibrary,
      cues,
      vocabMatch,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    save(doc);
    return doc;
  }

  function attachSubtitles(id, subtitleText, subtitleFileName, customWords = []) {
    const doc = get(id);
    if (!doc) return null;
    const cues = parseSubtitleContent(subtitleText, subtitleFileName);
    if (!cues.length) throw Object.assign(new Error('字幕文件里没有解析出有效台词'), { status: 400 });
    doc.cues = cues;
    if (!doc.durationSec && cues.length) doc.durationSec = Math.ceil(cues[cues.length - 1].endSec);
    const libWords = vocabMatcher.loadLibraryWords(doc.vocabLibrary || 'ielts', customWords);
    doc.vocabMatch = vocabMatcher.matchVocabulary(cues.map(c => c.text).join('\n'), libWords);
    return save(doc);
  }

  function rematchVocab(id, vocabLibrary, customWords = []) {
    const doc = get(id);
    if (!doc) return null;
    const fullText = (doc.cues || []).map(c => {
      const tr = c.translations && c.translations[doc.targetLang] ? c.translations[doc.targetLang] : '';
      return tr ? c.text + '\n' + tr : c.text;
    }).join('\n');
    const libWords = vocabMatcher.loadLibraryWords(vocabLibrary, customWords);
    doc.vocabLibrary = vocabLibrary;
    doc.vocabMatch = vocabMatcher.matchVocabulary(fullText, libWords);
    return save(doc);
  }

  return { list, get, save, remove, importPodcast, attachSubtitles, rematchVocab, summarizePodcast };
}

function resolveAppleEpisodeByUuid(uuid) {
  const clean = String(uuid || '').trim();
  if (!/^[0-9A-Fa-f]{8}-[0-9A-Fa-f-]{20,}$/.test(clean)) return null;
  let db = null;
  try {
    if (!fs.existsSync(APPLE_PODCASTS_DB)) return null;
    db = new DatabaseSync('file:' + encodeURI(APPLE_PODCASTS_DB) + '?immutable=1', { readOnly: true });
    const row = db.prepare(`
      SELECT e.ZUUID, e.ZTITLE, p.ZTITLE AS SHOW_TITLE, p.ZFEEDURL, m.ZDURATION, m.ZTRANSCRIPTIDENTIFIER,
             m.ZREMOTEURL, e.ZSTORETRACKID
      FROM ZMTEPISODE e
      LEFT JOIN ZMTPODCAST p ON e.ZPODCAST = p.Z_PK
      LEFT JOIN ZMTMEDIAENCLOSURE m ON e.ZCURRENTMEDIAENCLOSURE = m.Z_PK
      WHERE UPPER(e.ZUUID) = UPPER(?)
      LIMIT 1
    `).get(clean);
    if (!row) return null;
    const ttmlFiles = findCachedTtmlFiles();
    const trackId = row.ZSTORETRACKID ? String(row.ZSTORETRACKID) : '';
    const ttmlId = row.ZTRANSCRIPTIDENTIFIER ? String(row.ZTRANSCRIPTIDENTIFIER) : '';
    const matchedTtml = ttmlFiles.find(f => (ttmlId && f.includes(ttmlId)) || (trackId && f.includes(trackId))) || '';
    return {
      uuid: row.ZUUID,
      title: row.ZTITLE || clean,
      showTitle: row.SHOW_TITLE || 'Apple 播客',
      feedUrl: row.ZFEEDURL || '',
      audioUrl: row.ZREMOTEURL || '',
      durationSec: Math.round(Number(row.ZDURATION) || 0),
      ttmlPath: matchedTtml,
      hasTranscriptId: Boolean(ttmlId),
    };
  } catch {
    return null;
  } finally {
    try { if (db) db.close(); } catch {}
  }
}

function resolveAppleEpisodeByTrackId(trackId) {
  const clean = String(trackId || '').trim().replace(/\D/g, '');
  if (clean.length < 6) return null;
  const ttmlFiles = findCachedTtmlFiles();
  const directTtml = ttmlFiles.find(f => f.includes(clean)) || '';
  let db = null;
  try {
    if (!fs.existsSync(APPLE_PODCASTS_DB)) {
      return directTtml ? { trackId: clean, ttmlPath: directTtml } : null;
    }
    db = new DatabaseSync('file:' + encodeURI(APPLE_PODCASTS_DB) + '?immutable=1', { readOnly: true });
    const row = db.prepare(`
      SELECT e.ZUUID, e.ZTITLE, p.ZTITLE AS SHOW_TITLE, p.ZFEEDURL, m.ZDURATION, m.ZTRANSCRIPTIDENTIFIER,
             m.ZREMOTEURL, e.ZSTORETRACKID, m.ZLOCALURL
      FROM ZMTEPISODE e
      LEFT JOIN ZMTPODCAST p ON e.ZPODCAST = p.Z_PK
      LEFT JOIN ZMTMEDIAENCLOSURE m ON e.ZCURRENTMEDIAENCLOSURE = m.Z_PK
      WHERE CAST(e.ZSTORETRACKID AS TEXT) = ?
      LIMIT 1
    `).get(clean);
    if (!row) return directTtml ? { trackId: clean, ttmlPath: directTtml } : null;
    const ttmlId = row.ZTRANSCRIPTIDENTIFIER ? String(row.ZTRANSCRIPTIDENTIFIER) : '';
    const matchedTtml = ttmlFiles.find(f => (ttmlId && f.includes(ttmlId)) || f.includes(clean)) || directTtml;
    let localAudio = '';
    if (row.ZUUID) {
      for (const ext of ['.mp3', '.m4a', '.wav', '.aac', '.ogg']) {
        const cand = path.join(APPLE_PODCASTS_CACHE, `${row.ZUUID}${ext}`);
        if (fs.existsSync(cand)) { localAudio = cand; break; }
      }
    }
    return {
      uuid: row.ZUUID || '',
      trackId: clean,
      title: row.ZTITLE || '',
      showTitle: row.SHOW_TITLE || '',
      feedUrl: row.ZFEEDURL || '',
      audioPath: localAudio,
      audioUrl: row.ZREMOTEURL || '',
      durationSec: Math.round(Number(row.ZDURATION) || 0),
      ttmlPath: matchedTtml,
      hasTranscriptId: Boolean(ttmlId),
    };
  } catch {
    return directTtml ? { trackId: clean, ttmlPath: directTtml } : null;
  } finally {
    try { if (db) db.close(); } catch {}
  }
}

module.exports = {
  scanApplePodcasts,
  resolveAppleEpisodeByUuid,
  resolveAppleEpisodeByTrackId,
  parseTtml,
  parseSrtOrVtt,
  parseLrc,
  parseSubtitleContent,
  findFfmpeg,
  findLocalWhisper,
  transcribeAudioChunk,
  transcribeWithWhisper,
  createPodcastStore,
};
