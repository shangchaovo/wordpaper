'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { execFile } = require('child_process');
const novelStoreMod = require('./novel-store');
const podcastStoreMod = require('./podcast-store');
const shazamAligner = require('./shazam-aligner');
const vocabMatcher = require('./vocab-matcher');
const translator = require('./translator');
const aiModel = require('../ai-model');

const MAX_MEDIA_JSON_BYTES = 35 * 1024 * 1024;
const MAX_REMOTE_TEXT_BYTES = 16 * 1024 * 1024;
const MAX_REMOTE_AUDIO_BYTES = 250 * 1024 * 1024;
const APPLE_NOW_CACHE_TTL_MS = 3000;
const FORBIDDEN_HOST_SUFFIXES = ['.local', '.localhost', '.ts.net', '.internal'];
const ALLOWED_AUDIO_EXTS = new Set(['.mp3', '.m4a', '.wav', '.aac', '.ogg', '.mp4', '.caf']);
const ALLOWED_UPLOAD_AUDIO_EXTS = new Set(['.mp3', '.m4a', '.wav', '.aac', '.ogg']);
const ALLOWED_SUBTITLE_EXTS = new Set(['.ttml', '.srt', '.vtt', '.xml']);
const ALLOWED_NOVEL_EXTS = new Set(['.epub', '.txt']);

async function resolveSafeRemoteUrl(rawUrl) {
  let parsed;
  try { parsed = new URL(String(rawUrl || '').trim()); }
  catch { throw Object.assign(new Error('链接格式不正确'), { status: 400 }); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.href.length > 4096) {
    throw Object.assign(new Error('仅支持有效的公开 HTTP/HTTPS 链接'), { status: 400 });
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || FORBIDDEN_HOST_SUFFIXES.some(s => host.endsWith(s))) {
    throw Object.assign(new Error('禁止访问内网或本机地址'), { status: 400 });
  }
  let selected;
  try {
    selected = await aiModel.resolveProviderAddress(host, false);
  } catch (err) {
    if (err && err.code === 'private_endpoint') {
      throw Object.assign(new Error('禁止访问内网、回环或云元数据地址'), { status: 400 });
    }
    throw Object.assign(new Error('无法解析远端地址'), { status: 502 });
  }
  return { parsed, selected };
}

function isWithinRoot(realTarget, rootPath) {
  if (!realTarget || !rootPath) return false;
  let realRoot;
  try { realRoot = fs.realpathSync(rootPath); } catch { return false; }
  return realTarget === realRoot || realTarget.startsWith(realRoot + path.sep);
}

function allowedNovelRoots(dataDir) {
  return [
    path.join(os.homedir(), 'Library', 'Containers', 'com.apple.BKAgentService', 'Data', 'Documents', 'iBooks'),
    path.join(os.homedir(), 'Library', 'Containers', 'com.apple.iBooksX', 'Data', 'Documents'),
    path.join(os.homedir(), 'Library', 'Mobile Documents', 'iCloud~com~apple~iBooks'),
    path.join(dataDir, 'media'),
  ];
}

function allowedPodcastRoots(dataDir) {
  const roots = [path.join(dataDir, 'media')];
  if (typeof podcastStoreMod.applePodcastsPaths === 'function') {
    roots.unshift(podcastStoreMod.applePodcastsPaths().root);
  }
  return roots;
}

function validateLocalMediaPath(rawPath, kind, dataDir, mode) {
  if (mode !== 'local') {
    throw Object.assign(new Error('仅本机模式支持读取本地媒体路径'), { status: 403 });
  }
  const candidate = String(rawPath || '').trim();
  if (!candidate || candidate.includes('\0')) {
    throw Object.assign(new Error('本地文件路径无效'), { status: 400 });
  }
  const resolved = path.resolve(candidate);
  let realTarget;
  try { realTarget = fs.realpathSync(resolved); }
  catch { throw Object.assign(new Error('找不到指定的本地文件'), { status: 404 }); }
  const stat = fs.statSync(realTarget);
  const ext = path.extname(realTarget).toLowerCase();
  if (kind === 'novel') {
    const allowed = allowedNovelRoots(dataDir).some(r => isWithinRoot(realTarget, r));
    if (!allowed || !ALLOWED_NOVEL_EXTS.has(ext) || (ext === '.txt' && !stat.isFile())) {
      throw Object.assign(new Error('不允许读取受管目录之外的本地书籍文件'), { status: 403 });
    }
    return realTarget;
  }
  if (kind === 'podcast-audio') {
    const allowed = allowedPodcastRoots(dataDir).some(r => isWithinRoot(realTarget, r));
    if (!allowed || !stat.isFile() || !ALLOWED_AUDIO_EXTS.has(ext)) {
      throw Object.assign(new Error('不允许读取受管目录之外的本地音频文件'), { status: 403 });
    }
    return realTarget;
  }
  if (kind === 'podcast-ttml') {
    const allowed = allowedPodcastRoots(dataDir).some(r => isWithinRoot(realTarget, r));
    if (!allowed || !stat.isFile() || !ALLOWED_SUBTITLE_EXTS.has(ext)) {
      throw Object.assign(new Error('不允许读取受管目录之外的本地字幕文件'), { status: 403 });
    }
    return realTarget;
  }
  throw Object.assign(new Error('不支持的本地文件类型'), { status: 403 });
}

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

/* Stream remote podcast audio via same-origin proxy (pins DAI redirect URL per podcast so Range seeks stay consistent!). */
async function proxyRemoteAudio(req, res, remoteUrl, depth = 0, pinCtx = null) {
  if (depth > 6) {
    if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('音频重定向次数过多'); }
    return;
  }
  const effectiveUrl = (depth === 0 && pinCtx && pinCtx.podcastId)
    ? (shazamAligner.getPinnedUrlSync(pinCtx.podcastId, remoteUrl) || remoteUrl)
    : remoteUrl;
  let parsed, selected;
  try {
    ({ parsed, selected } = await resolveSafeRemoteUrl(effectiveUrl));
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(err.status || 400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(err.message || '无效音频地址');
    }
    return;
  }
  const mod = parsed.protocol === 'https:' ? https : http;
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) WordPaper/2.6',
    Accept: '*/*',
  };
  if (req.headers.range) headers.Range = req.headers.range;
  const upstreamReq = mod.request(parsed, {
    method: req.method === 'HEAD' ? 'HEAD' : 'GET',
    headers,
    timeout: 25000,
    lookup: (_host, opts, cb) => cb(null, opts && opts.all ? [selected] : selected.address, selected.family),
  }, (upRes) => {
    if (upRes.statusCode >= 300 && upRes.statusCode < 400 && upRes.headers.location) {
      upRes.resume();
      let nextUrl;
      try { nextUrl = new URL(upRes.headers.location, parsed).toString(); }
      catch {
        if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('无效的重定向地址'); }
        return;
      }
      proxyRemoteAudio(req, res, nextUrl, depth + 1, pinCtx);
      return;
    }
    if ((upRes.statusCode === 403 || upRes.statusCode === 410) && depth === 0 && pinCtx && effectiveUrl !== remoteUrl) {
      upRes.resume();
      shazamAligner.rememberPinnedUrl(pinCtx.podcastId, pinCtx.origUrl, '', 0);
      proxyRemoteAudio(req, res, remoteUrl, 1, pinCtx);
      return;
    }
    const declaredLen = parseInt(upRes.headers['content-length'] || '0', 10);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_REMOTE_AUDIO_BYTES) {
      upRes.resume();
      if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('远端音频体积超限'); }
      return;
    }
    if (pinCtx && pinCtx.podcastId && upRes.statusCode >= 200 && upRes.statusCode < 300) {
      const crMatch = /\/(\d+)\s*$/.exec(String(upRes.headers['content-range'] || ''));
      const totalBytes = crMatch ? parseInt(crMatch[1], 10) : (upRes.statusCode === 200 ? parseInt(upRes.headers['content-length'] || '0', 10) : 0);
      shazamAligner.rememberPinnedUrl(pinCtx.podcastId, pinCtx.origUrl, parsed.toString(), totalBytes);
    }
    const rawCt = String(upRes.headers['content-type'] || '');
    const audioCt = /^audio\//i.test(rawCt) ? rawCt : (/\.m4a(?:[?#]|$)/i.test(effectiveUrl) ? 'audio/mp4' : 'audio/mpeg');
    const outHeaders = {
      'Content-Type': audioCt,
      'Accept-Ranges': upRes.headers['accept-ranges'] || 'bytes',
      'Cache-Control': 'no-store',
    };
    if (upRes.headers['content-length']) outHeaders['Content-Length'] = upRes.headers['content-length'];
    if (upRes.headers['content-range']) outHeaders['Content-Range'] = upRes.headers['content-range'];
    res.writeHead(upRes.statusCode || 200, outHeaders);
    if (req.method === 'HEAD') { upRes.resume(); res.end(); return; }
    let streamed = 0;
    upRes.on('data', (chunk) => {
      streamed += chunk.length;
      if (streamed > MAX_REMOTE_AUDIO_BYTES) {
        try { upRes.destroy(); } catch {}
        try { res.destroy(); } catch {}
      }
    });
    upRes.pipe(res);
    res.on('close', () => { try { upRes.destroy(); } catch {} });
  });
  upstreamReq.on('timeout', () => {
    upstreamReq.destroy();
    if (!res.headersSent) { res.writeHead(504, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('音频加载超时'); }
  });
  upstreamReq.on('error', () => {
    if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('音频流代理失败'); }
  });
  upstreamReq.end();
}

