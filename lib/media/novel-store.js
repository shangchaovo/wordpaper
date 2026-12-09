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

  function filePath(id) {
    const safe = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safe) throw new Error('invalid novel id');
    return path.join(dir, safe + '.json');
  }

  function list() {
    let names;
    try { names = fs.readdirSync(dir); } catch { return []; }
    const out = [];
    for (const n of names) {
      if (!n.endsWith('.json')) continue;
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
      updatedAt: doc.updatedAt || doc.createdAt || 0,
    };
  }

  // Entries store { doc, mtimeMs } so external writes (e.g. companion.js direct page turns)
  // invalidate stale in-memory copies via a fast <0.1ms statSync check.
  const docCache = new Map();
  const flushTimers = new Map();

  function writeToDisk(doc) {
    const target = filePath(doc.id);
    const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc));
    fs.renameSync(tmp, target);
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(target).mtimeMs; } catch {}
    docCache.set(doc.id, { doc, mtimeMs });
    return mtimeMs;
  }

  function get(id) {
    let fp;
    try { fp = filePath(id); } catch { return null; }
    const cached = docCache.get(id);
    if (cached) {
      if (flushTimers.has(id)) return cached.doc;
      try {
        const stat = fs.statSync(fp);
        if (stat.mtimeMs === cached.mtimeMs) return cached.doc;
      } catch {
        docCache.delete(id);
        return null;
      }
    }
    try {
      const stat = fs.statSync(fp);
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      docCache.set(id, { doc: parsed, mtimeMs: stat.mtimeMs });
      return parsed;
    } catch {
      docCache.delete(id);
      return null;
    }
  }

  function save(doc) {
    doc.updatedAt = Date.now();
    if (flushTimers.has(doc.id)) {
      clearTimeout(flushTimers.get(doc.id));
      flushTimers.delete(doc.id);
    }
    writeToDisk(doc);
    return doc;
  }

  /* Fast page-turn save: updates in-memory cache immediately (<1ms) and debounces multi-MB JSON disk write. */
  function saveFast(doc) {
    doc.updatedAt = Date.now();
    const prevMtime = docCache.get(doc.id)?.mtimeMs || 0;
    docCache.set(doc.id, { doc, mtimeMs: prevMtime });
    if (flushTimers.has(doc.id)) clearTimeout(flushTimers.get(doc.id));
    const t = setTimeout(() => {
      flushTimers.delete(doc.id);
      try {
        const entry = docCache.get(doc.id);
        if (entry && entry.doc) writeToDisk(entry.doc);
      } catch {}
    }, 1500);
    if (t.unref) t.unref();
    flushTimers.set(doc.id, t);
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
      save(doc);
    }
    return {
      doc,
      novel: summarizeNovel(doc),
      page: doc.pages[nextIdx] || null,
      changed,
    };
  }

  function remove(id) {
    if (flushTimers.has(id)) { clearTimeout(flushTimers.get(id)); flushTimers.delete(id); }
    docCache.delete(id);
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

  return { list, get, save, saveFast, turnPage, remove, importNovel, rematchVocab, rematchVocabPages, summarizeNovel };
}

module.exports = {
  scanAppleBooks,
  parseEpubFromPath,
  parseTxtContent,
  paginateChapters,
  createNovelStore,
};
