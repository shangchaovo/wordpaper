'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const LIBRARY_FILES = {
  chuzhong: 'words_chuzhong.json',
  gaozhong: 'words_gaozhong.json',
  cet4: 'words_cet4.json',
  cet6: 'words_cet6.json',
  kaoyan: 'words_kaoyan.json',
  ielts: 'words_ielts.json',
  toefl: 'words_toefl.json',
  gre: 'words_gre.json',
  jlpt_n5: 'words_jlpt_n5.json',
  jlpt_n4: 'words_jlpt_n4.json',
  spanish: 'words_spanish.json',
  french: 'words_french.json',
};

const libraryCache = new Map();

function loadLibraryWords(libraryId, customWords) {
  if (libraryId === 'custom') {
    return Array.isArray(customWords) ? customWords : [];
  }
  const file = LIBRARY_FILES[libraryId] || LIBRARY_FILES.ielts;
  if (libraryCache.has(file)) return libraryCache.get(file);
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8'));
    const list = Array.isArray(raw) ? raw : [];
    libraryCache.set(file, list);
    return list;
  } catch {
    return [];
  }
}

/* Lightweight English inflection -> base candidates (zero dependencies). */
function candidateStems(token) {
  const w = token.toLowerCase();
  const out = [w];
  if (w.length < 4) return out;
  if (w.endsWith('ies') && w.length > 4) out.push(w.slice(0, -3) + 'y');
  if (w.endsWith('ied') && w.length > 4) out.push(w.slice(0, -3) + 'y');
  if (w.endsWith('ves') && w.length > 4) {
    out.push(w.slice(0, -3) + 'f', w.slice(0, -3) + 'fe');
  }
  if (w.endsWith('es') && w.length > 4) out.push(w.slice(0, -2));
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) out.push(w.slice(0, -1));
  if (w.endsWith('ing') && w.length > 5) {
    const stem = w.slice(0, -3);
    out.push(stem, stem + 'e');
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      out.push(stem.slice(0, -1));
    }
  }
  if (w.endsWith('ed') && w.length > 4) {
    const stem = w.slice(0, -2);
    out.push(stem, stem + 'e');
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      out.push(stem.slice(0, -1));
    }
  }
  if (w.endsWith('er') && w.length > 4) out.push(w.slice(0, -2), w.slice(0, -1));
  if (w.endsWith('est') && w.length > 5) out.push(w.slice(0, -3), w.slice(0, -2));
  if (w.endsWith('ly') && w.length > 5) out.push(w.slice(0, -2));
  return out;
}

function buildVocabIndex(words) {
  const map = new Map();
  for (const item of words || []) {
    if (!item || !item.word) continue;
    const key = String(item.word).trim().toLowerCase();
    if (!key || key.length < 2) continue;
    if (!map.has(key)) map.set(key, item);
  }
  return map;
}

function extractContextSnippet(text, index, length) {
  const start = Math.max(0, index - 32);
  const end = Math.min(text.length, index + length + 42);
  let snippet = text.slice(start, end).replace(/\s+/g, ' ').trim();
  if (start > 0) snippet = '…' + snippet;
  if (end < text.length) snippet += '…';
  return snippet;
}

function matchVocabulary(text, libraryWords, { maxMatches = 120 } = {}) {
  const source = String(text || '');
  const index = buildVocabIndex(libraryWords);
  if (!source || !index.size) {
    return { totalHits: 0, uniqueCount: 0, matches: [] };
  }

  const hits = new Map();
  let totalHits = 0;

  // 1. Match Latin/alphabetical words (English, French, Spanish, etc.) with stemming
  const latinRe = /[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]{1,}/g;
  let m;
  while ((m = latinRe.exec(source)) !== null) {
    const surface = m[0];
    if (surface.length < 2) continue;
    let found = null;
    for (const cand of candidateStems(surface)) {
      if (index.has(cand)) { found = index.get(cand); break; }
    }
    if (!found) continue;
    totalHits += 1;
    const k = String(found.word).toLowerCase();
    let rec = hits.get(k);
    if (!rec) {
      rec = {
        word: found.word,
        phonetic: found.phonetic || '',
        pos: found.pos || '',
        meaning: found.meaning || '',
        example: found.example || '',
        count: 0,
        forms: new Set(),
        snippet: extractContextSnippet(source, m.index, surface.length),
      };
      hits.set(k, rec);
    }
    rec.count += 1;
    if (rec.forms.size < 4) rec.forms.add(surface);
  }

  // 2. Also support CJK/Japanese vocab books (e.g. N5/N4) via direct substring check
  const hasCjk = /[\u3040-\u30ff\u4e00-\u9fff]/.test(source);
  if (hasCjk) {
    for (const [k, found] of index.entries()) {
      if (!/[\u3040-\u30ff\u4e00-\u9fff]/.test(k)) continue;
      let pos = source.indexOf(k);
      if (pos === -1) continue;
      let count = 0;
      const firstPos = pos;
      while (pos !== -1 && count < 50) {
        count += 1;
        pos = source.indexOf(k, pos + k.length);
      }
      totalHits += count;
      hits.set(k, {
        word: found.word,
        phonetic: found.phonetic || '',
        pos: found.pos || '',
        meaning: found.meaning || '',
        example: found.example || '',
        count,
        forms: new Set([found.word]),
        snippet: extractContextSnippet(source, firstPos, k.length),
      });
    }
  }

  const matches = Array.from(hits.values())
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word))
    .slice(0, maxMatches)
    .map(r => ({
      word: r.word,
      phonetic: r.phonetic,
      pos: r.pos,
      meaning: r.meaning,
      example: r.example,
      count: r.count,
      forms: Array.from(r.forms),
      snippet: r.snippet,
    }));

  return {
    totalHits,
    uniqueCount: hits.size,
    matches,
  };
}

function lookupWordInLibraries(query, preferredLibrary, customWords) {
  const raw = String(query || '').trim();
  if (!raw) return null;
  const order = [preferredLibrary, 'ielts', 'cet6', 'cet4', 'toefl', 'gre', 'kaoyan', 'gaozhong', 'chuzhong', 'jlpt_n5', 'jlpt_n4', 'spanish', 'french', 'custom']
    .filter((v, i, a) => v && a.indexOf(v) === i);
  const cands = candidateStems(raw);
  for (const lib of order) {
    const words = loadLibraryWords(lib, customWords);
    const idx = buildVocabIndex(words);
    for (const c of cands) {
      if (idx.has(c)) {
        const hit = idx.get(c);
        return {
          word: hit.word,
          phonetic: hit.phonetic || '',
          pos: hit.pos || '',
          meaning: hit.meaning || '',
          example: hit.example || '',
          library: lib,
        };
      }
    }
  }
  return null;
}

module.exports = {
  LIBRARY_FILES,
  loadLibraryWords,
  candidateStems,
  matchVocabulary,
  lookupWordInLibraries,
};
