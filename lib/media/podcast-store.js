'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawnSync } = require('child_process');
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

  // Returns { text, words } where words = [[startSec, endSec, token], ...] from Apple's
  // word-level spans (used for the karaoke-style "current word" highlight).
  function extractWords(fragment) {
    const tokens = [];
    const words = [];
    const wordRe = /<span\b([^>]*podcasts:unit="word"[^>]*)>([\s\S]*?)<\/span>/gi;
    let wm;
    while ((wm = wordRe.exec(fragment)) !== null) {
      const tok = decodeXml(wm[2].replace(/<[^>]+>/g, '')).trim();
      if (!tok) continue;
      tokens.push(tok);
      const b = /\bbegin="([^"]+)"/i.exec(wm[1])?.[1];
      const e = /\bend="([^"]+)"/i.exec(wm[1])?.[1];
      if (b) {
        const s = parseTimestamp(b);
        words.push([Math.round(s * 100) / 100, Math.round((e ? parseTimestamp(e) : s + 0.3) * 100) / 100, tok]);
      }
    }
    if (tokens.length) {
      const text = tokens.join(' ')
        .replace(/\s+([.,!?;:)\]}%'"’”])/g, '$1')
        .replace(/([(\[{‘“])\s+/g, '$1')
        .trim();
      return { text, words: words.length === tokens.length ? words : [] };
    }
    return { text: decodeXml(fragment.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(), words: [] };
  }
  function makeCue(startSec, endSec, parsed) {
    const cue = { id: `c${cues.length + 1}`, startSec, endSec, text: parsed.text, translations: {} };
    if (parsed.words.length) cue.words = parsed.words;
    return cue;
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
            const parsed = extractWords(body);
            if (parsed.text) {
              const startSec = parseTimestamp(sentBegin);
              const endSec = Math.max(startSec + 0.4, parseTimestamp(sentEnd) || (startSec + 4));
              cues.push(makeCue(startSec, endSec, parsed));
              addedFromP += 1;
            }
            sentBodyStart = -1;
          }
        }
      }
      if (addedFromP > 0) continue;
    }

    const parsed = extractWords(pBody);
    if (!parsed.text) continue;
    const startSec = parseTimestamp(pBegin);
    cues.push(makeCue(startSec, Math.max(startSec + 0.4, parseTimestamp(pEnd) || (startSec + 4)), parsed));
  }
  return cues;
}

/* Add word timings to an already-imported Apple episode (older imports kept only sentences).
 * Keeps existing translations; only applies when the sentence count matches exactly. */
