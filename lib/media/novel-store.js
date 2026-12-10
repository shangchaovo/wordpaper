'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const vocabMatcher = require('./vocab-matcher');

const APPLE_BOOKS_PLIST = path.join(
  os.homedir(),
  'Library', 'Containers', 'com.apple.BKAgentService', 'Data', 'Documents', 'iBooks', 'Books', 'Books.plist'
);

function decodeEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; }
    })
    .replace(/&#(\d+);/g, (_, d) => {
      try { return String.fromCodePoint(parseInt(d, 10)); } catch { return ''; }
    });
}

function htmlToParagraphs(html) {
  const cleaned = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|blockquote|section|article|tr)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(cleaned)
    .split(/\n{2,}/)
    .map(p => p.replace(/[ \t\r\n]+/g, ' ').trim())
    .filter(p => p.length >= 2);
}

function readZipEntry(zipPath, entryPath) {
  try {
    return execFileSync('/usr/bin/unzip', ['-p', zipPath, entryPath], {
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString('utf8');
  } catch {
    return '';
  }
}

function listZipEntries(zipPath) {
  try {
    const out = execFileSync('/usr/bin/unzip', ['-Z1', zipPath], {
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString('utf8');
    return out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function parseOpfSpine(opfXml, opfDir) {
  const manifest = new Map();
  const itemRe = /<item\b([^>]+)\/?>/gi;
  let m;
  while ((m = itemRe.exec(opfXml)) !== null) {
    const attrs = m[1];
    const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    const media = /\bmedia-type\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] || '';
    if (id && href) {
      manifest.set(id, { href: decodeURIComponent(href), media });
    }
  }
  const titleMatch = /<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i.exec(opfXml);
  const authorMatch = /<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i.exec(opfXml);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/<[^>]+>/g, '')).trim() : '';
  const author = authorMatch ? decodeEntities(authorMatch[1].replace(/<[^>]+>/g, '')).trim() : '';

  const spine = [];
  const refRe = /<itemref\b([^>]+)\/?>/gi;
  while ((m = refRe.exec(opfXml)) !== null) {
    const idref = /\bidref\s*=\s*["']([^"']+)["']/i.exec(m[1])?.[1];
    const item = idref && manifest.get(idref);
    if (item && /html|xml/i.test(item.media || item.href)) {
      const joined = opfDir ? path.posix.normalize(path.posix.join(opfDir, item.href)) : item.href;
      spine.push(joined);
    }
  }
  return { title, author, spine };
}

function parseEpubFromPath(epubPath) {
  const stat = fs.statSync(epubPath);
  const isDir = stat.isDirectory();
  const readEntry = (rel) => {
    if (isDir) {
      const full = path.join(epubPath, rel);
      try { return fs.readFileSync(full, 'utf8'); } catch { return ''; }
    }
    return readZipEntry(epubPath, rel);
  };

  let opfPath = '';
  const container = readEntry('META-INF/container.xml');
  const rootMatch = /full-path\s*=\s*["']([^"']+)["']/i.exec(container);
  if (rootMatch) opfPath = rootMatch[1];

  let title = '';
  let author = '';
  let spineFiles = [];
  if (opfPath) {
    const opfXml = readEntry(opfPath);
    const opfDir = path.posix.dirname(opfPath);
    const parsed = parseOpfSpine(opfXml, opfDir === '.' ? '' : opfDir);
    title = parsed.title;
    author = parsed.author;
    spineFiles = parsed.spine;
  }

  if (!spineFiles.length) {
    if (isDir) {
      const walk = (dir, base = '') => {
        let res = [];
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const rel = base ? `${base}/${ent.name}` : ent.name;
          if (ent.isDirectory()) res = res.concat(walk(path.join(dir, ent.name), rel));
          else if (/\.(x?html|htm)$/i.test(ent.name)) res.push(rel);
        }
        return res;
      };
      spineFiles = walk(epubPath).sort();
    } else {
      spineFiles = listZipEntries(epubPath).filter(n => /\.(x?html|htm)$/i.test(n)).sort();
    }
  }

  const chapters = [];
  for (let i = 0; i < spineFiles.length; i++) {
    const html = readEntry(spineFiles[i]);
    if (!html) continue;
    const hMatch = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(html);
    const chTitle = hMatch ? decodeEntities(hMatch[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() : `第 ${chapters.length + 1} 节`;
    const paras = htmlToParagraphs(html);
    if (!paras.length) continue;
    chapters.push({ title: chTitle.slice(0, 60), paragraphs: paras });
  }
  return {
    title: title || path.basename(epubPath).replace(/\.epub$/i, '').trim(),
    author,
    chapters,
  };
}

function parseTxtContent(text, fallbackTitle) {
  const normalized = String(text || '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const chapterRe = /^(?:第[一二三四五六七八九十百千万0-9]+[章节回卷部]|Chapter\s+\d+|CHAPTER\s+\d+|Prologue|Epilogue)\b.*$/i;
  const chapters = [];
  let cur = { title: '正文', paragraphs: [] };

  let buf = [];
  const flushBuf = () => {
    const p = buf.join(' ').replace(/\s+/g, ' ').trim();
    buf = [];
    if (p) cur.paragraphs.push(p);
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      flushBuf();
      continue;
    }
    if (chapterRe.test(line) && line.length <= 60) {
      flushBuf();
      if (cur.paragraphs.length) chapters.push(cur);
      cur = { title: line, paragraphs: [] };
      continue;
    }
    // Single-line paragraph style (common in Chinese TXT novels)
    if (line.length > 35 && /[。！？.!?」”"']$/.test(line)) {
      buf.push(line);
      flushBuf();
    } else {
      buf.push(line);
    }
  }
  flushBuf();
  if (cur.paragraphs.length) chapters.push(cur);

  return {
    title: String(fallbackTitle || '未命名小说').replace(/\.(txt|epub)$/i, '').trim() || '未命名小说',
    author: '',
    chapters: chapters.length ? chapters : [{ title: '正文', paragraphs: [normalized.trim()].filter(Boolean) }],
  };
}

function textWeight(str) {
  let w = 0;
  for (const ch of String(str || '')) {
    w += /[\u3000-\u9fff\uf900-\ufaff]/.test(ch) ? 2 : 1;
  }
  return w;
}

function splitLongParagraph(para, maxWeight) {
  if (textWeight(para) <= maxWeight) return [para];
  const sentences = para.split(/(?<=[。！？.!?])\s+/).filter(Boolean);
  if (sentences.length <= 1) {
    // Hard split on space or char boundary
    const out = [];
    let chunk = '';
    for (const ch of para) {
      chunk += ch;
      if (textWeight(chunk) >= maxWeight - 10 && (ch === ' ' || /[\u3000-\u9fff，。；]/.test(ch))) {
        out.push(chunk.trim());
        chunk = '';
      }
    }
    if (chunk.trim()) out.push(chunk.trim());
    return out;
  }
  const out = [];
  let cur = '';
  for (const s of sentences) {
    const next = cur ? cur + ' ' + s : s;
    if (cur && textWeight(next) > maxWeight) {
      out.push(cur.trim());
      cur = s;
    } else {
      cur = next;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/* Paginate chapters into clean wallpaper-friendly pages (~420 weighted units ≈ 210 CJK or ~70 EN words). */
function paginateChapters(chapters, { maxWeight = 460, maxParagraphs = 4 } = {}) {
  const pages = [];
  for (let ci = 0; ci < (chapters || []).length; ci++) {
    const ch = chapters[ci];
    const expanded = [];
    for (const p of ch.paragraphs || []) {
      for (const piece of splitLongParagraph(p, maxWeight)) {
        if (piece) expanded.push(piece);
      }
    }
    let curParas = [];
    let curW = 0;
    for (const p of expanded) {
      const pw = textWeight(p);
      if (curParas.length && (curW + pw > maxWeight || curParas.length >= maxParagraphs)) {
        pages.push({
          index: pages.length,
          chapterIndex: ci,
          chapterTitle: ch.title || `第 ${ci + 1} 章`,
          paragraphs: curParas,
          translations: {},
        });
        curParas = [];
        curW = 0;
      }
      curParas.push(p);
      curW += pw;
    }
    if (curParas.length) {
      pages.push({
        index: pages.length,
        chapterIndex: ci,
        chapterTitle: ch.title || `第 ${ci + 1} 章`,
        paragraphs: curParas,
        translations: {},
      });
    }
  }
  return pages;
}

const ICLOUD_BOOKS_DIR = path.join(
  os.homedir(),
  'Library', 'Mobile Documents', 'iCloud~com~apple~iBooks', 'Documents'
);

function scanAppleBooks() {
  const results = [];
  const seen = new Set();
  let permissionRequired = false;

  if (fs.existsSync(APPLE_BOOKS_PLIST)) {
    try {
      const xml = execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', APPLE_BOOKS_PLIST], {
        maxBuffer: 8 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).toString('utf8');
      const flatXml = xml.replace(/<key>book-info<\/key>\s*<dict>[\s\S]*?<\/dict>/g, '');
      const chunks = flatXml.split(/\n\t\t<dict>\s*\n/).slice(1);
      for (const chunk of chunks) {
        const body = chunk.split(/\n\t\t<\/dict>/)[0] || '';
        const getVal = (key) => {
          const km = new RegExp(`<key>${key}</key>\\s*<string>([\\s\\S]*?)</string>`).exec(body);
          return km ? decodeEntities(km[1]).trim() : '';
        };
        const p = getVal('path');
        if (!p || seen.has(p) || !fs.existsSync(p)) continue;
        const ext = path.extname(p).toLowerCase();
        if (ext !== '.epub' && ext !== '.txt') continue;
        seen.add(p);
        results.push({
          title: getVal('itemName') || getVal('BKDisplayName') || path.basename(p, ext),
          author: getVal('artistName') || getVal('artist') || '',
          format: ext.slice(1),
          path: p,
          isDir: fs.statSync(p).isDirectory(),
        });
      }
    } catch (err) {
      const msg = String((err && (err.stderr || err.message)) || '');
      if (err && (err.code === 'EPERM' || err.code === 'EACCES' || /Operation not permitted|Permission denied/i.test(msg))) {
        permissionRequired = true;
      }
    }
  }

  // Fallback: scan iCloud Apple Books Documents folder directly if readable
  if (!results.length && fs.existsSync(ICLOUD_BOOKS_DIR)) {
    try {
      for (const name of fs.readdirSync(ICLOUD_BOOKS_DIR)) {
        const ext = path.extname(name).toLowerCase();
        if (ext !== '.epub' && ext !== '.txt') continue;
        const full = path.join(ICLOUD_BOOKS_DIR, name);
        if (seen.has(full)) continue;
        seen.add(full);
        results.push({
          title: path.basename(name, ext).trim(),
          author: '',
          format: ext.slice(1),
          path: full,
          isDir: fs.statSync(full).isDirectory(),
        });
      }
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) permissionRequired = true;
    }
  }

  return { books: results, permissionRequired: permissionRequired && !results.length };
}

function createNovelStore(dataDir) {
  const dir = path.join(dataDir, 'media', 'novels');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const DOC_CACHE_MAX = 3;

  function filePath(id) {
    const safe = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safe) throw new Error('invalid novel id');
    return path.join(dir, safe + '.json');
  }

  function progressPath(id) {
    const safe = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safe) throw new Error('invalid novel id');
    return path.join(dir, safe + '.progress.json');
  }

  function statFile(p) {
    try {
      const st = fs.statSync(p);
      return { mtimeMs: st.mtimeMs, ino: st.ino, size: st.size };
    } catch {
      return null;
    }
  }

  function sameStat(a, b) {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return a.mtimeMs === b.mtimeMs && a.ino === b.ino && a.size === b.size;
  }

  function readProgressSidecar(id) {
    let pp;
    try { pp = progressPath(id); } catch { return null; }
    const st = statFile(pp);
    if (!st) return null;
    try {
      const data = JSON.parse(fs.readFileSync(pp, 'utf8'));
      const idx = Number.isInteger(data?.pageIndex) ? data.pageIndex : (Number.isInteger(data?.lastPage) ? data.lastPage : null);
      if (idx === null) return null;
      return { pageIndex: idx, updatedAt: Number(data.updatedAt) || 0, stat: st };
    } catch {
      return null;
    }
  }

  function applySidecarToDoc(doc, sidecar) {
    if (!doc || !sidecar) return doc;
    if (sidecar.updatedAt >= (Number(doc.updatedAt) || 0)) {
      const maxIdx = Math.max(0, (doc.pages || []).length - 1);
      doc.pageIndex = Math.max(0, Math.min(maxIdx, sidecar.pageIndex));
      if (sidecar.updatedAt > 0) doc.updatedAt = Math.max(Number(doc.updatedAt) || 0, sidecar.updatedAt);
    }
    return doc;
  }

  function writeProgressSidecar(id, pageIndex, updatedAt) {
    const target = progressPath(id);
    const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    const payload = JSON.stringify({ pageIndex, lastPage: pageIndex, updatedAt });
    fs.writeFileSync(tmp, payload, { mode: 0o600 });
    fs.renameSync(tmp, target);
    return statFile(target);
  }

  function list() {
    let names;
    try { names = fs.readdirSync(dir); } catch { return []; }
    const out = [];
    for (const n of names) {
      if (!n.endsWith('.json') || n.endsWith('.progress.json')) continue;
      try {
        const stem = n.slice(0, -5);
        const doc = /^[a-zA-Z0-9_-]+$/.test(stem)
          ? get(stem)
          : JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
        if (doc) out.push(summarizeNovel(doc));
      } catch {}
    }
    return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function summarizeNovel(doc) {
    const totalPages = (doc.pages || []).length;
    const pageIndex = Math.max(0, Math.min(totalPages - 1, Number(doc.pageIndex) || 0));
    return {
      id: doc.id,
      title: doc.title,
      author: doc.author || '',
      source: doc.source || 'local',
      format: doc.format || 'txt',
      totalPages,
      pageIndex,
      progressPct: totalPages ? Math.round(((pageIndex + 1) / totalPages) * 100) : 0,
      displayMode: doc.displayMode || 'original',
      targetLang: doc.targetLang || 'en',
      vocabLibrary: doc.vocabLibrary || 'ielts',
      vocabSummary: doc.vocabMatch ? {
        uniqueCount: doc.vocabMatch.uniqueCount || 0,
        totalHits: doc.vocabMatch.totalHits || 0,
      } : { uniqueCount: 0, totalHits: 0 },
      notesCount: Array.isArray(doc.notes) ? doc.notes.length : 0,
      updatedAt: doc.updatedAt || doc.createdAt || 0,
    };
  }

  // Bounded LRU cache (max 3 books). Entries store { doc, stat, progStat } so external writes
  // (e.g. companion.js sidecar page turns or full saves) sync via fast <0.1ms statSync checks.
  const docCache = new Map();

  function putCache(id, entry) {
    if (docCache.has(id)) docCache.delete(id);
    docCache.set(id, entry);
    while (docCache.size > DOC_CACHE_MAX) {
      const oldest = docCache.keys().next().value;
      if (oldest === undefined) break;
      docCache.delete(oldest);
    }
  }

  function writeToDisk(doc) {
    const target = filePath(doc.id);
    const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc));
    fs.renameSync(tmp, target);
    // Main JSON now holds canonical pageIndex & updatedAt; drop any older sidecar.
    try { fs.unlinkSync(progressPath(doc.id)); } catch {}
    const st = statFile(target);
    putCache(doc.id, { doc, stat: st, progStat: null });
    return st ? st.mtimeMs : 0;
  }

  function get(id) {
    let fp, pp;
    try { fp = filePath(id); pp = progressPath(id); } catch { return null; }
    const mainStat = statFile(fp);
    if (!mainStat) {
      docCache.delete(id);
      return null;
    }
    const progStat = statFile(pp);
    const cached = docCache.get(id);
    if (cached && sameStat(cached.stat, mainStat)) {
      if (!sameStat(cached.progStat, progStat)) {
        const sidecar = progStat ? readProgressSidecar(id) : null;
        if (sidecar) applySidecarToDoc(cached.doc, sidecar);
        cached.progStat = sidecar ? sidecar.stat : progStat;
      }
      putCache(id, cached);
      return cached.doc;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      const sidecar = progStat ? readProgressSidecar(id) : null;
      if (sidecar) applySidecarToDoc(parsed, sidecar);
      putCache(id, { doc: parsed, stat: mainStat, progStat: sidecar ? sidecar.stat : progStat });
      return parsed;
    } catch {
      docCache.delete(id);
      return null;
    }
  }

  function save(doc) {
    doc.updatedAt = Date.now();
    writeToDisk(doc);
    return doc;
  }

  /* Fast page-turn save: atomically persists tiny ~50-byte sidecar without rewriting multi-MB novel JSON. */
  function saveFast(doc) {
    const maxIdx = Math.max(0, (doc.pages || []).length - 1);
    doc.pageIndex = Math.max(0, Math.min(maxIdx, Number(doc.pageIndex) || 0));
    doc.updatedAt = Date.now();
    const progStat = writeProgressSidecar(doc.id, doc.pageIndex, doc.updatedAt);
    const prev = docCache.get(doc.id);
    const mainStat = prev ? prev.stat : statFile(filePath(doc.id));
    putCache(doc.id, { doc, stat: mainStat, progStat });
    return doc;
  }

  function turnPage(id, dir) {
    const doc = get(id);
    if (!doc || !Array.isArray(doc.pages) || !doc.pages.length) return null;
    const curIdx = Math.max(0, Math.min(doc.pages.length - 1, Number(doc.pageIndex) || 0));
    const step = Number(dir) < 0 ? -1 : 1;
    const nextIdx = Math.max(0, Math.min(doc.pages.length - 1, curIdx + step));
    const changed = nextIdx !== curIdx;
    if (changed) {
      doc.pageIndex = nextIdx;
      saveFast(doc);
    }
    return {
      doc,
      novel: summarizeNovel(doc),
      page: doc.pages[nextIdx] || null,
      pageNotes: sortNotes(notesForPage(doc, nextIdx)),
      changed,
    };
  }

  function remove(id) {
    docCache.delete(id);
    try { fs.unlinkSync(progressPath(id)); } catch {}
    try { fs.unlinkSync(filePath(id)); return true; } catch { return false; }
  }

  function importNovel({ source = 'local', filePath: srcPath, fileName, content, base64, vocabLibrary = 'ielts', customWords = [], targetLang = 'en' }) {
    let parsed;
    let format = 'txt';
    if (srcPath) {
      const resolved = path.resolve(String(srcPath));
      if (!fs.existsSync(resolved)) throw Object.assign(new Error('找不到指定的书籍文件'), { status: 404 });
      const ext = path.extname(resolved).toLowerCase();
      if (ext === '.epub') {
        format = 'epub';
        parsed = parseEpubFromPath(resolved);
      } else {
        format = 'txt';
        const txt = fs.readFileSync(resolved, 'utf8');
        parsed = parseTxtContent(txt, path.basename(resolved, ext));
      }
    } else if (base64 && /\.epub$/i.test(String(fileName || ''))) {
      format = 'epub';
      const tmp = path.join(os.tmpdir(), `wp_import_${Date.now()}_${Math.random().toString(36).slice(2)}.epub`);
      try {
        fs.writeFileSync(tmp, Buffer.from(base64, 'base64'));
        parsed = parseEpubFromPath(tmp);
      } finally {
        try { fs.unlinkSync(tmp); } catch {}
      }
    } else if (typeof content === 'string' && content.trim()) {
      format = 'txt';
      parsed = parseTxtContent(content, fileName || '导入小说');
    } else {
      throw Object.assign(new Error('请提供 TXT / EPUB 文件或 Apple Books 路径'), { status: 400 });
    }

    const pages = paginateChapters(parsed.chapters);
    if (!pages.length) {
      throw Object.assign(new Error('未能从文件中提取有效正文内容'), { status: 400 });
    }

    const fullText = pages.map(p => p.paragraphs.join('\n')).join('\n');
    const libWords = vocabMatcher.loadLibraryWords(vocabLibrary, customWords);
    const vocabMatch = vocabMatcher.matchVocabulary(fullText, libWords);

    const id = 'nov_' + crypto.randomBytes(6).toString('hex');
    const doc = {
      id,
      title: parsed.title || '未命名小说',
      author: parsed.author || '',
      source,
      format,
      pageIndex: 0,
      displayMode: 'original',
      targetLang: targetLang || 'en',
      vocabLibrary,
      vocabMatch,
      notes: [],
      pages,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    save(doc);
    return doc;
  }

  function rematchVocab(id, vocabLibrary, customWords, docOverride = null) {
    const doc = docOverride || get(id);
    if (!doc) return null;
    const fullText = (doc.pages || []).map(p => {
      const base = (p.paragraphs || []).join('\n');
      const tr = p.translations && p.translations[doc.targetLang] ? p.translations[doc.targetLang].join('\n') : '';
      return tr ? base + '\n' + tr : base;
    }).join('\n');
    const libWords = vocabMatcher.loadLibraryWords(vocabLibrary, customWords);
    doc.vocabLibrary = vocabLibrary;
    doc.vocabMatch = vocabMatcher.matchVocabulary(fullText, libWords, { libraryId: vocabLibrary });
    return save(doc);
  }

  /* Incremental per-page vocab match: avoids rescanning thousands of pages when translating 1-5 pages. */
  function rematchVocabPages(id, pageIndices, vocabLibrary, customWords, docOverride = null) {
    const doc = docOverride || get(id);
    if (!doc) return null;
    const lib = vocabLibrary || doc.vocabLibrary || 'ielts';
    if (!doc.vocabMatch || !Array.isArray(doc.vocabMatch.matches) || doc.vocabLibrary !== lib) {
      return rematchVocab(id, lib, customWords, doc);
    }
    const totalPages = Array.isArray(doc.pages) ? doc.pages.length : 0;
    const indices = Array.isArray(pageIndices)
      ? Array.from(new Set(pageIndices.map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < totalPages)))
      : [];
    if (!indices.length) return save(doc);

    const baseParts = [];
    const trParts = [];
    for (const pi of indices) {
      const p = doc.pages[pi];
      if (!p) continue;
      if (Array.isArray(p.paragraphs) && p.paragraphs.length) baseParts.push(p.paragraphs.join('\n'));
      const tr = p.translations && p.translations[doc.targetLang];
      if (Array.isArray(tr) && tr.length) trParts.push(tr.join('\n'));
    }
    const sliceText = baseParts.concat(trParts).join('\n');
    if (!sliceText) return save(doc);

    const libWords = vocabMatcher.loadLibraryWords(lib, customWords);
    const sliceMatch = vocabMatcher.matchVocabulary(sliceText, libWords, { libraryId: lib });
    const trOnlyText = trParts.join('\n');
    const trMatch = trOnlyText ? vocabMatcher.matchVocabulary(trOnlyText, libWords, { libraryId: lib }) : null;
    const trHitCounts = new Map();
    if (trMatch) {
      for (const hit of trMatch.matches) {
        trHitCounts.set(String(hit.word).toLowerCase(), Number(hit.count) || 0);
      }
    }

    if (sliceMatch.matches.length) {
      const existingMap = new Map();
      for (const item of doc.vocabMatch.matches) {
        if (!item || !item.word) continue;
        existingMap.set(String(item.word).toLowerCase(), {
          ...item,
          forms: Array.isArray(item.forms) ? item.forms.slice() : [],
        });
      }
      let addedUnique = 0;
      let addedHits = 0;
      for (const hit of sliceMatch.matches) {
        const k = String(hit.word).toLowerCase();
        const prev = existingMap.get(k);
        if (prev) {
          const trDelta = trHitCounts.get(k) || 0;
          if (trDelta > 0) {
            prev.count = (Number(prev.count) || 0) + trDelta;
            addedHits += trDelta;
          } else {
            prev.count = Math.max(Number(prev.count) || 0, Number(hit.count) || 0);
          }
          const formSet = new Set(prev.forms);
          for (const f of (hit.forms || [])) {
            if (formSet.size < 4) formSet.add(f);
          }
          prev.forms = Array.from(formSet);
          if (!prev.snippet && hit.snippet) prev.snippet = hit.snippet;
          if (!prev.meaning && hit.meaning) prev.meaning = hit.meaning;
          if (!prev.phonetic && hit.phonetic) prev.phonetic = hit.phonetic;
          if (typeof prev.isBasic !== 'boolean' && typeof hit.isBasic === 'boolean') prev.isBasic = hit.isBasic;
        } else {
          existingMap.set(k, hit);
          addedUnique += 1;
          addedHits += Number(hit.count) || 0;
        }
      }
      const mergedMatches = Array.from(existingMap.values())
        .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0) || String(a.word).localeCompare(String(b.word)))
        .slice(0, 400);
      doc.vocabMatch = {
        totalHits: (Number(doc.vocabMatch.totalHits) || 0) + addedHits,
        uniqueCount: Math.max((Number(doc.vocabMatch.uniqueCount) || 0) + addedUnique, mergedMatches.length),
        matches: mergedMatches,
      };
    }
    return save(doc);
  }

  const VALID_NOTE_COLORS = new Set(['amber', 'blue', 'green', 'pink']);

  function normalizeNoteColor(color) {
    const c = String(color || '').trim().toLowerCase();
    return VALID_NOTE_COLORS.has(c) ? c : 'amber';
  }

  function escapeRegex(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function ensureNotesArray(doc) {
    if (!Array.isArray(doc.notes)) doc.notes = [];
    return doc.notes;
  }

  function notesForPage(doc, pageIndex) {
    const idx = Number(pageIndex);
    if (!doc || !Array.isArray(doc.notes) || !Number.isInteger(idx)) return [];
    return doc.notes.filter(n => n && Number(n.pageIndex) === idx);
  }

  function sortNotes(list) {
    return (Array.isArray(list) ? list : [])
      .filter(Boolean)
      .slice()
      .sort((a, b) => (Number(a.pageIndex) || 0) - (Number(b.pageIndex) || 0) || (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  }

  function buildSnippet(text, matchIdx, matchLen, maxLen = 140) {
    const str = String(text || '').replace(/[ \t\r\n]+/g, ' ').trim();
    if (!str) return '';
    if (str.length <= maxLen) return str;
    const raw = String(text || '');
    const prefixNorm = raw.slice(0, Math.max(0, matchIdx)).replace(/[ \t\r\n]+/g, ' ').trimStart();
    const centerIdx = Math.min(str.length, prefixNorm.length);
    const len = Math.max(1, matchLen || 1);
    const half = Math.floor((maxLen - len) / 2);
    let start = Math.max(0, centerIdx - Math.max(20, half));
    let end = Math.min(str.length, start + maxLen);
    if (end - start < maxLen) start = Math.max(0, end - maxLen);
    const needLeft = start > 0;
    const needRight = end < str.length;
    let slice = str.slice(start, end).trim();
    const budget = maxLen - (needLeft ? 1 : 0) - (needRight ? 1 : 0);
    if (slice.length > budget) slice = slice.slice(0, Math.max(1, budget)).trim();
    return (needLeft ? '…' : '') + slice + (needRight ? '…' : '');
  }

  function extractAutoQuote(page, word) {
    const paras = Array.isArray(page && page.paragraphs) ? page.paragraphs.filter(Boolean) : [];
    const trParas = [];
    if (page && page.translations && typeof page.translations === 'object') {
      for (const arr of Object.values(page.translations)) {
        if (Array.isArray(arr)) {
          for (const tp of arr) if (tp) trParas.push(tp);
        }
      }
    }
    const candidates = paras.concat(trParas);
    const cleanWord = String(word || '').trim().toLowerCase();
    if (cleanWord) {
      for (const para of candidates) {
        const idx = String(para).toLowerCase().indexOf(cleanWord);
        if (idx >= 0) return buildSnippet(para, idx, cleanWord.length, 180);
      }
    }
    const first = String(candidates[0] || '').replace(/[ \t\r\n]+/g, ' ').trim();
    if (!first) return '';
    return first.length > 180 ? first.slice(0, 179).trim() + '…' : first;
  }

  function addRegularInflections(termSet, lemma) {
    const w = String(lemma || '').trim().toLowerCase();
    if (!/^[a-z]{3,}$/.test(w)) return;
    termSet.add(w);
    termSet.add(w + 's');
    termSet.add(w + 'es');
    termSet.add(w + 'ed');
    termSet.add(w + 'ing');
    if (w.endsWith('e')) {
      termSet.add(w + 'd');
      if (w.length > 3) termSet.add(w.slice(0, -1) + 'ing');
      termSet.add(w + 'r');
      termSet.add(w + 'st');
    } else if (/[^aeiou]y$/.test(w)) {
      const stem = w.slice(0, -1);
      termSet.add(stem + 'ies');
      termSet.add(stem + 'ied');
      termSet.add(stem + 'ier');
      termSet.add(stem + 'iest');
    }
  }

  /* Reverse search across all novel pages & cached translations with inflection expansion. */
  function findWordPages(id, query, { limit = 80 } = {}) {
    const doc = get(id);
    if (!doc) return null;
    const rawQuery = String(query || '').trim();
    if (!rawQuery) {
      return { query: '', totalPagesMatched: 0, totalOccurrences: 0, matches: [] };
    }
    const maxMatches = Math.max(1, Math.min(200, Number(limit) || 80));
    const qLower = rawQuery.toLowerCase();
    const isLatinSingleWord = /^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]*$/.test(rawQuery);
    const termSet = new Set([qLower]);
    if (isLatinSingleWord) addRegularInflections(termSet, qLower);

    const qStems = (isLatinSingleWord && typeof vocabMatcher.candidateStems === 'function')
      ? vocabMatcher.candidateStems(qLower)
      : [qLower];
    const qStemSet = new Set(qStems);

    const vocabMatches = doc.vocabMatch && Array.isArray(doc.vocabMatch.matches) ? doc.vocabMatch.matches : [];
    for (const m of vocabMatches) {
      if (!m || !m.word) continue;
      const mw = String(m.word).trim().toLowerCase();
      const forms = Array.isArray(m.forms)
        ? m.forms.map(f => String(f || '').trim().toLowerCase()).filter(Boolean)
        : [];
      const matched = mw === qLower
        || forms.includes(qLower)
        || (isLatinSingleWord && (qStemSet.has(mw) || forms.some(f => qStemSet.has(f))));
      if (matched) {
        termSet.add(mw);
        addRegularInflections(termSet, mw);
        for (const f of forms) termSet.add(f);
      }
    }

    const terms = Array.from(termSet).filter(Boolean).sort((a, b) => b.length - a.length);
    const allLatinWords = terms.length > 0 && terms.every(t => /^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]*$/.test(t));
    const pattern = terms.map(escapeRegex).join('|');
    const re = allLatinWords
      ? new RegExp('(?<![A-Za-zÀ-ÿ])(?:' + pattern + ')(?![A-Za-zÀ-ÿ])', 'gi')
      : new RegExp(pattern, 'gi');

    // Pre-index notes by pageIndex for O(1) lookup per matched page
    const notesByPage = new Map();
    const allNotes = Array.isArray(doc.notes) ? doc.notes : [];
    for (const n of allNotes) {
      if (!n) continue;
      const npi = Number(n.pageIndex);
      if (!Number.isInteger(npi)) continue;
      let bucket = notesByPage.get(npi);
      if (!bucket) { bucket = []; notesByPage.set(npi, bucket); }
      bucket.push(n);
    }

    const pages = Array.isArray(doc.pages) ? doc.pages : [];
    const targetLang = doc.targetLang || 'en';
    const matches = [];
    let totalPagesMatched = 0;
    let totalOccurrences = 0;

    for (let pi = 0; pi < pages.length; pi++) {
      const p = pages[pi];
      if (!p) continue;
      let occOnPage = 0;
      let firstSnippet = '';
      let firstMatchedText = '';
      let firstSource = '';

      const origParas = Array.isArray(p.paragraphs) ? p.paragraphs : [];
      for (let i = 0; i < origParas.length; i++) {
        const para = origParas[i];
        if (!para) continue;
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(para)) !== null) {
          occOnPage++;
          if (!firstSnippet && matches.length < maxMatches) {
            firstSnippet = buildSnippet(para, m.index, m[0].length, 140);
            firstMatchedText = m[0];
            firstSource = 'original';
          }
          if (m[0].length === 0) re.lastIndex++;
        }
      }

      if (p.translations && typeof p.translations === 'object') {
        const langs = Object.keys(p.translations);
        if (langs.length > 1 && p.translations[targetLang]) {
          langs.sort((a, b) => (a === targetLang ? -1 : b === targetLang ? 1 : 0));
        }
        for (let li = 0; li < langs.length; li++) {
          const tParas = p.translations[langs[li]];
          if (!Array.isArray(tParas)) continue;
          for (let ti = 0; ti < tParas.length; ti++) {
            const tPara = tParas[ti];
            if (!tPara) continue;
            re.lastIndex = 0;
            let m;
            while ((m = re.exec(tPara)) !== null) {
              occOnPage++;
              if (!firstSnippet && matches.length < maxMatches) {
                firstSnippet = buildSnippet(tPara, m.index, m[0].length, 140);
                firstMatchedText = m[0];
                firstSource = 'translation';
              }
              if (m[0].length === 0) re.lastIndex++;
            }
          }
        }
      }

      if (occOnPage > 0) {
        totalPagesMatched++;
        totalOccurrences += occOnPage;
        if (matches.length < maxMatches) {
          const bucket = notesByPage.get(pi) || [];
          const pageNoteCount = bucket.length;
          let wordNoteCount = 0;
          for (let ni = 0; ni < bucket.length; ni++) {
            const nk = String(bucket[ni].wordKey || bucket[ni].word || '').trim().toLowerCase();
            if (!nk) continue;
            if (termSet.has(nk) || nk === qLower || (!allLatinWords && nk.includes(qLower))) {
              wordNoteCount++;
            }
          }
          matches.push({
            pageIndex: pi,
            chapterTitle: p.chapterTitle || '',
            snippet: firstSnippet,
            matchedText: firstMatchedText,
            source: firstSource || 'original',
            occurrencesOnPage: occOnPage,
            noteCount: wordNoteCount,
            wordNoteCount,
            pageNoteCount,
          });
        }
      }
    }

    return {
      query: rawQuery,
      totalPagesMatched,
      totalOccurrences,
      matches,
    };
  }

  function listNotes(id, { pageIndex, word } = {}) {
    const doc = get(id);
    if (!doc) return null;
    let items = (Array.isArray(doc.notes) ? doc.notes : []).filter(Boolean);
    if (pageIndex !== undefined && pageIndex !== null && pageIndex !== '' && Number.isInteger(Number(pageIndex))) {
      const targetPage = Number(pageIndex);
      items = items.filter(n => Number(n.pageIndex) === targetPage);
    }
    const q = String(word || '').trim().toLowerCase();
    if (q) {
      items = items.filter(n => [n.word, n.wordKey, n.note, n.quote]
        .some(v => String(v || '').toLowerCase().includes(q)));
    }
    return sortNotes(items);
  }

  function addNote(id, { word = '', pageIndex, note = '', quote = '', color = 'amber' } = {}) {
    const doc = get(id);
    if (!doc) return null;
    const pages = Array.isArray(doc.pages) ? doc.pages : [];
    const maxPage = Math.max(0, pages.length - 1);
    const rawIdx = (pageIndex !== undefined && pageIndex !== null && pageIndex !== '' && Number.isInteger(Number(pageIndex)))
      ? Number(pageIndex)
      : (Number(doc.pageIndex) || 0);
    const idx = Math.max(0, Math.min(maxPage, rawIdx));

    const cleanWord = String(word || '').trim().slice(0, 80);
    const cleanNote = String(note || '').trim().slice(0, 2000);
    if (!cleanWord && !cleanNote) {
      throw Object.assign(new Error('请至少填写关联词汇或标注内容'), { status: 400 });
    }
    const pageObj = pages[idx] || {};
    const rawQuote = String(quote || '').trim();
    const cleanQuote = rawQuote ? rawQuote.slice(0, 180) : extractAutoQuote(pageObj, cleanWord);
    const now = Date.now();
    const entry = {
      id: 'note_' + crypto.randomBytes(6).toString('hex'),
      word: cleanWord,
      wordKey: cleanWord.toLowerCase(),
      pageIndex: idx,
      chapterTitle: String(pageObj.chapterTitle || ''),
      quote: cleanQuote,
      note: cleanNote,
      color: normalizeNoteColor(color),
      createdAt: now,
      updatedAt: now,
    };
    const notes = ensureNotesArray(doc);
    notes.push(entry);
    save(doc);
    const curPage = Math.max(0, Math.min(maxPage, Number(doc.pageIndex) || 0));
    return {
      doc,
      note: entry,
      notes: sortNotes(doc.notes),
      pageNotes: sortNotes(notesForPage(doc, curPage)),
    };
  }

  function updateNote(id, noteId, patch = {}) {
    const doc = get(id);
    if (!doc) return null;
    const notes = ensureNotesArray(doc);
    const target = notes.find(n => n && n.id === String(noteId));
    if (!target) return null;
    const nextWord = patch.word !== undefined ? String(patch.word || '').trim().slice(0, 80) : String(target.word || '');
    const nextNote = patch.note !== undefined ? String(patch.note || '').trim().slice(0, 2000) : String(target.note || '');
    if (!nextWord && !nextNote) {
      throw Object.assign(new Error('请至少填写关联词汇或标注内容'), { status: 400 });
    }
    target.word = nextWord;
    target.wordKey = nextWord.toLowerCase();
    target.note = nextNote;
    if (patch.quote !== undefined) {
      target.quote = String(patch.quote || '').trim().slice(0, 180);
    }
    if (patch.color !== undefined) {
      target.color = normalizeNoteColor(patch.color);
    }
    target.updatedAt = Date.now();
    save(doc);
    const maxPage = Math.max(0, (doc.pages || []).length - 1);
    const curPage = Math.max(0, Math.min(maxPage, Number(doc.pageIndex) || 0));
    return {
      doc,
      note: target,
      notes: sortNotes(doc.notes),
      pageNotes: sortNotes(notesForPage(doc, curPage)),
    };
  }

  function deleteNote(id, noteId) {
    const doc = get(id);
    if (!doc) return null;
    const notes = ensureNotesArray(doc);
    const idx = notes.findIndex(n => n && n.id === String(noteId));
    if (idx === -1) return null;
    notes.splice(idx, 1);
    save(doc);
    const maxPage = Math.max(0, (doc.pages || []).length - 1);
    const curPage = Math.max(0, Math.min(maxPage, Number(doc.pageIndex) || 0));
    return {
      doc,
      notes: sortNotes(doc.notes),
      pageNotes: sortNotes(notesForPage(doc, curPage)),
    };
  }

  return {
    list, get, save, saveFast, turnPage, remove, importNovel,
    rematchVocab, rematchVocabPages,
    findWordPages, listNotes, addNote, updateNote, deleteNote,
    summarizeNovel,
    cacheSize: () => docCache.size,
  };
}

module.exports = {
  scanAppleBooks,
  parseEpubFromPath,
  parseTxtContent,
  paginateChapters,
  createNovelStore,
};
