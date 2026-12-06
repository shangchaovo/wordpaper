'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const novelStoreMod = require('./novel-store');
const podcastStoreMod = require('./podcast-store');
const vocabMatcher = require('./vocab-matcher');
const translator = require('./translator');
const aiModel = require('../ai-model');

const MAX_MEDIA_JSON_BYTES = 35 * 1024 * 1024;

function audioMime(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return {
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.wav': 'audio/wav',
    '.aac': 'audio/aac',
    '.ogg': 'audio/ogg',
  }[ext] || 'application/octet-stream';
}

function streamAudioFile(req, res, filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '音频文件不存在' }));
    return;
  }
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const mime = audioMime(filePath);
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    const start = m[1] ? parseInt(m[1], 10) : 0;
    const end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : Math.min(total - 1, start + 2 * 1024 * 1024);
    if (start >= total || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': mime,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Content-Length': total,
    'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') res.end();
  else fs.createReadStream(filePath).pipe(res);
}

function createMediaRoutes({ dataDir, storage, mode, isSameMachineRequest, requestSession, requireCsrf, readBody, json }) {
  const novels = novelStoreMod.createNovelStore(dataDir);
  const podcasts = podcastStoreMod.createPodcastStore(dataDir);

  async function readMediaJson(req) {
    const raw = await readBody(req, MAX_MEDIA_JSON_BYTES);
    try { return JSON.parse(raw.toString('utf8') || '{}'); }
    catch { throw Object.assign(new Error('请求格式不正确'), { status: 400 }); }
  }

  function readCustomWords(session) {
    if (!session || !storage || typeof storage.getState !== 'function') return [];
    try {
      const state = storage.getState(session.user.id);
      const cw = state && state.state && state.state.customWords;
      return Array.isArray(cw) ? cw : [];
    } catch { return []; }
  }

  function getModelConfig(session) {
    if (!session) throw Object.assign(new Error('请先登录账号并配置模型接口以使用翻译功能'), { status: 401 });
    if (storage && storage.models && typeof storage.models.get === 'function') {
      return storage.models.get(session.user.id);
    }
    throw Object.assign(new Error('请先在「模型接口」中配置 API Key'), { status: 409 });
  }

  function checkLocalAccess(req, res, session, isMutation) {
    if (mode === 'local' && !isSameMachineRequest(req)) {
      json(res, 403, { error: '本地媒体频道仅限本机访问' });
      return false;
    }
    if (isMutation && session && !requireCsrf(req, res, session)) return false;
    return true;
  }

  return async function handleMedia(req, res, pathname) {
    if (!pathname.startsWith('/api/media/')) return false;
    const session = requestSession(req);
    const isMutation = !['GET', 'HEAD'].includes(req.method);
    if (!checkLocalAccess(req, res, session, isMutation)) return true;

    try {
      /* ---------------- OPEN MACOS FULL DISK ACCESS FINAL PAGE + REVEAL APP ---------------- */
      if (pathname === '/api/media/open-privacy' && req.method === 'POST') {
        if (mode !== 'local' || process.platform !== 'darwin') {
          json(res, 404, { error: '仅本机 macOS 应用支持直接打开系统设置' });
          return true;
        }
        const appPath = fs.existsSync('/Applications/WordPaper.app') ? '/Applications/WordPaper.app' : path.resolve(__dirname, '..', '..');
        const fdaUrl = 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles';
        // 1. Reveal WordPaper.app in Finder (pre-selected for direct drag-and-drop)
        execFile('/usr/bin/open', ['-R', appPath], { timeout: 5000 }, () => {
          // 2. Open modern PrivacySecurity extension directly at Privacy_AllFiles
          setTimeout(() => {
            execFile('/usr/bin/open', [fdaUrl], { timeout: 5000 }, (err) => {
              if (err) execFile('/usr/bin/open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'], { timeout: 5000 }, () => {});
            });
            // 3. Re-dispatch anchor once extension XPC view finishes cold boot so it lands on the final sub-page
            setTimeout(() => {
              execFile('/usr/bin/open', [fdaUrl], { timeout: 5000 }, () => {});
            }, 700);
          }, 180);
        });
        json(res, 200, { ok: true, pane: 'com.apple.settings.PrivacySecurity.extension', anchor: 'Privacy_AllFiles', appPath });
        return true;
      }
      if (pathname === '/api/media/reveal-app' && req.method === 'POST') {
        if (mode !== 'local' || process.platform !== 'darwin') {
          json(res, 404, { error: '仅本机 macOS 应用支持定位程序' });
          return true;
        }
        const appPath = fs.existsSync('/Applications/WordPaper.app') ? '/Applications/WordPaper.app' : path.resolve(__dirname, '..', '..');
        execFile('/usr/bin/open', ['-R', appPath], { timeout: 5000 }, () => {});
        json(res, 200, { ok: true, path: appPath });
        return true;
      }

      /* ---------------- NOVELS ---------------- */
      if (pathname === '/api/media/novels' && req.method === 'GET') {
        json(res, 200, { ok: true, novels: novels.list(), languages: translator.TARGET_LANGUAGES });
        return true;
      }

      if (pathname === '/api/media/novels/apple-books' && req.method === 'GET') {
        const scanned = mode === 'local' ? novelStoreMod.scanAppleBooks() : { books: [], permissionRequired: false };
        json(res, 200, { ok: true, books: scanned.books, permissionRequired: scanned.permissionRequired });
        return true;
      }

      if (pathname === '/api/media/novels/import' && req.method === 'POST') {
        const body = await readMediaJson(req);
        if (body.filePath && mode !== 'local') {
          json(res, 403, { error: '仅本机模式支持读取本地书籍路径' });
          return true;
        }
        const doc = novels.importNovel({
          source: body.source || (body.filePath ? 'apple-books' : 'local'),
          filePath: body.filePath,
          fileName: body.fileName,
          content: body.content,
          base64: body.base64,
          vocabLibrary: body.vocabLibrary || 'ielts',
          customWords: readCustomWords(session),
          targetLang: body.targetLang || 'en',
        });
        json(res, 200, {
          ok: true,
          novel: novels.summarizeNovel(doc),
          page: doc.pages[doc.pageIndex] || null,
          vocabMatch: doc.vocabMatch,
        });
        return true;
      }

      const novelMatch = /^\/api\/media\/novels\/([a-zA-Z0-9_-]+)(?:\/(translate|match-vocab))?$/.exec(pathname);
      if (novelMatch) {
        const id = novelMatch[1];
        const action = novelMatch[2] || '';

        if (!action && req.method === 'GET') {
          const doc = novels.get(id);
          if (!doc) { json(res, 404, { error: '找不到该小说' }); return true; }
          const pageIndex = Math.max(0, Math.min(doc.pages.length - 1, Number(doc.pageIndex) || 0));
          json(res, 200, {
            ok: true,
            novel: novels.summarizeNovel(doc),
            page: doc.pages[pageIndex] || null,
            vocabMatch: doc.vocabMatch || { totalHits: 0, uniqueCount: 0, matches: [] },
          });
          return true;
        }

        if (!action && req.method === 'PATCH') {
          const doc = novels.get(id);
          if (!doc) { json(res, 404, { error: '找不到该小说' }); return true; }
          const body = await readMediaJson(req);
          if (Number.isInteger(Number(body.pageIndex))) {
            doc.pageIndex = Math.max(0, Math.min(doc.pages.length - 1, Number(body.pageIndex)));
          }
          if (['original', 'target', 'bilingual'].includes(body.displayMode)) {
            doc.displayMode = body.displayMode;
          }
          if (body.targetLang && translator.TARGET_LANGUAGES[body.targetLang]) {
            doc.targetLang = body.targetLang;
          }
          novels.save(doc);
          json(res, 200, {
            ok: true,
            novel: novels.summarizeNovel(doc),
            page: doc.pages[doc.pageIndex] || null,
          });
          return true;
        }

        if (!action && req.method === 'DELETE') {
          const ok = novels.remove(id);
          json(res, ok ? 200 : 404, ok ? { ok: true } : { error: '找不到该小说' });
          return true;
        }

        if (action === 'match-vocab' && req.method === 'POST') {
          const body = await readMediaJson(req);
          const doc = novels.rematchVocab(id, body.vocabLibrary || 'ielts', readCustomWords(session));
          if (!doc) { json(res, 404, { error: '找不到该小说' }); return true; }
          json(res, 200, { ok: true, novel: novels.summarizeNovel(doc), vocabMatch: doc.vocabMatch });
          return true;
        }

        if (action === 'translate' && req.method === 'POST') {
          const doc = novels.get(id);
          if (!doc) { json(res, 404, { error: '找不到该小说' }); return true; }
          const body = await readMediaJson(req);
          const targetLang = body.targetLang && translator.TARGET_LANGUAGES[body.targetLang]
            ? body.targetLang : (doc.targetLang || 'en');
          const startPage = Math.max(0, Math.min(doc.pages.length - 1, Number.isInteger(Number(body.pageIndex)) ? Number(body.pageIndex) : doc.pageIndex));
          const count = Math.max(1, Math.min(5, Number(body.count) || 1));
          const modelCfg = getModelConfig(session);
          let translatedCount = 0;

          for (let pi = startPage; pi < Math.min(doc.pages.length, startPage + count); pi++) {
            const p = doc.pages[pi];
            if (!p.translations) p.translations = {};
            if (Array.isArray(p.translations[targetLang]) && p.translations[targetLang].length === p.paragraphs.length && !body.force) {
              continue;
            }
            const out = await translator.translateSegments(modelCfg, p.paragraphs, targetLang, {
              allowPrivate: mode === 'local',
              kind: 'novel',
            });
            p.translations[targetLang] = out;
            translatedCount += 1;
          }
          doc.targetLang = targetLang;
          // Re-run vocab matching so translated target-language pages also surface target vocabulary hits!
          const updated = novels.rematchVocab(id, doc.vocabLibrary || 'ielts', readCustomWords(session)) || novels.save(doc);
          json(res, 200, {
            ok: true,
            translatedPages: translatedCount,
            novel: novels.summarizeNovel(updated),
            page: updated.pages[updated.pageIndex] || null,
            vocabMatch: updated.vocabMatch,
          });
          return true;
        }
      }

      /* ---------------- PODCASTS ---------------- */
      if (pathname === '/api/media/podcasts' && req.method === 'GET') {
        json(res, 200, {
          ok: true,
          podcasts: podcasts.list(),
          whisperAvailable: Boolean(podcastStoreMod.findLocalWhisper()),
          languages: translator.TARGET_LANGUAGES,
        });
        return true;
      }

      if (pathname === '/api/media/podcasts/apple-podcasts' && req.method === 'GET') {
        const scanned = mode === 'local' ? podcastStoreMod.scanApplePodcasts() : { episodes: [], permissionRequired: false };
        json(res, 200, { ok: true, episodes: scanned.episodes, permissionRequired: scanned.permissionRequired });
        return true;
      }

      if (pathname === '/api/media/podcasts/import' && req.method === 'POST') {
        const body = await readMediaJson(req);
        if (body.audioPath && mode !== 'local') {
          json(res, 403, { error: '仅本机模式支持读取本地播客音频路径' });
          return true;
        }
        const doc = podcasts.importPodcast({
          source: body.source || (body.audioPath ? 'apple-podcasts' : 'local'),
          title: body.title,
          showTitle: body.showTitle,
          audioPath: body.audioPath,
          audioBase64: body.audioBase64,
          audioFileName: body.audioFileName,
          ttmlPath: body.ttmlPath,
          subtitleText: body.subtitleText,
          subtitleFileName: body.subtitleFileName,
          durationSec: body.durationSec,
          vocabLibrary: body.vocabLibrary || 'ielts',
          customWords: readCustomWords(session),
          targetLang: body.targetLang || 'zh',
        });
        json(res, 200, {
          ok: true,
          podcast: podcasts.summarizePodcast(doc),
          cues: doc.cues,
          vocabMatch: doc.vocabMatch,
        });
        return true;
      }

      const podMatch = /^\/api\/media\/podcasts\/([a-zA-Z0-9_-]+)(?:\/(audio|subtitles|translate|transcribe|match-vocab))?$/.exec(pathname);
      if (podMatch) {
        const id = podMatch[1];
        const action = podMatch[2] || '';

        if (action === 'audio' && ['GET', 'HEAD'].includes(req.method)) {
          const doc = podcasts.get(id);
          if (!doc || !doc.audioPath) { json(res, 404, { error: '找不到该播客音频' }); return true; }
          streamAudioFile(req, res, doc.audioPath);
          return true;
        }

        if (!action && req.method === 'GET') {
          const doc = podcasts.get(id);
          if (!doc) { json(res, 404, { error: '找不到该播客' }); return true; }
          json(res, 200, {
            ok: true,
            podcast: podcasts.summarizePodcast(doc),
            cues: doc.cues || [],
            vocabMatch: doc.vocabMatch || { totalHits: 0, uniqueCount: 0, matches: [] },
          });
          return true;
        }

        if (!action && req.method === 'PATCH') {
          const doc = podcasts.get(id);
          if (!doc) { json(res, 404, { error: '找不到该播客' }); return true; }
          const body = await readMediaJson(req);
          if (['bilingual', 'original', 'target', 'zh', 'en'].includes(body.displayMode)) {
            doc.displayMode = body.displayMode;
          }
          if (body.targetLang && translator.TARGET_LANGUAGES[body.targetLang]) {
            doc.targetLang = body.targetLang;
          }
          podcasts.save(doc);
          json(res, 200, { ok: true, podcast: podcasts.summarizePodcast(doc) });
          return true;
        }

        if (!action && req.method === 'DELETE') {
          const ok = podcasts.remove(id);
          json(res, ok ? 200 : 404, ok ? { ok: true } : { error: '找不到该播客' });
          return true;
        }

        if (action === 'subtitles' && req.method === 'POST') {
          const body = await readMediaJson(req);
          const doc = podcasts.attachSubtitles(id, body.subtitleText, body.subtitleFileName, readCustomWords(session));
          if (!doc) { json(res, 404, { error: '找不到该播客' }); return true; }
          json(res, 200, { ok: true, podcast: podcasts.summarizePodcast(doc), cues: doc.cues, vocabMatch: doc.vocabMatch });
          return true;
        }

        if (action === 'match-vocab' && req.method === 'POST') {
          const body = await readMediaJson(req);
          const doc = podcasts.rematchVocab(id, body.vocabLibrary || 'ielts', readCustomWords(session));
          if (!doc) { json(res, 404, { error: '找不到该播客' }); return true; }
          json(res, 200, { ok: true, podcast: podcasts.summarizePodcast(doc), vocabMatch: doc.vocabMatch });
          return true;
        }

        if (action === 'transcribe' && req.method === 'POST') {
          const doc = podcasts.get(id);
          if (!doc || !doc.audioPath) { json(res, 404, { error: '该播客没有本地音频文件' }); return true; }
          const cues = await podcastStoreMod.transcribeWithWhisper(doc.audioPath);
          doc.cues = cues;
          const libWords = vocabMatcher.loadLibraryWords(doc.vocabLibrary || 'ielts', readCustomWords(session));
          doc.vocabMatch = vocabMatcher.matchVocabulary(cues.map(c => c.text).join('\n'), libWords);
          podcasts.save(doc);
          json(res, 200, { ok: true, podcast: podcasts.summarizePodcast(doc), cues: doc.cues, vocabMatch: doc.vocabMatch });
          return true;
        }

        if (action === 'translate' && req.method === 'POST') {
          const doc = podcasts.get(id);
          if (!doc) { json(res, 404, { error: '找不到该播客' }); return true; }
          if (!doc.cues || !doc.cues.length) {
            json(res, 400, { error: '请先导入字幕或完成音频转写后再翻译' });
            return true;
          }
          const body = await readMediaJson(req);
          const targetLang = body.targetLang && translator.TARGET_LANGUAGES[body.targetLang]
            ? body.targetLang : (doc.targetLang || 'zh');
          const startIdx = Math.max(0, Number(body.startIndex) || 0);
          const batchSize = Math.max(1, Math.min(30, Number(body.batchSize) || 20));
          const modelCfg = getModelConfig(session);

          const slice = doc.cues.slice(startIdx, startIdx + batchSize);
          const toTranslate = [];
          const indices = [];
          slice.forEach((c, idx) => {
            if (!c.translations) c.translations = {};
            if (!c.translations[targetLang] || body.force) {
              toTranslate.push(c.text);
              indices.push(startIdx + idx);
            }
          });

          if (toTranslate.length) {
            const translated = await translator.translateSegments(modelCfg, toTranslate, targetLang, {
              allowPrivate: mode === 'local',
              kind: 'podcast',
            });
            indices.forEach((cueIdx, i) => {
              if (!doc.cues[cueIdx].translations) doc.cues[cueIdx].translations = {};
              doc.cues[cueIdx].translations[targetLang] = translated[i] || '';
            });
          }
          doc.targetLang = targetLang;
          const updated = podcasts.rematchVocab(id, doc.vocabLibrary || 'ielts', readCustomWords(session)) || podcasts.save(doc);
          const remaining = updated.cues.filter(c => !(c.translations && c.translations[targetLang])).length;
          json(res, 200, {
            ok: true,
            translatedCount: toTranslate.length,
            remaining,
            podcast: podcasts.summarizePodcast(updated),
            cues: updated.cues,
            vocabMatch: updated.vocabMatch,
          });
          return true;
        }
      }

      /* ---------------- REAL-TIME WORD LOOKUP ---------------- */
      if (pathname === '/api/media/lookup' && req.method === 'POST') {
        const body = await readMediaJson(req);
        const word = String(body.word || '').trim().slice(0, 80);
        const context = String(body.context || '').trim().slice(0, 300);
        if (!word) { json(res, 400, { error: '请输入要查询的单词' }); return true; }
        const localHit = vocabMatcher.lookupWordInLibraries(word, body.library || 'ielts', readCustomWords(session));
        if (localHit && !body.ai) {
          json(res, 200, { ok: true, source: 'dictionary', entry: localHit });
          return true;
        }
        // Fallback to AI explanation if configured
        let aiEntry = null;
        try {
          const modelCfg = getModelConfig(session);
          const prompt = context
            ? `请用简洁中文解释单词 "${word}" 在句子 "${context}" 中的词性、音标（如有）、精准释义与常见用法（80字内）。`
            : `请用简洁中文解释单词 "${word}" 的音标、词性与核心释义（60字内）。`;
          const resp = await aiModel.complete(modelCfg, [
            { role: 'system', content: '你是简洁精准的词典助手，直接返回释义，不要废话。' },
            { role: 'user', content: prompt },
          ], { allowPrivate: mode === 'local', maxTokens: 256, timeoutMs: 25000 });
          aiEntry = {
            word,
            phonetic: localHit ? localHit.phonetic : '',
            pos: localHit ? localHit.pos : '',
            meaning: String(resp && resp.content || '').trim(),
            library: localHit ? localHit.library : '',
          };
        } catch (err) {
          if (localHit) {
            json(res, 200, { ok: true, source: 'dictionary', entry: localHit });
            return true;
          }
          json(res, 200, {
            ok: true,
            source: 'none',
            entry: { word, phonetic: '', pos: '', meaning: err.message || '本地词书未收录该词，配置模型接口可实时 AI 查词' },
          });
          return true;
        }
        json(res, 200, { ok: true, source: 'ai', entry: aiEntry });
        return true;
      }

      json(res, 404, { error: 'Not Found' });
      return true;
    } catch (error) {
      json(res, error.status || 500, { error: error.message || '媒体处理失败' });
      return true;
    }
  };
}

module.exports = { createMediaRoutes };