function addWordTimingsFromTtml(doc, ttmlPath) {
  if (!doc || !Array.isArray(doc.cues) || !doc.cues.length || !ttmlPath || !fs.existsSync(ttmlPath)) return false;
  const fresh = parseTtml(fs.readFileSync(ttmlPath, 'utf8'));
  if (fresh.length !== doc.cues.length) return false;
  let added = 0;
  fresh.forEach((c, i) => {
    if (c.words && c.words.length && doc.cues[i].text === c.text) { doc.cues[i].words = c.words; added += 1; }
  });
  return added > 0;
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

function isPermissionErr(err) {
  return Boolean(err && (
    err.code === 'EPERM' || err.code === 'EACCES'
    || /unable to open|Operation not permitted|not authorized/i.test(String(err.message || ''))
  ));
}

let cachedSigCheck = { at: 0, appPath: '', state: 'unknown' };
function checkBundleSignatureState() {
  if (process.platform !== 'darwin' || !fs.existsSync('/usr/bin/codesign')) return 'unknown';
  const bundleFromDir = path.resolve(__dirname, '..', '..', '..', '..');
  const appPath = [
    process.env.WORDPAPER_NATIVE_APP_PATH,
    process.env.WORDPAPER_APP_BUNDLE,
    bundleFromDir.endsWith('.app') ? bundleFromDir : '',
    '/Applications/WordPaper.app',
  ].find(p => p && p.endsWith('.app') && fs.existsSync(p)) || '';
  if (!appPath) return 'unknown';
  const now = Date.now();
  if (cachedSigCheck.appPath === appPath && (now - cachedSigCheck.at) < 10000) {
    return cachedSigCheck.state;
  }
  const res = spawnSync('/usr/bin/codesign', ['--verify', '--strict', appPath], { timeout: 3000 });
  const state = res && res.status === 0 ? 'valid' : 'unsigned';
  cachedSigCheck = { at: now, appPath, state };
  return state;
}

/* Open Apple Podcasts MTLibrary.sqlite directly in readOnly mode so live WAL updates
 * (episodes just played or transcripts just clicked in Apple Podcasts) are visible immediately! */
function openApplePodcastsDb() {
  try {
    return new DatabaseSync(APPLE_PODCASTS_DB, { readOnly: true });
  } catch (err) {
    if (isPermissionErr(err)) throw err;
    return new DatabaseSync('file:' + encodeURI(APPLE_PODCASTS_DB) + '?immutable=1', { readOnly: true });
  }
}

function findCachedTtmlFilesWithStatus() {
  const ttmlRoot = path.join(APPLE_PODCASTS_CACHE, 'Assets', 'TTML');
  const out = [];
  let permissionRequired = false;
  if (!fs.existsSync(ttmlRoot)) return { files: out, permissionRequired };
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); }
    catch (err) {
      if (isPermissionErr(err)) permissionRequired = true;
      return;
    }
    for (const ent of entries) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.name.endsWith('.ttml')) out.push(full);
    }
  };
  walk(ttmlRoot);
  return { files: out, permissionRequired };
}

function findCachedTtmlFiles() {
  return findCachedTtmlFilesWithStatus().files;
}

function findCachedShazamSigFiles() {
  const sigRoot = path.join(APPLE_PODCASTS_CACHE, 'Assets', 'ShazamSignatures');
  const out = [];
  if (!fs.existsSync(sigRoot)) return out;
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.name.endsWith('.shazamsignature')) out.push(full);
    }
  };
  walk(sigRoot);
  return out;
}

function findAppleEpisodeShazamSig({ trackId = '', ttmlPath = '', transcriptId = '' } = {}) {
  if (ttmlPath) {
    const mirror = String(ttmlPath)
      .replace('/Assets/TTML/', '/Assets/ShazamSignatures/')
      .replace(/\.ttml$/i, '.shazamsignature');
    if (mirror !== ttmlPath && fs.existsSync(mirror)) return mirror;
  }
  const cleanId = String(trackId || '').replace(/\D/g, '');
  const trStem = transcriptId ? path.basename(String(transcriptId), '.ttml') : '';
  const trDigits = /(\d{8,})/.exec(trStem)?.[1] || '';
  if (!cleanId && !trStem && !trDigits) return '';
  const files = findCachedShazamSigFiles();
  return files.find(f =>
    (trStem && f.includes(trStem))
    || (trDigits && f.includes(trDigits))
    || (cleanId && f.includes(cleanId))
  ) || '';
}