function createMediaRoutes({ dataDir, storage, upstream, mirroring, mode, isSameMachineRequest, requestSession, requireCsrf, readBody, json }) {
  const novels = novelStoreMod.createNovelStore(dataDir);
  const podcasts = podcastStoreMod.createPodcastStore(dataDir);

  function updateMagpiePrimaryModel(cfg, workingModel) {
    if (!cfg || !cfg.path || !workingModel) return;
    try {
      const raw = JSON.parse(fs.readFileSync(cfg.path, 'utf8'));
      if (raw.model !== workingModel) {
        raw.model = workingModel;
        fs.writeFileSync(cfg.path, JSON.stringify(raw, null, 2));
      }
    } catch {}
  }

  async function completeWithMagpie(cfg, messages, maxTokens, preferredModel) {
    const ordered = [preferredModel, cfg.model, ...(cfg.fallbackModels || []), ...(cfg.models || []).slice(0, 4)]
      .filter((v, i, a) => v && a.indexOf(v) === i);
    let lastErr = null;
    for (const model of ordered) {
      try {
        const res = await aiModel.complete(
          { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey || '', protocol: cfg.protocol || 'magpie', model },
          messages,
          { allowPrivate: true, maxTokens, timeoutMs: 45000 }
        );
        updateMagpiePrimaryModel(cfg, model);
        return { ...res, model, baseUrl: cfg.baseUrl, protocol: cfg.protocol || 'magpie' };
      } catch (err) {
        lastErr = err;
        // If explicit requestedModel failed on bind/probe, or non-retryable auth/IP error, surface immediately
        if (preferredModel && model === preferredModel && ['magpie_ip_blocked', 'invalid_api_key', 'model_not_found'].includes(err && err.code)) {
          throw err;
        }
        if (!['provider_forbidden', 'model_not_found', 'rate_limited', 'provider_error'].includes(err && err.code)) {
          throw err;
        }
      }
    }
    throw lastErr || Object.assign(new Error('本机 Magpie 暂无可用模型'), { status: 502 });
  }

  async function completeWithBestModel(session, messages, maxTokens = 1024) {
    let explicitErr = null;
    // 1. Local device-bound model (takes priority even in mirroring mode so LAN/Tailscale/local Magpie works directly)
    if (session && storage && storage.models && typeof storage.models.summary === 'function') {
      const summary = storage.models.summary(session.user.id);
      if (summary && summary.configured) {
        try {
          const cfg = storage.models.get(session.user.id);
          const res = await aiModel.complete(cfg, messages, { allowPrivate: mode === 'local', maxTokens, timeoutMs: 60000 });
          return { ...res, model: (res && res.model) || (cfg && cfg.model) || '' };
        } catch (err) {
          explicitErr = err;
        }
      }
    }
    // 2. Synced upstream account model (when logged into cloud-synced account without a local override)
    if (!explicitErr && session && typeof mirroring === 'function' && mirroring() && upstream && typeof upstream.modelRequest === 'function') {
      try {
        const remote = await upstream.modelRequest('POST', '/api/ai/chat', { messages, maxTokens });
        if (remote && remote.status >= 200 && remote.status < 300 && remote.json && (remote.json.text != null || remote.json.content != null)) {
          return remote.json;
        }
        if (remote && remote.json && remote.json.code && remote.json.code !== 'model_not_configured') {
          explicitErr = Object.assign(new Error(remote.json.error || '主账号模型调用失败'), { status: remote.status || 502, code: remote.json.code });
        }
      } catch {}
    }
    // 3. Auto-discovered local Magpie (~/.config/magpie / 127.0.0.1:3425 / companion magpie.json) when no explicit model failed
    if (!explicitErr && mode === 'local') {
      const magpie = await aiModel.discoverLocalMagpie();
      if (magpie && magpie.available) {
        return completeWithMagpie(magpie, messages, maxTokens);
      }
    }
    if (explicitErr) throw explicitErr;
    throw Object.assign(new Error('未找到可用模型：请在「模型接口」中连接 Magpie（支持本机 / 局域网 / Tailscale）或绑定 API Key'), { status: 409 });
  }

  async function fetchRemoteText(u, depth = 0) {
    if (depth > 4) throw Object.assign(new Error('重定向次数过多'), { status: 502 });
    const { parsed, selected } = await resolveSafeRemoteUrl(u);
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(val);
      };
      const mod = parsed.protocol === 'https:' ? https : http;
      const r = mod.request(parsed, {
        method: 'GET',
        headers: { 'User-Agent': 'WordPaper/2.6' },
        timeout: 12000,
        lookup: (_host, opts, cb) => cb(null, opts && opts.all ? [selected] : selected.address, selected.family),
      }, resp => {
        if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) {
          resp.resume();
          let nextUrl;
          try { nextUrl = new URL(resp.headers.location, parsed).toString(); }
          catch { return done(Object.assign(new Error('重定向链接无效'), { status: 502 })); }
          fetchRemoteText(nextUrl, depth + 1).then(v => done(null, v), e => done(e));
          return;
        }
        if (resp.statusCode >= 400) { resp.resume(); return done(Object.assign(new Error(`HTTP ${resp.statusCode}`), { status: 502 })); }
        const chunks = []; let len = 0;
        resp.on('data', c => {
          len += c.length;
          if (len > MAX_REMOTE_TEXT_BYTES) {
            r.destroy(Object.assign(new Error('远端文本体积超限'), { status: 502 }));
            return;
          }
          chunks.push(c);
        });
        resp.on('error', e => done(e));
        resp.on('end', () => done(null, Buffer.concat(chunks).toString('utf8')));
      });
      r.on('error', e => done(e));
      r.on('timeout', () => { r.destroy(); done(Object.assign(new Error('拉取超时'), { status: 504 })); });
      r.end();
    });
  }

  /* Priority 2 automatic transcript grab: look up <podcast:transcript> inside the show's RSS feed. */
  async function tryFetchRssTranscript(feedUrl, episodeTitle, audioUrl) {
    if (!feedUrl || !/^https?:\/\//i.test(feedUrl)) return null;
    try {
      const xml = await fetchRemoteText(feedUrl);
      const items = xml.split(/<item\b[^>]*>/i).slice(1, 50);
      if (!items.length) return null;
      const normTitle = String(episodeTitle || '').trim().toLowerCase();
      const chosen = items.find(it => (audioUrl && it.includes(audioUrl)) || (normTitle && it.toLowerCase().includes(normTitle.slice(0, 24)))) || items[0];
      const trMatch = /<podcast:transcript\b([^>]+)\/?>/i.exec(chosen);
      if (!trMatch) return null;
      const trUrl = /\burl=["']([^"']+)["']/i.exec(trMatch[1])?.[1]?.replace(/&amp;/g, '&');
      const trType = /\btype=["']([^"']+)["']/i.exec(trMatch[1])?.[1] || '';
      if (!trUrl) return null;
      const subtitleText = await fetchRemoteText(trUrl);
      const subtitleFileName = /vtt/i.test(trType) || /\.vtt/i.test(trUrl) ? 'ep.vtt'
        : (/ttml|xml/i.test(trType) ? 'ep.ttml' : 'ep.srt');
      return { subtitleText, subtitleFileName, source: 'rss-transcript' };
    } catch {
      return null;
    }
  }

  async function readMediaJson(req) {
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
      throw Object.assign(new Error('Content-Type 必须是 application/json'), { status: 415 });
    }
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
    let initialModel = '';
    try {
      if (session && storage && storage.models && typeof storage.models.summary === 'function') {
        const sum = storage.models.summary(session.user.id);
        if (sum && sum.configured && sum.model) initialModel = String(sum.model);
      }
    } catch {}
    const fn = async (messages, maxTokens) => {
      const res = await completeWithBestModel(session, messages, maxTokens);
      if (res && res.model) fn.model = String(res.model);
      return res;
    };
    fn.model = initialModel;
    return fn;
  }

  const appleNowCache = new Map();     // key -> { at, payload }
  const appleNowInFlight = new Map();  // key -> Promise<payload>
  function invalidateAppleNowCache() {
    appleNowCache.clear();
  }

  function checkLocalAccess(req, res, session, isMutation, pathname) {
    if (mode === 'local' && !isSameMachineRequest(req)) {
      json(res, 403, { error: '本地媒体频道仅限本机访问' });
      return false;
    }
    if (!session) {
      json(res, 401, { error: '请先登录' });
      return false;
    }
    if (isMutation) {
      if (!requireCsrf(req, res, session)) return false;
      if (pathname === '/api/media/podcasts/upload') {
        const ct = String(req.headers['content-type'] || '').toLowerCase().split(';')[0].trim();
        if (!ct || (!ct.startsWith('audio/') && ct !== 'application/octet-stream')) {
          json(res, 415, { error: '音频上传 Content-Type 必须是 audio/* 或 application/octet-stream' });
          return false;
        }
      } else if (req.method !== 'DELETE') {
        if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
          json(res, 415, { error: 'Content-Type 必须是 application/json' });
          return false;
        }
      }
    }
    return true;
  }

  function resolveLocalAppBundlePath() {
    const fromDir = path.resolve(__dirname, '..', '..', '..', '..');
    for (const candidate of [
      process.env.WORDPAPER_NATIVE_APP_PATH,
      process.env.WORDPAPER_APP_BUNDLE,
      fromDir.endsWith('.app') ? fromDir : '',
      '/Applications/WordPaper.app',
    ]) {
      if (candidate && candidate.endsWith('.app') && fs.existsSync(candidate)) return candidate;
    }
    return fs.existsSync('/Applications/WordPaper.app') ? '/Applications/WordPaper.app' : path.resolve(__dirname, '..', '..');
  }

  function openFullDiskAccessPane() {
    const fdaUrl = 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles';
    const legacyFdaUrl = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles';
    execFile('/usr/bin/open', [fdaUrl], { timeout: 5000 }, (err) => {
      if (err) execFile('/usr/bin/open', [legacyFdaUrl], { timeout: 5000 }, () => {});
    });
    setTimeout(() => {
      execFile('/usr/bin/open', [fdaUrl], { timeout: 5000 }, () => {});
    }, 700);
  }

  return async function handleMedia(req, res, pathname) {
    if (!pathname.startsWith('/api/media/')) return false;
    const session = requestSession(req);
    const isMutation = !['GET', 'HEAD'].includes(req.method);
    if (!checkLocalAccess(req, res, session, isMutation, pathname)) return true;

    try {
      /* ---------------- OPEN MACOS FULL DISK ACCESS FINAL PAGE + REVEAL APP ---------------- */
      if (pathname === '/api/media/podcasts/open-fda-settings' && req.method === 'POST') {
        if (mode !== 'local' || process.platform !== 'darwin') {
          json(res, 404, { error: '仅本机 macOS 应用支持直接打开系统设置' });
          return true;
        }
        const appPath = resolveLocalAppBundlePath();
        openFullDiskAccessPane();
        json(res, 200, {
          ok: true,
          pane: 'com.apple.settings.PrivacySecurity.extension',
          anchor: 'Privacy_AllFiles',
          appPath,
          signatureState: podcastStoreMod.checkBundleSignatureState(),
        });
        return true;
      }
      if (pathname === '/api/media/open-privacy' && req.method === 'POST') {
        if (mode !== 'local' || process.platform !== 'darwin') {
          json(res, 404, { error: '仅本机 macOS 应用支持直接打开系统设置' });
          return true;
        }
        const appPath = resolveLocalAppBundlePath();
        // 1. Reveal WordPaper.app in Finder (pre-selected for direct drag-and-drop)
        execFile('/usr/bin/open', ['-R', appPath], { timeout: 5000 }, () => {
          // 2. Open modern PrivacySecurity extension directly at Privacy_AllFiles
          setTimeout(() => { openFullDiskAccessPane(); }, 180);
        });
        json(res, 200, { ok: true, pane: 'com.apple.settings.PrivacySecurity.extension', anchor: 'Privacy_AllFiles', appPath });
        return true;
      }
      if (pathname === '/api/media/reveal-app' && req.method === 'POST') {
        if (mode !== 'local' || process.platform !== 'darwin') {
          json(res, 404, { error: '仅本机 macOS 应用支持定位程序' });
          return true;
        }
        const appPath = resolveLocalAppBundlePath();
        execFile('/usr/bin/open', ['-R', appPath], { timeout: 5000 }, () => {});
        json(res, 200, { ok: true, path: appPath });
        return true;
      }

      if (pathname === '/api/media/activate-app' && req.method === 'POST') {
        if (mode !== 'local' || process.platform !== 'darwin') { json(res, 404, { error: '仅本机 macOS 可用' }); return true; }
        const appPath = resolveLocalAppBundlePath();
        if (!/\.app$/.test(appPath) || !fs.existsSync(appPath)) { json(res, 404, { error: '找不到 WordPaper.app' }); return true; }
        execFile('/usr/bin/open', [appPath], { timeout: 5000 }, () => {});
        json(res, 200, { ok: true });
        return true;
      }

      if (pathname === '/api/media/open-apple-podcast' && req.method === 'POST') {
        if (mode !== 'local' || process.platform !== 'darwin') {
          json(res, 404, { error: '仅本机 macOS 应用支持跳转 Apple 播客' });
          return true;
        }
        const body = await readMediaJson(req);
        let url = String(body.url || '').trim();
        // macOS Podcasts.app uses podcasts:// (plural!) for Spotlight deep links; singular podcast:// treats URL as RSS feed!
        url = url.replace(/^podcast:\/\//i, 'podcasts://');
        if (!/^podcasts:\/\/podcasts\.apple\.com\/[a-zA-Z0-9_/?=&.%-]+$/.test(url)) {
          json(res, 400, { error: '无效的 Apple 播客链接' });
          return true;
        }
        execFile('/usr/bin/open', [url], { timeout: 5000 }, () => {});
        json(res, 200, { ok: true, url });
        return true;
      }

      if (pathname === '/api/media/local-magpie' && req.method === 'GET') {
        if (mode !== 'local') { json(res, 200, { ok: true, available: false, models: [], items: [] }); return true; }
        const discovered = await aiModel.discoverLocalMagpie();
        json(res, 200, {
          ok: true,
          available: Boolean(discovered.available),
          source: discovered.source,
          baseUrl: discovered.baseUrl,
          defaultBaseUrl: discovered.defaultBaseUrl,
          model: discovered.model,
          protocol: discovered.protocol || 'magpie',
          models: discovered.models || [],
          items: discovered.items || [],
          hasNativeConfig: Boolean(discovered.hasNativeConfig),
          lanKeyAvailable: Boolean(discovered.lanKeyAvailable || discovered.apiKey),
        });
        return true;
      }

      if (pathname === '/api/media/bind-local-magpie' && req.method === 'POST') {
        if (mode !== 'local') { json(res, 404, { error: '仅本机模式支持直连 Magpie' }); return true; }
        const reqBody = await readMediaJson(req).catch(() => ({}));
        const requestedModel = String(reqBody && reqBody.model || '').trim();
        const customBaseUrl = String(reqBody && reqBody.baseUrl || '').trim();
        const customKey = typeof reqBody?.apiKey === 'string' ? reqBody.apiKey.trim() : '';
        let cfg;
        if (customBaseUrl) {
          const normalized = aiModel.normalizeBaseUrl(customBaseUrl, 'magpie', true);
          const fallbackKey = (!customKey && normalized.loopback) ? (aiModel.readNativeMagpieCredentials().apiKey || '') : '';
          cfg = {
            baseUrl: normalized.baseUrl,
            apiKey: customKey || fallbackKey,
            protocol: 'magpie',
            model: requestedModel || 'auto/deepseek-v4.1-flash',
            fallbackModels: [],
            models: [],
          };
        } else {
          const discovered = await aiModel.discoverLocalMagpie({ probeTimeoutMs: 3000 });
          if (!discovered.available) {
            json(res, 404, { error: '未检测到本机运行中的 Magpie（127.0.0.1:3425）。若 Magpie 运行在局域网或 Tailscale 其他设备，请在下方选择「Magpie」接口格式并填写对应地址后拉取模型。' });
            return true;
          }
          cfg = discovered;
        }
        const probe = await completeWithMagpie(cfg, [{ role: 'user', content: 'Reply with OK only.' }], 32, requestedModel || undefined);
        const boundCfg = { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey || '', protocol: cfg.protocol || 'magpie', model: probe.model };
        const isMirrored = Boolean(typeof mirroring === 'function' && mirroring());
        if (session && storage && storage.models && typeof storage.models.save === 'function') {
          const saved = storage.models.save(session.user.id, boundCfg);
          json(res, 200, {
            ok: true,
            ...saved,
            scope: 'device',
            mirrored: isMirrored,
            protocol: boundCfg.protocol,
            baseUrl: boundCfg.baseUrl,
            model: boundCfg.model,
            message: isMirrored
              ? `已一键连接 Magpie（${boundCfg.model}）并保存在本机直接调用 ✓`
              : `已一键直连 Magpie（${boundCfg.model}）✓`,
          });
          return true;
        }
        json(res, 200, { ok: true, protocol: boundCfg.protocol, baseUrl: boundCfg.baseUrl, model: boundCfg.model, message: `Magpie 已验证可用（${boundCfg.model}）✓` });
        return true;
      }

      if (pathname === '/api/media/open-podcast-cache' && req.method === 'POST') {
        if (mode !== 'local' || process.platform !== 'darwin') {
          json(res, 404, { error: '仅本机 macOS 支持打开缓存目录' });
          return true;
        }
        const cacheDir = path.join(os.homedir(), 'Library', 'Group Containers', '243LU875E5.groups.com.apple.podcasts', 'Library', 'Cache');
        execFile('/usr/bin/open', [cacheDir], { timeout: 5000 }, () => {});
        json(res, 200, { ok: true, path: cacheDir });
        return true;
      }

      if (pathname === '/api/media/podcasts/upload' && req.method === 'POST') {
        const parsedUrl = new URL(req.url, 'http://localhost');
        const fileName = decodeURIComponent(parsedUrl.searchParams.get('name') || 'podcast.mp3');
        const vocabLibrary = parsedUrl.searchParams.get('vocabLibrary') || 'ielts';
        const targetLang = parsedUrl.searchParams.get('targetLang') || 'zh';
        const raw = await readBody(req, 220 * 1024 * 1024);
        if (!raw || !raw.length) { json(res, 400, { error: '未收到音频文件数据' }); return true; }
        const rawExt = path.extname(fileName).toLowerCase();
        const ext = ALLOWED_UPLOAD_AUDIO_EXTS.has(rawExt) ? rawExt : '.mp3';
        const stem = path.basename(fileName, rawExt || ext);
        const tmpDir = path.join(dataDir, 'media', 'podcasts', 'audio');
        fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
        const audioFile = path.join(tmpDir, `upload_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
        fs.writeFileSync(audioFile, raw);

        // If this MP3 came from Apple Podcasts cache (UUID filename), auto-resolve its real title + TTML + RSS transcript!
        const appleMeta = mode === 'local' ? podcastStoreMod.resolveAppleEpisodeByUuid(stem) : null;
        let subtitleText = '';
        let subtitleFileName = '';
        let transcriptSource = appleMeta && appleMeta.ttmlPath ? 'apple-ttml' : 'none';
        if (appleMeta && !appleMeta.ttmlPath && appleMeta.feedUrl) {
          const rssTr = await tryFetchRssTranscript(appleMeta.feedUrl, appleMeta.title, appleMeta.audioUrl);
          if (rssTr) {
            subtitleText = rssTr.subtitleText;
            subtitleFileName = rssTr.subtitleFileName;
            transcriptSource = rssTr.source;
          }
        }
        const doc = podcasts.importPodcast({
          source: appleMeta ? 'apple-podcasts' : 'local',
          title: (appleMeta && appleMeta.title) || fileName,
          showTitle: (appleMeta && appleMeta.showTitle) || '本地播客',
          audioPath: audioFile,
          ttmlPath: (appleMeta && appleMeta.ttmlPath) || '',
          subtitleText,
          subtitleFileName,
          durationSec: (appleMeta && appleMeta.durationSec) || 0,
          vocabLibrary,
          customWords: readCustomWords(session),
          targetLang,
        });
        doc.ownedAudio = true;
        podcasts.save(doc);
        invalidateAppleNowCache();
        json(res, 200, {
          ok: true,
          podcast: podcasts.summarizePodcast(doc),
          cues: doc.cues,
          vocabMatch: doc.vocabMatch,
          transcriptSource,
        });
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
        let safeFilePath = '';
        if (body.filePath) {
          safeFilePath = validateLocalMediaPath(body.filePath, 'novel', dataDir, mode);
        }
        const doc = novels.importNovel({
          source: body.source || (safeFilePath ? 'apple-books' : 'local'),
          filePath: safeFilePath || undefined,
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
          notes: [],
          pageNotes: [],
        });
        return true;
      }

      const novelMatch = /^\/api\/media\/novels\/([a-zA-Z0-9_-]+)(?:\/(translate|match-vocab|find-word|notes)(?:\/([a-zA-Z0-9_-]+))?)?$/.exec(pathname);
      if (novelMatch) {
        const id = novelMatch[1];
        const action = novelMatch[2] || '';
        const subId = novelMatch[3] || '';

        if (!action && !subId && req.method === 'GET') {
          const doc = novels.get(id);
          if (!doc) { json(res, 404, { error: '找不到该小说' }); return true; }
          const pageIndex = Math.max(0, Math.min(doc.pages.length - 1, Number(doc.pageIndex) || 0));
          const notes = novels.listNotes(id) || [];
          const pageNotes = notes.filter(n => n && Number(n.pageIndex) === pageIndex);
          json(res, 200, {
            ok: true,
            novel: novels.summarizeNovel(doc),
            page: doc.pages[pageIndex] || null,
            vocabMatch: doc.vocabMatch || { totalHits: 0, uniqueCount: 0, matches: [] },
            notes,
            pageNotes,
          });
          return true;
        }

        if (!action && !subId && req.method === 'PATCH') {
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
          const pageOnly = Number.isInteger(Number(body.pageIndex)) && !body.displayMode && !body.targetLang;
          if (pageOnly && novels.saveFast) novels.saveFast(doc);
          else novels.save(doc);
          const pageNotes = novels.listNotes(id, { pageIndex: doc.pageIndex }) || [];
          json(res, 200, {
            ok: true,
            novel: novels.summarizeNovel(doc),
            page: doc.pages[doc.pageIndex] || null,
            pageNotes,
          });
          return true;
        }

        if (!action && !subId && req.method === 'DELETE') {
          const ok = novels.remove(id);
          json(res, ok ? 200 : 404, ok ? { ok: true } : { error: '找不到该小说' });
          return true;
        }

        if (action === 'find-word' && !subId && req.method === 'GET') {
          const parsedUrl = new URL(req.url, 'http://localhost');
          const q = String(parsedUrl.searchParams.get('q') || '').trim();
          if (!q) { json(res, 400, { error: '请输入要查找的词汇' }); return true; }
          const limit = Number(parsedUrl.searchParams.get('limit')) || 80;
          const result = novels.findWordPages(id, q, { limit });
          if (!result) { json(res, 404, { error: '找不到该小说' }); return true; }
          json(res, 200, { ok: true, ...result });
          return true;
        }

        if (action === 'notes' && !subId && req.method === 'GET') {
          const parsedUrl = new URL(req.url, 'http://localhost');
          const rawPage = parsedUrl.searchParams.get('pageIndex');
          const word = parsedUrl.searchParams.get('word') || '';
          const opts = {};
          if (rawPage !== null && rawPage !== '' && Number.isInteger(Number(rawPage))) {
            opts.pageIndex = Number(rawPage);
          }
          if (word) opts.word = word;
          const notes = novels.listNotes(id, opts);
          if (!notes) { json(res, 404, { error: '找不到该小说' }); return true; }
          json(res, 200, { ok: true, notes });
          return true;
        }

        if (action === 'notes' && !subId && req.method === 'POST') {
          const body = await readMediaJson(req);
          const result = novels.addNote(id, {
            word: body.word,
            pageIndex: body.pageIndex,
            note: body.note,
            quote: body.quote,
            color: body.color,
          });
          if (!result) { json(res, 404, { error: '找不到该小说' }); return true; }
          json(res, 200, {
            ok: true,
            note: result.note,
            notes: result.notes,
            pageNotes: result.pageNotes,
            novel: novels.summarizeNovel(result.doc),
          });
          return true;
        }

        if (action === 'notes' && subId && req.method === 'PATCH') {
          const body = await readMediaJson(req);
          const result = novels.updateNote(id, subId, {
            word: body.word,
            note: body.note,
            quote: body.quote,
            color: body.color,
          });
          if (!result) { json(res, 404, { error: '找不到该小说或标注' }); return true; }
          json(res, 200, {
            ok: true,
            note: result.note,
            notes: result.notes,
            pageNotes: result.pageNotes,
            novel: novels.summarizeNovel(result.doc),
          });
          return true;
        }

        if (action === 'notes' && subId && req.method === 'DELETE') {
          const result = novels.deleteNote(id, subId);
          if (!result) { json(res, 404, { error: '找不到该小说或标注' }); return true; }
          json(res, 200, {
            ok: true,
            notes: result.notes,
            pageNotes: result.pageNotes,
            novel: novels.summarizeNovel(result.doc),
          });
          return true;
        }

        if (action === 'match-vocab' && !subId && req.method === 'POST') {
          const body = await readMediaJson(req);
          const doc = novels.rematchVocab(id, body.vocabLibrary || 'ielts', readCustomWords(session));
          if (!doc) { json(res, 404, { error: '找不到该小说' }); return true; }
          json(res, 200, { ok: true, novel: novels.summarizeNovel(doc), vocabMatch: doc.vocabMatch });
          return true;
        }

        if (action === 'translate' && !subId && req.method === 'POST') {
          const doc = novels.get(id);
          if (!doc) { json(res, 404, { error: '找不到该小说' }); return true; }
          const body = await readMediaJson(req);
          const targetLang = body.targetLang && translator.TARGET_LANGUAGES[body.targetLang]
            ? body.targetLang : (doc.targetLang || 'en');
          const startPage = Math.max(0, Math.min(doc.pages.length - 1, Number.isInteger(Number(body.pageIndex)) ? Number(body.pageIndex) : doc.pageIndex));
          const count = Math.max(1, Math.min(5, Number(body.count) || 1));
          const modelCfg = getModelConfig(session);
          const translatedResults = [];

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
            translatedResults.push({ pi, out });
          }
          // Re-read latest doc so concurrent desktop page turns during AI latency are preserved.
          const latest = novels.get(id) || doc;
          const translatedIndices = [];
          for (const { pi, out } of translatedResults) {
            const targetPage = latest.pages && latest.pages[pi];
            if (!targetPage) continue;
            if (!targetPage.translations) targetPage.translations = {};
            targetPage.translations[targetLang] = out;
            translatedIndices.push(pi);
          }
          latest.targetLang = targetLang;
          // Incremental per-page vocab matching + single atomic disk write (no 5,000-page rescan or double write).
          const updated = translatedIndices.length
            ? (novels.rematchVocabPages(id, translatedIndices, latest.vocabLibrary || 'ielts', readCustomWords(session), latest) || latest)
            : novels.save(latest);
          json(res, 200, {
            ok: true,
            translatedPages: translatedIndices.length,
            model: (modelCfg && modelCfg.model) || '',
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
          languages: translator.TARGET_LANGUAGES,
        });
        return true;
      }

      if (pathname === '/api/media/podcasts/apple-podcasts' && req.method === 'GET') {
        const scanned = mode === 'local' ? podcastStoreMod.scanApplePodcasts() : { episodes: [], permissionRequired: false };
        json(res, 200, {
          ok: true,
          episodes: scanned.episodes,
          permissionRequired: scanned.permissionRequired,
          ...(scanned.signatureState ? { signatureState: scanned.signatureState } : {}),
          errorDetail: scanned.errorDetail || '',
        });
        return true;
      }

      // What Apple Podcasts is playing right now (episode + live position + optional target track status).
      if (pathname === '/api/media/podcasts/apple-now' && req.method === 'GET') {
        if (mode !== 'local') { json(res, 200, { ok: true, episode: null }); return true; }
        const parsedUrl = new URL(req.url, 'http://localhost');
        const targetTrackId = String(parsedUrl.searchParams.get('trackId') || '').trim();
        const cacheKey = targetTrackId;
        const cached = appleNowCache.get(cacheKey);
        if (cached && (Date.now() - cached.at) < APPLE_NOW_CACHE_TTL_MS) {
          json(res, 200, cached.payload);
          return true;
        }
        let job = appleNowInFlight.get(cacheKey);
        if (!job) {
          job = Promise.resolve().then(() => {
            const now = podcastStoreMod.readAppleNowPlaying({ targetTrackId });
            const list = podcasts.list();
            const scrubEpisode = (ep) => {
              if (!ep) return;
              const existing = ep.trackId ? list.find(p => p.trackId && p.trackId === ep.trackId) : null;
              ep.podcastId = existing ? existing.id : '';
              ep.hasTranscript = Boolean(ep.ttmlPath);
              ep.hasAppleTranscript = Boolean(ep.ttmlPath || ep.transcriptId || ep.hasTranscriptId);
              delete ep.audioPath;
              delete ep.ttmlPath; // keep local paths server-side
            };
            scrubEpisode(now.episode);
            scrubEpisode(now.targetEpisode);
            if (appleNowCache.size >= 16 && !appleNowCache.has(cacheKey)) {
              const oldest = appleNowCache.keys().next().value;
              if (oldest !== undefined) appleNowCache.delete(oldest);
            }
            appleNowCache.set(cacheKey, { at: Date.now(), payload: now });
            return now;
          }).finally(() => {
            appleNowInFlight.delete(cacheKey);
          });
          appleNowInFlight.set(cacheKey, job);
        }
        const payload = await job;
        json(res, 200, payload);
        return true;
      }

      // Seamless takeover: stop & dismiss Apple Podcasts (com.apple.podcasts) reliably on macOS 13–27+,
      // read the flushed exact playhead from MTLibrary.sqlite-wal, attach official TTML / RSS transcript
      // + Shazam signature, and resume at the exact position in WordPaper without double audio.
      if (pathname === '/api/media/podcasts/apple-takeover' && req.method === 'POST') {
        if (mode !== 'local') { json(res, 403, { error: '仅本机可用' }); return true; }
        const body = await readMediaJson(req).catch(() => ({}));
        const requestedTrackId = String(body.trackId || '').trim().replace(/\D/g, '');
        const beforeNow = podcastStoreMod.readAppleNowPlaying({ targetTrackId: requestedTrackId, forceRuntimeProbe: true });
        if (beforeNow.permissionRequired) {
          json(res, 200, {
            ok: false,
            permissionRequired: true,
            ...(beforeNow.signatureState ? { signatureState: beforeNow.signatureState } : {}),
          });
          return true;
        }

        let ep = null;
        if (requestedTrackId) {
          ep = (beforeNow.episode && beforeNow.episode.trackId === requestedTrackId)
            ? beforeNow.episode
            : (beforeNow.targetEpisode || podcastStoreMod.resolveAppleEpisodeByTrackId(requestedTrackId));
        } else {
          ep = beforeNow.episode;
        }
        if (!ep) { json(res, 404, { error: 'Apple 播客里还没有正在听的单集' }); return true; }

        const initialPlayhead = Math.max(0, Number(ep.playhead) || 0);
        const initialLastPlayedAt = Number(ep.lastPlayedAt) || 0;
        const initialPlaying = Boolean(ep.playing);

        // Always stop & dismiss Podcasts.app when running — never depend on a 13s ZLASTDATEPLAYED window!
        const stopStartedAt = Date.now();
        const stopRes = await podcastStoreMod.stopApplePodcastsPlayback();
        const wasApplePlaying = Boolean(initialPlaying || stopRes.wasPlaying);
        let startAt = Math.max(0, Number(ep.position ?? initialPlayhead) || 0);

        if (stopRes.wasRunning) {
          // Graceful Cocoa termination flushes CoreData (ZPLAYHEAD / ZLASTDATEPLAYED) into MTLibrary.sqlite-wal.
          for (let i = 0; i < 4; i++) {
            if (i > 0) await new Promise(r => setTimeout(r, 80));
            const afterNow = podcastStoreMod.readAppleNowPlaying({ targetTrackId: ep.trackId, forceRuntimeProbe: i === 3 });
            const afterEp = (afterNow.episode && afterNow.episode.trackId === ep.trackId)
              ? afterNow.episode
              : afterNow.targetEpisode;
            if (afterEp) {
              if (afterEp.ttmlPath && !ep.ttmlPath) ep.ttmlPath = afterEp.ttmlPath;
              if (afterEp.audioPath && !ep.audioPath) ep.audioPath = afterEp.audioPath;
              const flushedFresh = (Number(afterEp.lastPlayedAt) || 0) >= stopStartedAt - 1500
                || Math.abs((Number(afterEp.playhead) || 0) - initialPlayhead) > 0.05;
              if (flushedFresh) {
                startAt = Math.max(0, Number(afterEp.playhead) || 0);
                break;
              }
            }
            if (wasApplePlaying && initialLastPlayedAt > 0 && (stopStartedAt - initialLastPlayedAt) <= 900000) {
              const est = initialPlayhead + Math.max(0, stopStartedAt - initialLastPlayedAt) / 1000;
              startAt = ep.durationSec > 0 ? Math.min(ep.durationSec, est) : est;
            }
          }
        }

        const customWords = readCustomWords(session);
        const existing = ep.trackId ? podcasts.list().find(p => p.trackId && p.trackId === ep.trackId) : null;
        let doc = existing ? podcasts.get(existing.id) : null;
        if (doc) {
          if (ep.ttmlPath && fs.existsSync(ep.ttmlPath)) {
            if (!doc.cues || !doc.cues.length) {
              doc = podcasts.attachSubtitles(doc.id, fs.readFileSync(ep.ttmlPath, 'utf8'), path.basename(ep.ttmlPath), customWords) || doc;
            } else if (podcastStoreMod.addWordTimingsFromTtml(doc, ep.ttmlPath)) {
              podcasts.save(doc);
            }
          } else if ((!doc.cues || !doc.cues.length) && (ep.feedUrl || doc.feedUrl)) {
            const rssTr = await tryFetchRssTranscript(ep.feedUrl || doc.feedUrl, ep.title || doc.title, ep.audioUrl || doc.audioUrl);
            if (rssTr) {
              doc = podcasts.attachSubtitles(doc.id, rssTr.subtitleText, rssTr.subtitleFileName, customWords) || doc;
            }
          }
          let dirty = false;
          if (ep.audioPath && doc.audioPath !== ep.audioPath) { doc.audioPath = ep.audioPath; dirty = true; }
          if (ep.audioUrl && !doc.audioUrl) { doc.audioUrl = ep.audioUrl; dirty = true; }
          if (ep.appleEpisodeUrl && !doc.appleEpisodeUrl) { doc.appleEpisodeUrl = ep.appleEpisodeUrl; dirty = true; }
          if (dirty) podcasts.save(doc);
        } else {
          let subtitleText = '';
          let subtitleFileName = '';
          if (!ep.ttmlPath && ep.feedUrl) {
            const rssTr = await tryFetchRssTranscript(ep.feedUrl, ep.title, ep.audioUrl);
            if (rssTr) {
              subtitleText = rssTr.subtitleText;
              subtitleFileName = rssTr.subtitleFileName;
            }
          }
          doc = podcasts.importPodcast({
            source: 'apple-podcasts',
            title: ep.title || `Apple 播客 (${ep.trackId || '单集'})`,
            showTitle: ep.showTitle || 'Apple 播客',
            audioPath: ep.audioPath,
            audioUrl: ep.audioUrl,
            trackId: ep.trackId,
            feedUrl: ep.feedUrl,
            appleEpisodeUrl: ep.appleEpisodeUrl,
            ttmlPath: ep.ttmlPath,
            subtitleText,
            subtitleFileName,
            durationSec: ep.durationSec,
            vocabLibrary: body.vocabLibrary || 'ielts',
            customWords,
            targetLang: body.targetLang || 'zh',
          });
        }
        const sigPath = podcastStoreMod.findAppleEpisodeShazamSig({ trackId: ep.trackId, ttmlPath: ep.ttmlPath, transcriptId: ep.transcriptId });
        if (sigPath && doc.shazamSigPath !== sigPath) { doc.shazamSigPath = sigPath; podcasts.save(doc); }
        invalidateAppleNowCache();
        json(res, 200, {
          ok: true,
          podcastId: doc.id,
          startAt: Math.max(0, Number(startAt) || 0),
          pausedApple: Boolean(stopRes.stopped),
          wasApplePlaying,
          closedAppleApp: Boolean(stopRes.wasRunning && stopRes.terminated),
          cueCount: (doc.cues || []).length,
        });
        return true;
      }

      // Direct import from Apple Podcasts share link (podcasts.apple.com/.../id...?i=...), Xiaoyuzhou/web episode page, direct audio URL, or RSS feed URL
      if (pathname === '/api/media/podcasts/fetch-url' && req.method === 'POST') {
        const body = await readMediaJson(req);
        const inputUrl = String(body.url || '').trim();
        if (!/^https?:\/\//i.test(inputUrl)) {
          json(res, 400, { error: '请粘贴有效的 Apple 播客链接、小宇宙单集链接或 RSS 地址（以 https:// 开头）' });
          return true;
        }
        await resolveSafeRemoteUrl(inputUrl);

        // Direct audio file URL (.mp3/.m4a/.wav/.aac/.ogg)
        if (/\.(mp3|m4a|wav|aac|ogg)(?:[?#].*)?$/i.test(inputUrl)) {
          let titleFromUrl = '在线播客音频';
          try { titleFromUrl = decodeURIComponent(path.basename(new URL(inputUrl).pathname)).replace(/\.[^.]+$/, '') || titleFromUrl; } catch {}
          const doc = podcasts.importPodcast({
            source: 'rss',
            title: titleFromUrl,
            showTitle: '在线播客',
            audioUrl: inputUrl,
            vocabLibrary: body.vocabLibrary || 'ielts',
            customWords: readCustomWords(session),
            targetLang: body.targetLang || 'zh',
          });
          invalidateAppleNowCache();
          json(res, 200, { ok: true, podcast: podcasts.summarizePodcast(doc), cues: doc.cues, vocabMatch: doc.vocabMatch, transcriptFetched: false, transcriptSource: 'none' });
          return true;
        }

        let feedUrl = inputUrl;
        let episodeHintId = '';
        let showTitle = '';
        let matchedEp = null; // { title, showTitle, audioPath, audioUrl, guid, durationSec, ttmlPath }
        const appleShow = /podcasts\.apple\.com\/[^?#]*\/id(\d+)/i.exec(inputUrl);
        if (appleShow) {
          const parsedApple = new URL(inputUrl);
          episodeHintId = (parsedApple.searchParams.get('i') || '').replace(/\D/g, '');
          // 1) Check local Apple Podcasts DB & cached TTML first (handles ANY episode age + instant TTML!)
          if (episodeHintId && mode === 'local') {
            const localMeta = podcastStoreMod.resolveAppleEpisodeByTrackId(episodeHintId);
            if (localMeta) {
              matchedEp = {
                title: localMeta.title || '',
                showTitle: localMeta.showTitle || '',
                audioPath: localMeta.audioPath || '',
                audioUrl: localMeta.audioUrl || '',
                durationSec: localMeta.durationSec || 0,
                ttmlPath: localMeta.ttmlPath || '',
                guid: '',
              };
              if (localMeta.feedUrl) feedUrl = localMeta.feedUrl;
              if (localMeta.showTitle) showTitle = localMeta.showTitle;
            }
          }
          // 2) Query iTunes Lookup API with entity=podcastEpisode&limit=200 so `?i=<trackId>` maps to the EXACT episode!
          const lookupUrls = [
            `https://itunes.apple.com/lookup?id=${appleShow[1]}&entity=podcastEpisode&limit=200`,
            `https://itunes.apple.com/lookup?id=${appleShow[1]}&country=us&entity=podcastEpisode&limit=200`,
          ];
          for (const lu of lookupUrls) {
            try {
              const lookupJson = JSON.parse(await fetchRemoteText(lu));
              const results = Array.isArray(lookupJson.results) ? lookupJson.results : [];
              const showInfo = results.find(x => x.feedUrl);
              if (showInfo) {
                if (!feedUrl || feedUrl === inputUrl) feedUrl = showInfo.feedUrl;
                if (!showTitle) showTitle = showInfo.collectionName || showInfo.trackName || '';
              }
              if (episodeHintId) {
                const epInfo = results.find(x => x.wrapperType === 'podcastEpisode' && String(x.trackId) === episodeHintId);
                if (epInfo) {
                  matchedEp = {
                    title: epInfo.trackName || (matchedEp && matchedEp.title) || '',
                    showTitle: epInfo.collectionName || showTitle || (matchedEp && matchedEp.showTitle) || '',
                    audioPath: (matchedEp && matchedEp.audioPath) || '',
                    audioUrl: epInfo.episodeUrl || (matchedEp && matchedEp.audioUrl) || '',
                    durationSec: epInfo.trackTimeMillis ? Math.round(epInfo.trackTimeMillis / 1000) : ((matchedEp && matchedEp.durationSec) || 0),
                    ttmlPath: (matchedEp && matchedEp.ttmlPath) || '',
                    guid: epInfo.episodeGuid || '',
                  };
                  break;
                }
              }
              if (showInfo && !episodeHintId) break;
            } catch {}
          }
          if ((!feedUrl || feedUrl === inputUrl) && !(matchedEp && (matchedEp.audioUrl || matchedEp.audioPath))) {
            throw Object.assign(new Error('未能从该 Apple 播客链接解析出单集或 RSS 源'), { status: 404 });
          }
        }

        // Parse RSS feed (or HTML page with og:audio for Xiaoyuzhou / podcast web pages)
        let epTitle = (matchedEp && matchedEp.title) || '';
        let audioPath = (matchedEp && matchedEp.audioPath) || '';
        let audioUrl = (matchedEp && matchedEp.audioUrl) || '';
        let durationSec = (matchedEp && matchedEp.durationSec) || 0;
        let ttmlPath = (matchedEp && matchedEp.ttmlPath) || '';
        let subtitleText = '';
        let subtitleFileName = '';
        let transcriptSource = ttmlPath ? 'apple-ttml' : 'none';

        if (feedUrl && feedUrl !== inputUrl || !appleShow) {
          let rawDoc = '';
          try { rawDoc = await fetchRemoteText(feedUrl); } catch {}
          if (rawDoc && /<item\b/i.test(rawDoc)) {
            const pickTag = (src, tag) => {
              const m = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(src);
              return m ? m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '').trim() : '';
            };
            const headPart = rawDoc.split(/<item\b/i)[0];
            if (!showTitle) showTitle = pickTag(headPart, 'title') || 'RSS 播客';
            const allItems = rawDoc.split(/<item\b[^>]*>/i).slice(1);
            let chosen = null;
            if (matchedEp) {
              const normTarget = String(matchedEp.title || '').trim().toLowerCase();
              const targetAudio = String(matchedEp.audioUrl || '').split('?')[0];
              chosen = allItems.find(it =>
                (matchedEp.guid && it.includes(matchedEp.guid))
                || (targetAudio && it.includes(targetAudio))
                || (normTarget && pickTag(it, 'title').trim().toLowerCase() === normTarget)
                || (normTarget.length >= 10 && pickTag(it, 'title').trim().toLowerCase().includes(normTarget.slice(0, 24)))
              ) || null;
            } else if (episodeHintId) {
              chosen = allItems.find(it => it.includes(episodeHintId)) || null;
              if (!chosen) {
                throw Object.assign(new Error(`未能定位到单集 i=${episodeHintId}（该单集可能早于最近 200 期；请直接点击「Apple 播客」从本机库导入）`), { status: 404 });
              }
            } else {
              chosen = allItems[0] || null;
            }
            if (chosen) {
              if (!epTitle) epTitle = pickTag(chosen, 'title') || '未命名单集';
              if (!audioUrl) {
                const encMatch = /<enclosure\b[^>]*\burl=["']([^"']+)["']/i.exec(chosen);
                if (encMatch) audioUrl = encMatch[1].replace(/&amp;/g, '&');
              }
              if (!ttmlPath) {
                const trMatch = /<podcast:transcript\b([^>]+)\/?>/i.exec(chosen);
                if (trMatch) {
                  const trUrl = /\burl=["']([^"']+)["']/i.exec(trMatch[1])?.[1]?.replace(/&amp;/g, '&');
                  const trType = /\btype=["']([^"']+)["']/i.exec(trMatch[1])?.[1] || '';
                  if (trUrl) {
                    try {
                      subtitleText = await fetchRemoteText(trUrl);
                      subtitleFileName = /vtt/i.test(trType) || /\.vtt/i.test(trUrl) ? 'ep.vtt'
                        : (/ttml|xml/i.test(trType) ? 'ep.ttml' : 'ep.srt');
                      transcriptSource = 'rss-transcript';
                    } catch {}
                  }
                }
              }
            }
          } else if (rawDoc && !appleShow) {
            // HTML episode page fallback (e.g. Xiaoyuzhou / Castbox / web player with og:audio)
            const ogAudio = /<meta[^>]+property=["']og:audio["'][^>]+content=["']([^"']+)["']/i.exec(rawDoc)?.[1]
              || /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:audio["']/i.exec(rawDoc)?.[1] || '';
            const ogTitle = /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i.exec(rawDoc)?.[1]
              || /<title>([^<]+)<\/title>/i.exec(rawDoc)?.[1] || '';
            if (ogAudio) {
              audioUrl = ogAudio.replace(/&amp;/g, '&');
              epTitle = epTitle || ogTitle.trim() || '在线播客单集';
              showTitle = showTitle || new URL(inputUrl).hostname;
            }
          }
        }

        if (!audioUrl && !audioPath) {
          throw Object.assign(new Error('未能从该链接提取到可播放的播客音频'), { status: 404 });
        }
        const appleEpUrl = appleShow
          ? (episodeHintId ? `podcasts://podcasts.apple.com/podcast/id${appleShow[1]}?i=${episodeHintId}` : `podcasts://podcasts.apple.com/podcast/id${appleShow[1]}`)
          : '';
        // If TTML not yet found via resolveAppleEpisodeByTrackId, check Apple local TTML by title/audioUrl as well
        if (!ttmlPath && mode === 'local') {
          const hit = podcastStoreMod.findAppleEpisodeTtml({ trackId: episodeHintId, audioUrl, title: epTitle });
          if (hit.ttmlPath) { ttmlPath = hit.ttmlPath; transcriptSource = 'apple-ttml'; }
        }
        const doc = podcasts.importPodcast({
          source: appleShow ? 'apple-podcasts' : 'rss',
          title: epTitle || '未命名单集',
          showTitle: showTitle || 'Apple 播客',
          audioPath,
          audioUrl,
          trackId: episodeHintId,
          feedUrl: feedUrl !== inputUrl ? feedUrl : '',
          appleEpisodeUrl: appleEpUrl,
          ttmlPath,
          subtitleText,
          subtitleFileName,
          durationSec,
          vocabLibrary: body.vocabLibrary || 'ielts',
          customWords: readCustomWords(session),
          targetLang: body.targetLang || 'zh',
        });
        invalidateAppleNowCache();
        json(res, 200, {
          ok: true,
          podcast: podcasts.summarizePodcast(doc),
          cues: doc.cues,
          vocabMatch: doc.vocabMatch,
          transcriptFetched: Boolean(doc.cues.length),
          transcriptSource,
          appleEpisodeUrl: doc.appleEpisodeUrl || '',
        });
        return true;
      }

      if (pathname === '/api/media/podcasts/import' && req.method === 'POST') {
        const body = await readMediaJson(req);
        let safeAudioPath = '';
        let safeTtmlPath = '';
        if (body.audioPath) {
          safeAudioPath = validateLocalMediaPath(body.audioPath, 'podcast-audio', dataDir, mode);
        }
        if (body.ttmlPath) {
          safeTtmlPath = validateLocalMediaPath(body.ttmlPath, 'podcast-ttml', dataDir, mode);
        }
        if (body.audioUrl) {
          await resolveSafeRemoteUrl(body.audioUrl);
        }
        if (body.feedUrl) {
          await resolveSafeRemoteUrl(body.feedUrl);
        }
        let subtitleText = body.subtitleText || '';
        let subtitleFileName = body.subtitleFileName || '';
        let title = body.title;
        let showTitle = body.showTitle;
        let audioPath = safeAudioPath || '';
        let audioUrl = body.audioUrl;
        let durationSec = body.durationSec;
        let trackId = body.trackId || '';
        let feedUrl = body.feedUrl || '';
        let appleEpisodeUrl = body.appleEpisodeUrl || '';
        let transcriptSource = safeTtmlPath ? 'apple-ttml' : (subtitleText ? 'manual' : 'none');
        // If user dragged a raw Apple Podcasts TTML file (transcript_<trackId>.ttml), auto-enrich title/show/audio!
        if (subtitleText && subtitleFileName && /\.ttml$/i.test(subtitleFileName) && !audioPath && !audioUrl && mode === 'local') {
          const mId = /(\d{8,})/.exec(subtitleFileName);
          if (mId) {
            trackId = trackId || mId[1];
            const meta = podcastStoreMod.resolveAppleEpisodeByTrackId(mId[1]);
            if (meta) {
              if (!title || /^transcript_\d+/i.test(String(title))) title = meta.title || title;
              if (!showTitle) showTitle = meta.showTitle || showTitle;
              if (meta.audioPath) audioPath = meta.audioPath;
              if (meta.audioUrl) audioUrl = meta.audioUrl;
              if (meta.durationSec) durationSec = meta.durationSec;
              if (meta.feedUrl) feedUrl = feedUrl || meta.feedUrl;
              if (meta.appleEpisodeUrl) appleEpisodeUrl = appleEpisodeUrl || meta.appleEpisodeUrl;
              transcriptSource = 'apple-ttml';
            }
          }
        }
        // Priority 2: if no local Apple TTML exists, automatically check the show's RSS <podcast:transcript>
        if (!safeTtmlPath && !subtitleText && feedUrl) {
          const rssTr = await tryFetchRssTranscript(feedUrl, title, audioUrl);
          if (rssTr) {
            subtitleText = rssTr.subtitleText;
            subtitleFileName = rssTr.subtitleFileName;
            transcriptSource = rssTr.source;
          }
        }
        const doc = podcasts.importPodcast({
          source: body.source || (audioPath ? 'apple-podcasts' : 'local'),
          title,
          showTitle,
          audioPath,
          audioUrl,
          trackId,
          feedUrl,
          appleEpisodeUrl,
          audioBase64: body.audioBase64,
          audioFileName: body.audioFileName,
          ttmlPath: safeTtmlPath || undefined,
          subtitleText,
          subtitleFileName,
          durationSec,
          vocabLibrary: body.vocabLibrary || 'ielts',
          customWords: readCustomWords(session),
          targetLang: body.targetLang || 'zh',
        });
        invalidateAppleNowCache();
        json(res, 200, {
          ok: true,
          podcast: podcasts.summarizePodcast(doc),
          cues: doc.cues,
          vocabMatch: doc.vocabMatch,
          transcriptSource,
          appleEpisodeUrl: doc.appleEpisodeUrl || '',
        });
        return true;
      }

      const podMatch = /^\/api\/media\/podcasts\/([a-zA-Z0-9_-]+)(?:\/(audio|subtitles|translate|sync-apple-ttml|align|scan-ad|skip-ad|whisper-fallback|match-vocab))?$/.exec(pathname);
      if (podMatch) {
        const id = podMatch[1];
        const action = podMatch[2] || '';

        if (action === 'audio' && ['GET', 'HEAD'].includes(req.method)) {
          const doc = podcasts.get(id);
          if (!doc || (!doc.audioPath && !doc.audioUrl)) { json(res, 404, { error: '找不到该播客音频' }); return true; }
          if (doc.audioPath && fs.existsSync(doc.audioPath)) {
            let safePath = '';
            if (mode === 'local') {
              safePath = validateLocalMediaPath(doc.audioPath, 'podcast-audio', dataDir, mode);
            } else {
              const realTarget = fs.realpathSync(path.resolve(doc.audioPath));
              const ownAudioRoot = path.join(dataDir, 'media', 'podcasts', 'audio');
              if (!isWithinRoot(realTarget, ownAudioRoot) || !fs.statSync(realTarget).isFile()) {
                json(res, 403, { error: '不允许读取受管目录之外的音频文件' });
                return true;
              }
              safePath = realTarget;
            }
            streamAudioFile(req, res, safePath);
            return true;
          }
          if (doc.audioUrl) {
            await proxyRemoteAudio(req, res, doc.audioUrl, 0, { podcastId: id, origUrl: doc.audioUrl });
            return true;
          }
          json(res, 404, { error: '音频文件不存在' });
          return true;
        }

        if (!action && req.method === 'GET') {
          let doc = podcasts.get(id);
          if (!doc) { json(res, 404, { error: '找不到该播客' }); return true; }
          // Older Apple imports only kept whole sentences: add Apple's per-word timings once.
          if (mode === 'local' && doc.cues && doc.cues.length && !doc.cues[0].words && !doc.wordTimingsChecked && (doc.trackId || doc.source === 'apple-podcasts')) {
            const hit = podcastStoreMod.findAppleEpisodeTtml({ trackId: doc.trackId, audioUrl: doc.audioUrl, title: doc.title });
            podcastStoreMod.addWordTimingsFromTtml(doc, hit && hit.ttmlPath);
            doc.wordTimingsChecked = true;
            podcasts.save(doc);
          }
          // Backfill isBasic flag once for podcasts imported before v2.7.5
          if (doc.vocabMatch && Array.isArray(doc.vocabMatch.matches) && doc.vocabMatch.matches.length && typeof doc.vocabMatch.matches[0].isBasic !== 'boolean') {
            const libId = doc.vocabLibrary || 'ielts';
            for (const m of doc.vocabMatch.matches) {
              if (m && typeof m.isBasic !== 'boolean') {
                m.isBasic = vocabMatcher.isBasicEnglishWord(m.word, libId);
              }
            }
            podcasts.save(doc);
          }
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
          if (ok) invalidateAppleNowCache();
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

        // Primary Hero: Apple Podcasts native local TTML cache -> RSS <podcast:transcript>
        if (action === 'sync-apple-ttml' && req.method === 'POST') {
          const doc = podcasts.get(id);
          if (!doc) { json(res, 404, { error: '找不到该播客' }); return true; }
          const found = mode === 'local' ? podcastStoreMod.findAppleEpisodeTtml({
            trackId: doc.trackId,
            audioUrl: doc.audioUrl,
            title: doc.title,
          }) : { ttmlPath: '', appleEpisodeUrl: '', hasAppleTranscript: false, permissionRequired: false };
          // Persist enriched metadata discovered from MTLibrary.sqlite
          let metaChanged = false;
          if (found.trackId && !doc.trackId) { doc.trackId = found.trackId; metaChanged = true; }
          if (found.feedUrl && !doc.feedUrl) { doc.feedUrl = found.feedUrl; metaChanged = true; }
          if (found.appleEpisodeUrl && (!doc.appleEpisodeUrl || /^podcast:\/\//i.test(doc.appleEpisodeUrl))) {
            doc.appleEpisodeUrl = found.appleEpisodeUrl;
            metaChanged = true;
          }
          if (metaChanged) podcasts.save(doc);

          if (found.ttmlPath && fs.existsSync(found.ttmlPath)) {
            const raw = fs.readFileSync(found.ttmlPath, 'utf8');
            const updated = podcasts.attachSubtitles(id, raw, path.basename(found.ttmlPath), readCustomWords(session)) || doc;
            const sigPath = podcastStoreMod.findAppleEpisodeShazamSig({
              trackId: updated.trackId,
              ttmlPath: found.ttmlPath,
              transcriptId: found.transcriptId,
            });
            if (sigPath && updated.shazamSigPath !== sigPath) {
              updated.shazamSigPath = sigPath;
              podcasts.save(updated);
            }
            invalidateAppleNowCache();
            json(res, 200, {
              ok: true,
              source: 'apple-ttml',
              podcast: podcasts.summarizePodcast(updated),
              cues: updated.cues,
              vocabMatch: updated.vocabMatch,
            });
            return true;
          }
          const feedToCheck = doc.feedUrl || found.feedUrl || '';
          if (feedToCheck) {
            const rssTr = await tryFetchRssTranscript(feedToCheck, doc.title, doc.audioUrl);
            if (rssTr) {
              const updated = podcasts.attachSubtitles(id, rssTr.subtitleText, rssTr.subtitleFileName, readCustomWords(session)) || doc;
              json(res, 200, {
                ok: true,
                source: 'rss-transcript',
                podcast: podcasts.summarizePodcast(updated),
                cues: updated.cues,
                vocabMatch: updated.vocabMatch,
              });
              return true;
            }
          }
          const appleUrl = doc.appleEpisodeUrl || found.appleEpisodeUrl || '';
          const whisperAvailable = mode === 'local' && Boolean(podcastStoreMod.findOptionalLocalWhisper());
          json(res, 200, {
            ok: false,
            permissionRequired: Boolean(found.permissionRequired),
            ...(found.signatureState ? { signatureState: found.signatureState } : {}),
            hasAppleTranscript: Boolean(found.hasAppleTranscript),
            appleEpisodeUrl: appleUrl,
            whisperAvailable,
            error: found.permissionRequired
              ? '需授权「完全磁盘访问权限」以读取 Apple 播客字幕（若系统设置中开关已打开仍提示无权限，请将 WordPaper 开关关闭后重新打开一次，再按 ⌘Q 重启 WordPaper）'
              : (appleUrl
                ? 'Apple 播客尚未将本集官方字幕缓存到本地：点「去播客点一下字幕」后将自动秒同步'
                : '本集暂未发现 Apple 官方字幕或 RSS 字幕'),
          });
          return true;
        }

        function resolvePodcastShazamSig(doc) {
          let sigPath = (doc.shazamSigPath && fs.existsSync(doc.shazamSigPath)) ? doc.shazamSigPath : '';
          if (!sigPath) {
            const hit = podcastStoreMod.findAppleEpisodeTtml({ trackId: doc.trackId, audioUrl: doc.audioUrl, title: doc.title });
            const tid = doc.trackId || (hit && hit.trackId) || '';
            sigPath = podcastStoreMod.findAppleEpisodeShazamSig({
              trackId: tid,
              ttmlPath: (hit && hit.ttmlPath) || '',
              transcriptId: (hit && hit.transcriptId) || '',
            });
            if (sigPath) {
              doc.shazamSigPath = sigPath;
              if (tid && !doc.trackId) doc.trackId = tid;
              podcasts.save(doc);
            }
          }
          return sigPath;
        }

        // Apple-native ShazamKit real-time DAI subtitle offset aligner (~65ms, +/- 20ms precision!)
        if (action === 'align' && req.method === 'POST') {
          if (mode !== 'local') { json(res, 200, { ok: false, aligned: false, reason: 'not_local' }); return true; }
          const doc = podcasts.get(id);
          if (!doc) { json(res, 404, { error: '找不到该播客' }); return true; }
          const body = await readMediaJson(req).catch(() => ({}));
          const audioTime = Math.max(0, Number(body.audioTime) || 0);
          const durationSec = Math.max(0, Number(body.durationSec) || Number(doc.durationSec) || 0);
          const sigPath = resolvePodcastShazamSig(doc);
          if (!sigPath) {
            json(res, 200, { ok: true, aligned: false, reason: 'no_signature' });
            return true;
          }
          const result = await shazamAligner.alignPodcastTimestamp({
            podcastId: id,
            sigPath,
            audioPath: doc.audioPath || '',
            audioUrl: doc.audioUrl || '',
            audioTime,
            durationSec,
          });
          json(res, 200, result);
          return true;
        }

        // Proactive DAI ad lookahead scanner (1 probe normal fast-path, binary-search exact adStart/adEnd on ad ahead)
        if (action === 'scan-ad' && req.method === 'POST') {
          if (mode !== 'local') { json(res, 200, { ok: false, adAhead: false, reason: 'not_local' }); return true; }
          const doc = podcasts.get(id);
          if (!doc) { json(res, 404, { error: '找不到该播客' }); return true; }
          const body = await readMediaJson(req).catch(() => ({}));
          const audioTime = Math.max(0, Number(body.audioTime) || 0);
          const durationSec = Math.max(0, Number(body.durationSec) || Number(doc.durationSec) || 0);
          const currentOffset = (body.currentOffset === null || body.currentOffset === undefined || body.currentOffset === '') ? NaN : Number(body.currentOffset);
          const lookaheadSec = Number(body.lookaheadSec) || 35;
          const sigPath = resolvePodcastShazamSig(doc);
          if (!sigPath) {
            json(res, 200, { ok: true, adAhead: false, reason: 'no_signature' });
            return true;
          }
          const result = await shazamAligner.scanUpcomingAd({
            podcastId: id,
            sigPath,
            audioPath: doc.audioPath || '',
            audioUrl: doc.audioUrl || '',
            audioTime,
            durationSec,
            currentOffset,
            lookaheadSec,
          });
          json(res, 200, result);
          return true;
        }

        // Instant DAI ad break skip resolver (Pre-roll at 0:00, manual seek into ad, or "⏭ 跳过广告")
        if (action === 'skip-ad' && req.method === 'POST') {
          if (mode !== 'local') { json(res, 200, { ok: false, skipped: false, reason: 'not_local' }); return true; }
          const doc = podcasts.get(id);
          if (!doc) { json(res, 404, { error: '找不到该播客' }); return true; }
          const body = await readMediaJson(req).catch(() => ({}));
          const audioTime = Math.max(0, Number(body.audioTime) || 0);
          const durationSec = Math.max(0, Number(body.durationSec) || Number(doc.durationSec) || 0);
          const prevOffset = (body.prevOffset === null || body.prevOffset === undefined || body.prevOffset === '') ? null : Number(body.prevOffset);
          const sigPath = resolvePodcastShazamSig(doc);
          if (!sigPath) {
            json(res, 200, { ok: true, skipped: false, reason: 'no_signature' });
            return true;
          }
          const result = await shazamAligner.findAdSkipTarget({
            podcastId: id,
            sigPath,
            audioPath: doc.audioPath || '',
            audioUrl: doc.audioUrl || '',
            audioTime,
            durationSec,
            prevOffset,
          });
          json(res, 200, result);
          return true;
        }

        // Pure optional manual fallback ONLY when no Apple/RSS official transcript exists AND user already has whisper-cli
        if (action === 'whisper-fallback' && req.method === 'POST') {
          if (mode !== 'local') { json(res, 403, { error: '仅本机模式可用' }); return true; }
          const doc = podcasts.get(id);
          if (!doc) { json(res, 404, { error: '找不到该播客' }); return true; }
          const audioSource = (doc.audioPath && fs.existsSync(doc.audioPath)) ? doc.audioPath : doc.audioUrl;
          if (!audioSource) { json(res, 400, { error: '该播客缺少音频源' }); return true; }
          const body = await readMediaJson(req).catch(() => ({}));
          const cues = await podcastStoreMod.transcribeOptionalFallback(audioSource, {
            startSec: Number(body.startSec) || 0,
            maxSec: 180,
          });
          if (!cues.length) { json(res, 400, { error: '未识别出语音文本' }); return true; }
          doc.cues = cues;
          const libWords = vocabMatcher.loadLibraryWords(doc.vocabLibrary || 'ielts', readCustomWords(session));
          doc.vocabMatch = vocabMatcher.matchVocabulary(cues.map(c => c.text).join('\n'), libWords, { libraryId: doc.vocabLibrary || 'ielts' });
          podcasts.save(doc);
          json(res, 200, {
            ok: true,
            source: 'whisper-fallback',
            podcast: podcasts.summarizePodcast(doc),
            cues: doc.cues,
            vocabMatch: doc.vocabMatch,
          });
          return true;
        }

        if (action === 'translate' && req.method === 'POST') {
          const doc = podcasts.get(id);
          if (!doc) { json(res, 404, { error: '找不到该播客' }); return true; }
          if (!doc.cues || !doc.cues.length) {
            json(res, 400, { error: '请先抓取 Apple 官方字幕或导入字幕后再翻译' });
            return true;
          }
          const body = await readMediaJson(req);
          const targetLang = body.targetLang && translator.TARGET_LANGUAGES[body.targetLang]
            ? body.targetLang : (doc.targetLang || 'zh');
          const startIdx = Math.max(0, Number(body.startIndex) || 0);
          const batchSize = Math.max(1, Math.min(40, Number(body.batchSize) || 25));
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

          let translated = [];
          if (toTranslate.length) {
            translated = await translator.translateSegments(modelCfg, toTranslate, targetLang, {
              allowPrivate: mode === 'local',
              kind: 'podcast',
            });
          }
          // Re-read latest doc before merging so concurrent translation workers never overwrite each other
          const latest = podcasts.get(id) || doc;
          if (toTranslate.length) {
            indices.forEach((cueIdx, i) => {
              if (!latest.cues[cueIdx]) return;
              if (!latest.cues[cueIdx].translations) latest.cues[cueIdx].translations = {};
              latest.cues[cueIdx].translations[targetLang] = translated[i] || '';
            });
          }
          latest.targetLang = targetLang;
          podcasts.save(latest);
          const updated = podcasts.rematchVocab(id, latest.vocabLibrary || 'ielts', readCustomWords(session)) || latest;
          const remaining = updated.cues.filter(c => !(c.translations && c.translations[targetLang])).length;
          json(res, 200, {
            ok: true,
            translatedCount: toTranslate.length,
            remaining,
            model: (modelCfg && modelCfg.model) || '',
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
        // Fallback to AI explanation if configured (automatically uses synced model or local Magpie)
        let aiEntry = null;
        try {
          const prompt = context
            ? `请用简洁中文解释单词 "${word}" 在句子 "${context}" 中的词性、音标（如有）、精准释义与常见用法（80字内）。`
            : `请用简洁中文解释单词 "${word}" 的音标、词性与核心释义（60字内）。`;
          const resp = await completeWithBestModel(session, [
            { role: 'system', content: '你是简洁精准的词典助手，直接返回释义，不要废话。' },
            { role: 'user', content: prompt },
          ], 256);
          aiEntry = {
            word,
            phonetic: localHit ? localHit.phonetic : '',
            pos: localHit ? localHit.pos : '',
            meaning: String((resp && (resp.text ?? resp.content)) || '').trim(),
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
