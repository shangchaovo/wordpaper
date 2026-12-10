'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VOICES = [
  { id:'aria', name:'Aria', voice:'en-US-AriaNeural', accent:'美式英语', tone:'清澈 · 亲切', gender:'女声', color:'rose' },
  { id:'guy', name:'Guy', voice:'en-US-GuyNeural', accent:'美式英语', tone:'温暖 · 沉稳', gender:'男声', color:'sage' },
  { id:'sonia', name:'Sonia', voice:'en-GB-SoniaNeural', accent:'英式英语', tone:'柔和 · 从容', gender:'女声', color:'lilac' },
  { id:'ryan', name:'Ryan', voice:'en-GB-RyanNeural', accent:'英式英语', tone:'明朗 · 自然', gender:'男声', color:'amber' },
];
const SAMPLE = 'Every little step brings you closer to your goal.';
function voiceById(id) { return VOICES.find(v => v.id === id) || null; }
function cueAtTime(cues, time) {
  for (var i = 0; i < cues.length; i++) {
    if (cues[i].start > time) return null;
    if (time >= cues[i].start && time < cues[i].end) return cues[i];
  }
  return null;
}

// Map spoken boundaries back to UTF-16 character ranges. Normalization tolerates
// typographic apostrophes, punctuation, entities and accents without guessing a
// timestamp. Searching forward disambiguates repeated words.
function alignWordCues(text, boundaries) {
  let normalized = '', cursor = 0, offset = 0;
  const positions = [];
  const normalize = s => String(s).normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  for (const ch of text) {
    const normalizedChar = normalize(ch);
    normalized += normalizedChar;
    for (let i=0;i<normalizedChar.length;i++) positions.push({start:offset,end:offset+ch.length});
    offset += ch.length;
  }
  const cues = [];
  for (const boundary of boundaries || []) {
    const word = normalize(boundary.text || '');
    const start = Number(boundary.start), end = Number(boundary.end);
    if (!word || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) continue;
    const at = normalized.indexOf(word,cursor);
    if (at < 0 || !positions[at+word.length-1]) continue;
    const from = positions[at].start, to = positions[at+word.length-1].end;
    cues.push({start,end,from,to,text:text.slice(from,to)});
    cursor = at + word.length;
  }
  return cues.sort((a,b)=>a.start-b.start);
}

function defaultSpeechRuntimeDir() {
  const local = path.join(__dirname, 'tts-runtime', process.arch);
  if (fs.existsSync(path.join(local, 'bin', 'python3'))) return local;
  if (process.env.WORDPAPER_BUNDLE_RESOURCES) {
    const bundled = path.join(process.env.WORDPAPER_BUNDLE_RESOURCES, 'lib', 'tts-runtime', process.arch);
    if (fs.existsSync(path.join(bundled, 'bin', 'python3'))) return bundled;
  }
  return local;
}

const DEFAULT_MAX_CACHE_BYTES = 100 * 1024 * 1024;
const DEFAULT_MAX_CACHE_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_PRUNE_INTERVAL_MS = 10 * 60 * 1000;