function buildAppleEpisodeUrl(storeCollectionId, storeTrackId, storeCleanUrl = '') {
  const col = storeCollectionId ? String(storeCollectionId).replace(/\D/g, '') : '';
  const trk = storeTrackId ? String(storeTrackId).replace(/\D/g, '') : '';
  const clean = String(storeCleanUrl || '').trim();
  if (clean && /^https?:\/\/podcasts\.apple\.com\//i.test(clean)) {
    const base = clean.split('?')[0].replace(/^https?:\/\//i, 'podcasts://');
    return trk ? `${base}?i=${trk}` : base;
  }
  if (col && trk) return `podcasts://podcasts.apple.com/podcast/id${col}?i=${trk}`;
  if (col) return `podcasts://podcasts.apple.com/podcast/id${col}`;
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

  const ttmlScan = findCachedTtmlFilesWithStatus();
  const ttmlFiles = ttmlScan.files;
  if (ttmlScan.permissionRequired) permissionRequired = true;
  const cachedAudioUuids = audioFiles.map(f => path.basename(f, path.extname(f))).filter(Boolean);
  const cachedTrackIds = ttmlFiles
    .map(f => /(\d{8,})/.exec(path.basename(f))?.[1] || '')
    .filter(Boolean);

  let db = null;
  const metaByUuid = new Map();
  const metaByTrackId = new Map();
  const metaByTtmlId = new Map();
  const recentDbEpisodes = [];

  try {
    if (fs.existsSync(APPLE_PODCASTS_DB)) {
      db = openApplePodcastsDb();
      const baseSelect = `
        SELECT e.ZUUID, e.ZTITLE, p.ZTITLE AS SHOW_TITLE, p.ZFEEDURL, p.ZSTORECOLLECTIONID, p.ZSTORECLEANURL,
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
        if (r.ZTRANSCRIPTIDENTIFIER) {
          const tid = /(\d{8,})/.exec(String(r.ZTRANSCRIPTIDENTIFIER))?.[1];
          if (tid) metaByTtmlId.set(tid, r);
        }
      };
      // 1) Exact metadata lookup for ALL locally cached audio UUIDs and cached TTML IDs (no LIMIT truncation)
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
        // Also match episodes whose ZTRANSCRIPTIDENTIFIER numeric ID differs from ZSTORETRACKID (e.g. #2585!)
        for (const cid of cachedTrackIds) {
          if (metaByTrackId.has(cid) || metaByTtmlId.has(cid)) continue;
          const r = db.prepare(`${baseSelect} WHERE m.ZTRANSCRIPTIDENTIFIER LIKE ? LIMIT 1`).get(`%${cid}%`);
          if (r) indexRow(r);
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
      trackId,
      title: (meta && meta.ZTITLE) || stem,
      showTitle: (meta && meta.SHOW_TITLE) || 'Apple 播客',
      durationSec: Math.round(Number(meta && meta.ZDURATION) || 0),
      sizeMB: Number((st.size / 1048576).toFixed(1)),
      audioPath: full,
      audioUrl: (meta && meta.ZREMOTEURL) || '',
      feedUrl: (meta && meta.ZFEEDURL) || '',
      appleEpisodeUrl: buildAppleEpisodeUrl(meta && meta.ZSTORECOLLECTIONID, trackId, meta && meta.ZSTORECLEANURL),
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
    const fileId = idMatch ? idMatch[1] : '';
    const meta = fileId ? (metaByTrackId.get(fileId) || metaByTtmlId.get(fileId)) : null;
    const trackId = (meta && meta.ZSTORETRACKID ? String(meta.ZSTORETRACKID) : '') || fileId;
    const key = (meta && meta.ZUUID) || path.basename(tf);
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    results.push({
      uuid: key,
      trackId,
      title: (meta && meta.ZTITLE) || `Apple 播客字幕 (${trackId || path.basename(tf, '.ttml')})`,
      showTitle: (meta && meta.SHOW_TITLE) || 'Apple 播客 · 已缓存字幕',
      durationSec: Math.round(Number(meta && meta.ZDURATION) || 0),
      sizeMB: 0,
      audioPath: '',
      audioUrl: (meta && meta.ZREMOTEURL) || '',
      feedUrl: (meta && meta.ZFEEDURL) || '',
      appleEpisodeUrl: buildAppleEpisodeUrl(meta && meta.ZSTORECOLLECTIONID, trackId, meta && meta.ZSTORECLEANURL),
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
      trackId,
      title: String(r.ZTITLE),
      showTitle: String(r.SHOW_TITLE || 'Apple 播客订阅'),
      durationSec: Math.round(Number(r.ZDURATION) || 0),
      sizeMB: 0,
      audioPath: '',
      audioUrl: String(r.ZREMOTEURL || ''),
      feedUrl: String(r.ZFEEDURL || ''),
      appleEpisodeUrl: buildAppleEpisodeUrl(r.ZSTORECOLLECTIONID, trackId, r.ZSTORECLEANURL),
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
  const permFlag = permissionRequired && !results.length;
  return {
    episodes: results,
    permissionRequired: permFlag,
    ...(permFlag ? { signatureState: checkBundleSignatureState() } : {}),
    errorDetail,
  };
}

/* Pure Apple-native official TTML lookup by trackId, audioUrl, or title (reads live WAL). */
function findAppleEpisodeTtml({ trackId = '', audioUrl = '', title = '' } = {}) {
  const cleanId = String(trackId || '').replace(/\D/g, '');
  const ttmlScan = findCachedTtmlFilesWithStatus();
  const ttmlFiles = ttmlScan.files;
  let permissionRequired = Boolean(ttmlScan.permissionRequired);
  if (cleanId) {
    const direct = ttmlFiles.find(f => f.includes(cleanId));
    if (direct) return { ttmlPath: direct, trackId: cleanId, appleEpisodeUrl: '', hasAppleTranscript: true, permissionRequired: false };
  }
  let db = null;
  try {
    if (!fs.existsSync(APPLE_PODCASTS_DB)) {
      return { ttmlPath: '', trackId: cleanId, appleEpisodeUrl: '', hasAppleTranscript: false, permissionRequired };
    }
    db = openApplePodcastsDb();
    const base = `
      SELECT e.ZUUID, e.ZTITLE, p.ZTITLE AS SHOW_TITLE, p.ZFEEDURL, p.ZSTORECOLLECTIONID, p.ZSTORECLEANURL,
             m.ZTRANSCRIPTIDENTIFIER, m.ZREMOTEURL, e.ZSTORETRACKID
      FROM ZMTEPISODE e
      LEFT JOIN ZMTPODCAST p ON e.ZPODCAST = p.Z_PK
      LEFT JOIN ZMTMEDIAENCLOSURE m ON e.ZCURRENTMEDIAENCLOSURE = m.Z_PK
    `;
    let row = null;
    if (cleanId) {
      row = db.prepare(`${base} WHERE CAST(e.ZSTORETRACKID AS TEXT) = ? LIMIT 1`).get(cleanId);
    }
    if (!row && audioUrl) {
      const baseUrl = String(audioUrl).split('?')[0];
      row = db.prepare(`${base} WHERE m.ZREMOTEURL LIKE ? LIMIT 1`).get(`${baseUrl}%`);
    }
    if (!row && title) {
      const cleanTitle = String(title).trim();
      row = db.prepare(`${base} WHERE e.ZTITLE = ? LIMIT 1`).get(cleanTitle)
        || (cleanTitle.length >= 8 ? db.prepare(`${base} WHERE e.ZTITLE LIKE ? ORDER BY COALESCE(e.ZLASTDATEPLAYED, 0) DESC LIMIT 1`).get(`%${cleanTitle.slice(0, 32)}%`) : null);
    }
    if (!row) return { ttmlPath: '', trackId: cleanId, transcriptId: '', appleEpisodeUrl: '', hasAppleTranscript: false, permissionRequired };
    const rTrackId = row.ZSTORETRACKID ? String(row.ZSTORETRACKID) : cleanId;
    const rTtmlId = row.ZTRANSCRIPTIDENTIFIER ? String(row.ZTRANSCRIPTIDENTIFIER) : '';
    const rTtmlStem = rTtmlId ? path.basename(rTtmlId, '.ttml') : '';
    const matched = ttmlFiles.find(f =>
      (rTtmlId && f.includes(rTtmlId))
      || (rTtmlStem && f.includes(rTtmlStem))
      || (rTrackId && f.includes(rTrackId))
    ) || '';
    return {
      ttmlPath: matched,
      trackId: rTrackId,
      transcriptId: rTtmlId,
      feedUrl: row.ZFEEDURL || '',
      hasAppleTranscript: Boolean(matched || rTtmlId),
      appleEpisodeUrl: buildAppleEpisodeUrl(row.ZSTORECOLLECTIONID, rTrackId, row.ZSTORECLEANURL),
      permissionRequired: false,
    };
  } catch (err) {
    if (isPermissionErr(err)) permissionRequired = true;
    return {
      ttmlPath: '',
      trackId: cleanId,
      appleEpisodeUrl: '',
      hasAppleTranscript: false,
      permissionRequired,
      ...(permissionRequired ? { signatureState: checkBundleSignatureState() } : {}),
    };
  } finally {
    try { if (db) db.close(); } catch {}
  }
}

/* Optional zero-bloat fallback detector: checks ONLY whether the user already has whisper-cli + ffmpeg
 * installed on their Mac. WordPaper never bundles Whisper or runs it automatically. */
function findOptionalLocalWhisper() {
  const binCandidates = ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli', '/opt/homebrew/bin/whisper-cpp', '/usr/local/bin/whisper-cpp'];
  const ffmpegCandidates = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'];
  const bin = binCandidates.find(p => fs.existsSync(p)) || '';
  const ffmpeg = ffmpegCandidates.find(p => fs.existsSync(p)) || '';
  if (!bin || !ffmpeg) return null;
  const modelDirs = [
    path.join(os.homedir(), '.cache', 'whisper'),
    path.join(os.homedir(), '.whisper'),
    path.join(os.homedir(), 'Library', 'Application Support', 'WordPaper', 'whisper'),
    '/opt/homebrew/share/whisper-cpp',
    '/usr/local/share/whisper-cpp',
  ];
  let model = '';
  for (const d of modelDirs) {
    try {
      if (!fs.existsSync(d)) continue;
      const hit = fs.readdirSync(d).find(f => /^ggml-.*\.bin$/i.test(f));
      if (hit) { model = path.join(d, hit); break; }
    } catch {}
  }
  if (!model) return null;
  return { bin, ffmpeg, model };
}

function transcribeOptionalFallback(audioSource, opts = {}) {
  return new Promise((resolve, reject) => {
    const tools = findOptionalLocalWhisper();
    if (!tools) return reject(Object.assign(new Error('本机未安装可选兜底工具 whisper-cli / ffmpeg'), { status: 400 }));
    const tmpBase = path.join(os.tmpdir(), `wp_fb_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`);
    const wavPath = tmpBase + '.wav';
    const outPrefix = tmpBase + '_out';
    const startSec = Math.max(0, Number(opts.startSec) || 0);
    const maxSec = Math.max(30, Math.min(600, Number(opts.maxSec) || 180));
    const cleanup = () => {
      for (const f of [wavPath, outPrefix + '.srt']) { try { fs.unlinkSync(f); } catch {} }
    };
    const ffArgs = ['-y', '-ss', String(startSec), '-t', String(maxSec), '-i', String(audioSource), '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath];
    execFile(tools.ffmpeg, ffArgs, { timeout: 90000, maxBuffer: 4 * 1024 * 1024 }, (ffErr) => {
      if (ffErr || !fs.existsSync(wavPath)) {
        cleanup();
        return reject(new Error('音频切片失败，无法兜底转写'));
      }
      const wArgs = ['-m', tools.model, '-f', wavPath, '-osrt', '-of', outPrefix, '-l', 'auto', '-t', String(Math.min(6, Math.max(2, os.cpus().length - 1)))];
      execFile(tools.bin, wArgs, { timeout: 180000, maxBuffer: 8 * 1024 * 1024 }, (wErr) => {
        if (wErr || !fs.existsSync(outPrefix + '.srt')) {
          cleanup();
          return reject(new Error('本机 Whisper 兜底转写失败'));
        }
        try {
          const cues = parseSrtOrVtt(fs.readFileSync(outPrefix + '.srt', 'utf8')).map((c, i) => ({
            ...c,
            id: `c${i + 1}`,
            startSec: Number((c.startSec + startSec).toFixed(2)),
            endSec: Number((c.endSec + startSec).toFixed(2)),
          }));
          cleanup();
          resolve(cues);
        } catch (parseErr) {
          cleanup();
          reject(parseErr);
        }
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
      trackId: doc.trackId || '',
      feedUrl: doc.feedUrl || '',
      appleEpisodeUrl: doc.appleEpisodeUrl || '',
      hasShazamSig: Boolean((doc.shazamSigPath && fs.existsSync(doc.shazamSigPath)) || (doc.trackId && findAppleEpisodeShazamSig({ trackId: doc.trackId }))),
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
    trackId = '',
    feedUrl = '',
    appleEpisodeUrl = '',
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
      trackId: String(trackId || '').replace(/\D/g, ''),
      feedUrl: String(feedUrl || '').trim(),
      appleEpisodeUrl: String(appleEpisodeUrl || '').trim(),
      shazamSigPath: findAppleEpisodeShazamSig({ trackId, ttmlPath }),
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
    db = openApplePodcastsDb();
    const row = db.prepare(`
      SELECT e.ZUUID, e.ZTITLE, p.ZTITLE AS SHOW_TITLE, p.ZFEEDURL, p.ZSTORECOLLECTIONID, p.ZSTORECLEANURL, m.ZDURATION, m.ZTRANSCRIPTIDENTIFIER,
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
      trackId,
      title: row.ZTITLE || clean,
      showTitle: row.SHOW_TITLE || 'Apple 播客',
      feedUrl: row.ZFEEDURL || '',
      appleEpisodeUrl: buildAppleEpisodeUrl(row.ZSTORECOLLECTIONID, trackId, row.ZSTORECLEANURL),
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
    db = openApplePodcastsDb();
    const row = db.prepare(`
      SELECT e.ZUUID, e.ZTITLE, p.ZTITLE AS SHOW_TITLE, p.ZFEEDURL, p.ZSTORECOLLECTIONID, p.ZSTORECLEANURL, m.ZDURATION, m.ZTRANSCRIPTIDENTIFIER,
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
      appleEpisodeUrl: buildAppleEpisodeUrl(row.ZSTORECOLLECTIONID, clean, row.ZSTORECLEANURL),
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

/* What Apple Podcasts is playing (or last played), read from its own library.
 * Apple Podcasts writes the playhead every ~10s while playing and immediately on
 * seek/pause, so "lastPlayed within ~13s" reliably means "playing right now". */
const CORE_DATA_EPOCH_SEC = 978307200;
function readAppleNowPlaying() {
  let db = null;
  try {
    if (!fs.existsSync(APPLE_PODCASTS_DB)) return { ok: true, episode: null };
    db = openApplePodcastsDb();
    const r = db.prepare(`
      SELECT e.ZUUID, e.ZTITLE, p.ZTITLE AS SHOW_TITLE, p.ZFEEDURL, p.ZSTORECOLLECTIONID, p.ZSTORECLEANURL,
             m.ZDURATION, m.ZTRANSCRIPTIDENTIFIER, m.ZREMOTEURL, e.ZSTORETRACKID, e.ZPLAYHEAD, e.ZLASTDATEPLAYED
      FROM ZMTEPISODE e
      LEFT JOIN ZMTPODCAST p ON e.ZPODCAST = p.Z_PK
      LEFT JOIN ZMTMEDIAENCLOSURE m ON e.ZCURRENTMEDIAENCLOSURE = m.Z_PK
      WHERE e.ZLASTDATEPLAYED IS NOT NULL
      ORDER BY e.ZLASTDATEPLAYED DESC
      LIMIT 1
    `).get();
    if (!r) return { ok: true, episode: null };
    const now = Date.now();
    const lastPlayedAt = Math.round((Number(r.ZLASTDATEPLAYED) + CORE_DATA_EPOCH_SEC) * 1000);
    const playhead = Math.max(0, Number(r.ZPLAYHEAD) || 0);
    const playing = (now - lastPlayedAt) >= -2000 && (now - lastPlayedAt) < 13000;
    const trackId = r.ZSTORETRACKID ? String(r.ZSTORETRACKID) : '';
    const transcriptId = r.ZTRANSCRIPTIDENTIFIER ? String(r.ZTRANSCRIPTIDENTIFIER) : '';
    const stem = transcriptId ? path.basename(transcriptId, '.ttml') : '';
    const ttmlPath = findCachedTtmlFiles().find(f => (stem && f.includes(stem)) || (trackId && f.includes(trackId))) || '';
    let audioPath = '';
    if (r.ZUUID) {
      for (const ext of ['.mp3', '.m4a', '.aac']) {
        const cand = path.join(APPLE_PODCASTS_CACHE, `${r.ZUUID}${ext}`);
        if (fs.existsSync(cand)) { audioPath = cand; break; }
      }
    }
    return {
      ok: true,
      episode: {
        uuid: r.ZUUID || '',
        trackId,
        transcriptId,
        title: r.ZTITLE || '',
        showTitle: r.SHOW_TITLE || 'Apple 播客',
        feedUrl: r.ZFEEDURL || '',
        audioUrl: r.ZREMOTEURL || '',
        audioPath,
        durationSec: Math.round(Number(r.ZDURATION) || 0),
        appleEpisodeUrl: buildAppleEpisodeUrl(r.ZSTORECOLLECTIONID, trackId, r.ZSTORECLEANURL),
        ttmlPath,
        playing,
        playhead,
        lastPlayedAt,
        position: playing ? playhead + Math.max(0, now - lastPlayedAt) / 1000 : playhead,
      },
    };
  } catch (err) {
    if (isPermissionErr(err)) return { ok: false, permissionRequired: true, signatureState: checkBundleSignatureState(), episode: null };
    return { ok: false, episode: null, error: String(err && err.message || err) };
  } finally {
    try { if (db) db.close(); } catch {}
  }
}

/* Send a system "pause" to whatever is playing (Apple Podcasts) via the tiny bundled helper. */
function pauseSystemPlayback() {
  return new Promise((resolve) => {
    const candidates = [
      path.join(__dirname, '..', '..', 'bin', 'media-pause'),
      path.join(__dirname, '..', 'native-bin', 'media-pause'),
    ];
    if (process.env.WORDPAPER_BUNDLE_RESOURCES) {
      candidates.push(path.join(process.env.WORDPAPER_BUNDLE_RESOURCES, 'bin', 'media-pause'));
    }
    const bin = candidates.find((candidate) => fs.existsSync(candidate));
    if (process.platform !== 'darwin' || !bin) return resolve(false);
    execFile(bin, [], { timeout: 4000 }, (err, stdout) => resolve(!err && /"ok":true/.test(String(stdout || ''))));
  });
}

module.exports = {
  addWordTimingsFromTtml,
  checkBundleSignatureState,
  readAppleNowPlaying,
  pauseSystemPlayback,
  scanApplePodcasts,
  resolveAppleEpisodeByUuid,
  resolveAppleEpisodeByTrackId,
  parseTtml,
  parseSrtOrVtt,
  parseLrc,
  parseSubtitleContent,
  findAppleEpisodeTtml,
  findAppleEpisodeShazamSig,
  findOptionalLocalWhisper,
  transcribeOptionalFallback,
  createPodcastStore,
};
