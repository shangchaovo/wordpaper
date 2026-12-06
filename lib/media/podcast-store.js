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

/* Parse Apple Podcasts TTML (sentence spans or <p> paragraphs). */
function parseTtml(xml) {
  const src = String(xml || '');
  const cues = [];
  const sentRe = /<span\b[^>]*podcasts:unit="sentence"[^>]*begin="([^"]+)"[^>]*end="([^"]+)"[^>]*>([\s\S]*?)<\/span>(?=\s*(?:<span\b[^>]*podcasts:unit="sentence"|<\/p>))/gi;
  // Because nested word <span>s exist inside sentence <span>, match <p> blocks cleanly first!
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let m;
  while ((m = pRe.exec(src)) !== null) {
    const attrs = m[1];
    const body = m[2];
    const begin = /\bbegin="([^"]+)"/i.exec(attrs)?.[1];
    const end = /\bend="([^"]+)"/i.exec(attrs)?.[1];
    // Extract sentence spans if present, else whole <p>
    const words = [];
    const wordRe = /<span\b[^>]*podcasts:unit="word"[^>]*>([\s\S]*?)<\/span>/gi;
    let wm;
    while ((wm = wordRe.exec(body)) !== null) {
      const tok = decodeXml(wm[1].replace(/<[^>]+>/g, '')).trim();
      if (tok) words.push(tok);
    }
    const text = words.length
      ? words.join(' ').replace(/\s+([.,!?;:])/g, '$1')
      : decodeXml(body.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    cues.push({
      id: `c${cues.length + 1}`,
      startSec: parseTimestamp(begin),
      endSec: parseTimestamp(end) || (parseTimestamp(begin) + 4),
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

function scanApplePodcasts() {
  if (!fs.existsSync(APPLE_PODCASTS_CACHE)) return { episodes: [], permissionRequired: false };
  let audioFiles = [];
  try {
    audioFiles = fs.readdirSync(APPLE_PODCASTS_CACHE)
      .filter(n => /\.(mp3|m4a|wav|aac|ogg)$/i.test(n))
      .map(n => path.join(APPLE_PODCASTS_CACHE, n));
  } catch (err) {
    const perm = Boolean(err && (err.code === 'EPERM' || err.code === 'EACCES'));
    return { episodes: [], permissionRequired: perm };
  }

  const ttmlFiles = findCachedTtmlFiles();
  let db = null;
  const metaByUuid = new Map();
  try {
    if (fs.existsSync(APPLE_PODCASTS_DB)) {
      db = new DatabaseSync(APPLE_PODCASTS_DB, { readOnly: true });
      const rows = db.prepare(`
        SELECT e.ZUUID, e.ZTITLE, p.ZTITLE AS SHOW_TITLE, m.ZDURATION, m.ZTRANSCRIPTIDENTIFIER, e.ZSTORETRACKID
        FROM ZMTEPISODE e
        LEFT JOIN ZMTPODCAST p ON e.ZPODCAST = p.Z_PK
        LEFT JOIN ZMTMEDIAENCLOSURE m ON e.ZCURRENTMEDIAENCLOSURE = m.Z_PK
      `).all();
      for (const r of rows) {
        if (r.ZUUID) metaByUuid.set(String(r.ZUUID), r);
      }
    }
  } catch {}
  finally { try { if (db) db.close(); } catch {} }

  const results = [];
  for (const full of audioFiles) {
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (st.size < 16 * 1024) continue;
    const stem = path.basename(full, path.extname(full));
    const meta = metaByUuid.get(stem);
    const trackId = meta && meta.ZSTORETRACKID ? String(meta.ZSTORETRACKID) : '';
    const ttmlId = meta && meta.ZTRANSCRIPTIDENTIFIER ? String(meta.ZTRANSCRIPTIDENTIFIER) : '';
    const matchedTtml = ttmlFiles.find(f => (ttmlId && f.includes(ttmlId)) || (trackId && f.includes(trackId))) || '';
    results.push({
      uuid: stem,
      title: (meta && meta.ZTITLE) || stem,
      showTitle: (meta && meta.SHOW_TITLE) || 'Apple 播客',
      durationSec: Math.round(Number(meta && meta.ZDURATION) || 0),
      sizeMB: Number((st.size / 1048576).toFixed(1)),
      audioPath: full,
      ttmlPath: matchedTtml,
      hasTranscript: Boolean(matchedTtml),
      mtimeMs: st.mtimeMs,
    });
  }
  return { episodes: results.sort((a, b) => b.mtimeMs - a.mtimeMs), permissionRequired: false };
}

/* Optional local whisper.cpp transcription when available on machine. */
function findLocalWhisper() {
  const home = os.homedir();
  const bins = [
    path.join(home, 'whisper.cpp', 'build', 'bin', 'whisper-cli'),
    path.join(home, 'whisper.cpp', 'main'),
    '/opt/homebrew/bin/whisper-cli',
    '/usr/local/bin/whisper-cli',
  ];
  const bin = bins.find(b => { try { fs.accessSync(b, fs.constants.X_OK); return true; } catch { return false; } });
  const modelDirs = [
    path.join(home, 'whisper.cpp', 'models'),
    path.join(home, 'models'),
    path.join(home, '.wordpaper', 'models'),
  ];
  let model = '';
  for (const d of modelDirs) {
    try {
      const found = fs.readdirSync(d).find(f => /^ggml-.*\.bin$/i.test(f));
      if (found) { model = path.join(d, found); break; }
    } catch {}
  }
  return bin && model ? { bin, model } : null;
}

function transcribeWithWhisper(audioPath) {
  return new Promise((resolve, reject) => {
    const w = findLocalWhisper();
    if (!w) {
      return reject(Object.assign(
        new Error('未检测到本地 Whisper 模型（可导入 .srt/.vtt/.ttml 字幕，或将 ggml-*.bin 放入 ~/models）'),
        { code: 'whisper_missing', status: 409 }
      ));
    }
    const wavTmp = path.join(os.tmpdir(), `wp_pod_${Date.now()}.wav`);
    const outBase = path.join(os.tmpdir(), `wp_pod_${Date.now()}_out`);
    execFile('/opt/homebrew/bin/ffmpeg', ['-y', '-i', audioPath, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wavTmp], { timeout: 180000 }, (ffErr) => {
      if (ffErr) {
        try { fs.unlinkSync(wavTmp); } catch {}
        return reject(Object.assign(new Error('音频转码失败：' + ffErr.message), { status: 500 }));
      }
      execFile(w.bin, ['-m', w.model, '-f', wavTmp, '-osrt', '-of', outBase, '-l', 'auto'], { timeout: 600000 }, (wErr) => {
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
      hasAudio: Boolean(doc.audioPath && fs.existsSync(doc.audioPath)),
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

module.exports = {
  scanApplePodcasts,
  parseTtml,
  parseSrtOrVtt,
  parseLrc,
  parseSubtitleContent,
  findLocalWhisper,
  transcribeWithWhisper,
  createPodcastStore,
};