function createSpeechService({
  cacheDir,
  edgeBin = '',
  execFile,
  runtimeDir = defaultSpeechRuntimeDir(),
  rate = '+0%',
  maxCacheBytes = DEFAULT_MAX_CACHE_BYTES,
  maxCacheAgeMs = DEFAULT_MAX_CACHE_AGE_MS,
  pruneIntervalMs = DEFAULT_PRUNE_INTERVAL_MS,
}) {
  const pending = new Map();
  let sequence = 0;
  let lastPruneAt = 0;
  let pruneRunning = false;

  async function pruneCache(now = Date.now()) {
    if (pruneRunning || !cacheDir) return { removed: 0, totalBytes: 0 };
    pruneRunning = true;
    lastPruneAt = now;
    try {
      let names;
      try { names = await fs.promises.readdir(cacheDir); } catch { return { removed: 0, totalBytes: 0 }; }
      const groups = new Map(); // stem -> { files: [], size, mtimeMs }
      for (const name of names) {
        if (!/^[a-f0-9]{64}\.(?:mp3|json)$/.test(name)) continue;
        const stem = name.slice(0, 64);
        const full = path.join(cacheDir, name);
        if (pending.has(path.join(cacheDir, stem + '.json'))) continue;
        let st;
        try { st = await fs.promises.stat(full); } catch { continue; }
        if (!st.isFile()) continue;
        let g = groups.get(stem);
        if (!g) { g = { stem, files: [], size: 0, mtimeMs: 0 }; groups.set(stem, g); }
        g.files.push(full);
        g.size += st.size;
        if (st.mtimeMs > g.mtimeMs) g.mtimeMs = st.mtimeMs;
      }
      const list = Array.from(groups.values()).sort((a, b) => a.mtimeMs - b.mtimeMs);
      let totalBytes = list.reduce((sum, g) => sum + g.size, 0);
      let removed = 0;
      const keep = [];
      for (const g of list) {
        if (maxCacheAgeMs > 0 && (now - g.mtimeMs) > maxCacheAgeMs) {
          for (const f of g.files) { try { await fs.promises.unlink(f); } catch {} }
          totalBytes -= g.size;
          removed += 1;
        } else {
          keep.push(g);
        }
      }
      for (const g of keep) {
        if (maxCacheBytes <= 0 || totalBytes <= maxCacheBytes) break;
        for (const f of g.files) { try { await fs.promises.unlink(f); } catch {} }
        totalBytes -= g.size;
        removed += 1;
      }
      return { removed, totalBytes: Math.max(0, totalBytes) };
    } finally {
      pruneRunning = false;
    }
  }

  function schedulePrune() {
    const now = Date.now();
    if (pruneRunning || (pruneIntervalMs > 0 && (now - lastPruneAt) < pruneIntervalMs)) return;
    lastPruneAt = now;
    const t = setTimeout(() => { pruneCache().catch(() => {}); }, 0);
    if (t.unref) t.unref();
  }
  const bundledPython = path.join(runtimeDir, 'bin', 'python3');
  const python = fs.existsSync(bundledPython) ? bundledPython : path.join(path.dirname(edgeBin), 'python');
  const available = () => fs.existsSync(python) && (python === bundledPython || fs.existsSync(edgeBin));
  function cacheFile(text, selection) {
    const identity = typeof selection === 'string' ? ['word-boundary-v1', selection, rate, text]
      : ['api-speech-v1', selection.userId, selection.baseUrl, selection.model, selection.voice, text];
    const key = crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    return path.join(cacheDir, key + '.json');
  }
  function prepare(text, selection, done) {
    text = String(text || '').trim();
    const remote = selection && typeof selection === 'object';
    const voiceId = remote ? selection.id : selection;
    const voice = remote ? selection : voiceById(voiceId);
    if (!voice || !text) return done(new Error('invalid speech request'));
    const metaFile = cacheFile(text, selection), file = metaFile.slice(0,-5) + '.mp3';
    try {
      const data = JSON.parse(fs.readFileSync(metaFile,'utf8'));
      if (data.text === text && data.file === file && Array.isArray(data.cues) && fs.statSync(file).size > 0) {
        done(null, { ...data, voiceId }); return;
      }
    } catch {}
    if (pending.has(metaFile)) { pending.get(metaFile).push(done); return; }
    pending.set(metaFile, [done]);
    const temp = file + '.' + process.pid + '.' + (++sequence);
    const rawMetadata = temp + '.json', mp3 = temp + '.mp3';
    async function synthesize() {
      fs.mkdirSync(cacheDir,{recursive:true,mode:0o700});
      let cues = [];
      if (remote) {
        const audio = await require('./speech-provider').generateSpeech(selection, text);
        fs.writeFileSync(mp3, audio, {mode:0o600});
      } else {
        if (!available()) throw new Error('微软语音运行时不可用');
        await new Promise((resolve,reject) => execFile(python,
          [path.join(__dirname,'tts_edge.py'),voice.voice,rate,text,mp3,rawMetadata],
          {timeout:25000}, err => err ? reject(err) : resolve()));
        cues = alignWordCues(text, JSON.parse(fs.readFileSync(rawMetadata,'utf8')).cues);
      }
      if (!fs.statSync(mp3).size) throw new Error('empty speech audio');
      const data = {file,voiceId,text,cues,fallback:false};
      fs.writeFileSync(rawMetadata, JSON.stringify(data), {mode:0o600});
      fs.renameSync(mp3, file);
      fs.renameSync(rawMetadata, metaFile);
      schedulePrune();
      return data;
    }
    function settle(error, data) {
      for (const tempFile of [mp3,rawMetadata]) { try { fs.unlinkSync(tempFile); } catch {} }
      const callbacks = pending.get(metaFile);
      pending.delete(metaFile);
      for (const callback of callbacks) callback(error, data);
    }
    synthesize().then(data => settle(null,data), err => settle(err));
  }
  return {prepare,available,cacheFile,pruneCache};
}

module.exports = { VOICES, SAMPLE, voiceById, alignWordCues, cueAtTime, createSpeechService };
