#!/usr/bin/env node
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const net = require('net');
const zlib = require('zlib');
const { promisify } = require('util');
const { execFile, spawn } = require('child_process');
const { openStorage, STATE_NAMESPACES } = require('./lib/storage');
const { createLocalGoogleAuth, PROVIDER: LOCAL_GOOGLE_PROVIDER } = require('./lib/local-google-auth');
const srsPolicy = require('./js/srs-policy');

const ROOT = __dirname;
const LOCAL_ENV_FILE = path.join(ROOT, '.env');
if (process.env.NODE_ENV !== 'test' && typeof process.loadEnvFile === 'function' && fs.existsSync(LOCAL_ENV_FILE)) {
  process.loadEnvFile(LOCAL_ENV_FILE);
}
const PORT = Number(process.env.PORT || 8770);
const HOST = process.env.HOST || '127.0.0.1';
const MODE = process.env.WORDPAPER_MODE || (isLoopbackHost(HOST) ? 'local' : 'public');
// Tests must opt into their own companion; the user's desktop may already be
// running on 8771 even when the test web server/database are isolated.
const COMPANION_PORT = Number(process.env.WORDPAPER_COMPANION_PORT || (process.env.NODE_ENV === 'test' ? 1 : 8771));
const COMPANION_ENABLED = MODE === 'local' && process.env.WORDPAPER_COMPANION_ENABLED !== '0';
const desktopCloudEnabled = MODE === 'local' && (process.env.WORDPAPER_DESKTOP_CLOUD === '1' ||
  Boolean(process.env.WORDPAPER_APP_BUNDLE && process.env.WORDPAPER_APP_BUNDLE.endsWith('.app')) ||
  (path.basename(ROOT) === 'Resources' && path.basename(path.dirname(ROOT)) === 'Contents' && path.dirname(path.dirname(ROOT)).endsWith('.app')));
const DATA_DIR = path.resolve(process.env.WORDPAPER_DATA_DIR || path.join(os.homedir(), '.wordpaper'));
const PUBLIC_ORIGIN = String(process.env.WORDPAPER_PUBLIC_ORIGIN || '').replace(/\/$/, '');
const PUBLIC_ORIGINS = additionalPublicOrigins();
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const SESSION_DAYS = Math.max(1, Math.min(365, Number(process.env.WORDPAPER_SESSION_DAYS) || 30));
const OAUTH_FLOW_SECONDS = 10 * 60;
const ACCOUNT_AUTH_MS = 10 * 60 * 1000;
const ACCOUNT_ERRORS = {
  identity_in_use: '这个第三方账号已绑定其他 WordPaper 账号，请先在原账号中解除绑定。',
  binding_changed: '绑定状态已经变化，请刷新后重试。',
  last_login_method: '请先添加另一种可用的登录方式，再解除绑定。',
  reauth_required: '请先验证当前账号，再管理绑定。',
  oauth_expired: '授权已过期或登录状态已改变，请重新尝试。',
  oauth_cancelled: '已取消授权，原有绑定保持不变。',
  oauth_failed: '授权未完成，原有绑定保持不变，请稍后重试。',
};
const EMAIL_CODE_SECONDS = 10 * 60;
const EMAIL_CODE_COOLDOWN_MS = 60 * 1000;
const GOOGLE_CLIENT_ID = String(process.env.WORDPAPER_GOOGLE_CLIENT_ID || '').trim();
const GOOGLE_CLIENT_SECRET = String(process.env.WORDPAPER_GOOGLE_CLIENT_SECRET || '').trim();
const GOOGLE_REDIRECT_URI = String(process.env.WORDPAPER_GOOGLE_REDIRECT_URI || '').trim();
const GITHUB_CLIENT_ID = String(process.env.WORDPAPER_GITHUB_CLIENT_ID || '').trim();
const GITHUB_CLIENT_SECRET = String(process.env.WORDPAPER_GITHUB_CLIENT_SECRET || '').trim();
const GITHUB_REDIRECT_URI = String(process.env.WORDPAPER_GITHUB_REDIRECT_URI || '').trim();
const OAUTH_NAMES = { google: 'Google', github: 'GitHub', wechat: '微信' };
const WECHAT_APP_ID = String(process.env.WORDPAPER_WECHAT_APP_ID || '').trim();
const WECHAT_APP_SECRET = String(process.env.WORDPAPER_WECHAT_APP_SECRET || '').trim();
const WECHAT_REDIRECT_URI = String(process.env.WORDPAPER_WECHAT_REDIRECT_URI || '').trim();
const RESEND_API_KEY = String(process.env.WORDPAPER_RESEND_API_KEY || '').trim();
const EMAIL_FROM = String(process.env.WORDPAPER_EMAIL_FROM || '').trim();
const MAX_JSON_BYTES = 25 * 1024 * 1024;
const MAX_PROXY_BYTES = 25 * 1024 * 1024;
const scryptAsync = promisify(crypto.scrypt);
const openSystemBrowser = process.platform === 'darwin'
  ? url => promisify(execFile)('/usr/bin/open', [url], { timeout: 5000 })
  : null;
const openLocalGoogleBrowser = process.env.NODE_ENV === 'test' && process.env.WORDPAPER_TEST_LOCAL_GOOGLE_BROWSER === '1'
  ? url => fs.promises.writeFile(path.join(DATA_DIR, 'test-google-authorization.txt'), url, { mode: 0o600 })
  : openSystemBrowser;

function providerEndpoint(envName, fallback) {
  return process.env.NODE_ENV === 'test' && process.env[envName] ? String(process.env[envName]) : fallback;
}

const GOOGLE_AUTHORIZATION_ENDPOINT = providerEndpoint('WORDPAPER_TEST_GOOGLE_AUTHORIZATION_ENDPOINT', 'https://accounts.google.com/o/oauth2/v2/auth');
const GOOGLE_TOKEN_ENDPOINT = providerEndpoint('WORDPAPER_TEST_GOOGLE_TOKEN_ENDPOINT', 'https://oauth2.googleapis.com/token');
const GOOGLE_USERINFO_ENDPOINT = providerEndpoint('WORDPAPER_TEST_GOOGLE_USERINFO_ENDPOINT', 'https://openidconnect.googleapis.com/v1/userinfo');
const GITHUB_AUTHORIZATION_ENDPOINT = providerEndpoint('WORDPAPER_TEST_GITHUB_AUTHORIZATION_ENDPOINT', 'https://github.com/login/oauth/authorize');
const GITHUB_TOKEN_ENDPOINT = providerEndpoint('WORDPAPER_TEST_GITHUB_TOKEN_ENDPOINT', 'https://github.com/login/oauth/access_token');
const GITHUB_USERINFO_ENDPOINT = providerEndpoint('WORDPAPER_TEST_GITHUB_USERINFO_ENDPOINT', 'https://api.github.com/user');
const WECHAT_AUTHORIZATION_ENDPOINT = providerEndpoint('WORDPAPER_TEST_WECHAT_AUTHORIZATION_ENDPOINT', 'https://open.weixin.qq.com/connect/qrconnect');
const WECHAT_TOKEN_ENDPOINT = providerEndpoint('WORDPAPER_TEST_WECHAT_TOKEN_ENDPOINT', 'https://api.weixin.qq.com/sns/oauth2/access_token');
const WECHAT_USERINFO_ENDPOINT = providerEndpoint('WORDPAPER_TEST_WECHAT_USERINFO_ENDPOINT', 'https://api.weixin.qq.com/sns/userinfo');
const RESEND_EMAIL_ENDPOINT = providerEndpoint('WORDPAPER_TEST_RESEND_ENDPOINT', 'https://api.resend.com/emails');

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('PORT 必须是 1-65535 的整数');
if (!Number.isInteger(COMPANION_PORT) || COMPANION_PORT < 1 || COMPANION_PORT > 65535) throw new Error('WORDPAPER_COMPANION_PORT 无效');

const databaseUrl = MODE === 'public' ? String(process.env.WORDPAPER_DATABASE_URL || '').trim() : '';
if (MODE === 'public') {
  const backend = String(process.env.WORDPAPER_STORAGE_BACKEND || '').trim();
  if (backend && !['sqlite', 'postgres'].includes(backend)) throw new Error('WORDPAPER_STORAGE_BACKEND 必须是 sqlite 或 postgres');
  if (backend === 'postgres' && !databaseUrl) throw new Error('云端 Postgres 缺少 WORDPAPER_DATABASE_URL');
  if (backend === 'sqlite' && databaseUrl) throw new Error('SQLite 与云端数据库配置冲突，请检查 WORDPAPER_STORAGE_BACKEND');
}
const modelKey = databaseUrl ? Buffer.from(process.env.WORDPAPER_MODEL_KEY_BASE64 || '', 'base64') : undefined;
if (databaseUrl && modelKey.length !== 32) throw new Error('WordPaper PostgreSQL 部署需要有效的 WORDPAPER_MODEL_KEY_BASE64');
const storage = openStorage(DATA_DIR, { databaseUrl, modelKey });
const desktopCloud = desktopCloudEnabled ? storage.desktopCloudStore(
  providerEndpoint('WORDPAPER_TEST_DESKTOP_CLOUD_ORIGIN', 'https://wordpaper-api.onrender.com')
) : null;
const backgroundObjects = databaseUrl && require('./lib/background-objects').createBackgroundObjects({
  origin: process.env.WORDPAPER_STORAGE_ORIGIN,
  key: process.env.WORDPAPER_STORAGE_SECRET,
  bucket: process.env.WORDPAPER_STORAGE_BUCKET || 'wordpaper-backgrounds',
});
async function expandBackground(userId, snapshot) {
  if (backgroundObjects && snapshot.state.settings) {
    snapshot.state.settings = await backgroundObjects.expand(userId, snapshot.state.settings);
  }
}
storage.deleteExpiredSessions();
storage.deleteExpiredOAuthFlows();

// 主账号镜像(卫星模式):本机作为上游账号的实时缓存 + 写入代理。
// 只有 local 模式允许配对/镜像;public 实例永远是权威数据源,不做卫星。
const upstream = require('./lib/upstream');
const updater = require('./lib/updater');
if (MODE === 'local') {
  upstream.init({
    storage,
    usernameKey,
    createUser: (username, key, hash) => storage.createUser(username, key, hash),
    findUserByKey: key => storage.findUserByKey(key),
  });
  upstream.startBackground();
}
function mirroring() { return MODE === 'local' && upstream.isPaired(); }
const miniDevtools = MODE === 'local' && HOST === '127.0.0.1' && process.env.WORDPAPER_MINI_DEVTOOLS === '1';
const miniLearning = require('./lib/mini-learning').createMiniLearning(storage);
const miniWechat = storage.createWechatMini({devtools:miniDevtools, getSchedules:id => miniLearning.schedules(id)});
// Desktop review changes can create the first future reservation while the
// phone is closed. Coalesce by account and finish the save response first.
const changedSchedules = new Set();
function onDesktopScheduleChanged(userId) {
  if (MODE !== 'public' || !miniWechat.config().templateId || changedSchedules.has(userId)) return;
  changedSchedules.add(userId);
  setImmediate(() => {
    changedSchedules.delete(userId);
    try { miniWechat.afterLearning(userId); }
    catch { console.error('[wechat-mini] 复习预约将在下一次调度时重新核对。'); }
  });
}
const miniVoice = require('./lib/mini-voice').createMiniVoice({storage,learning:miniLearning,dataDir:DATA_DIR,allowPrivate:miniDevtools});
const miniSentence = require('./lib/mini-sentence').createMiniSentence({storage,learning:miniLearning,allowPrivate:miniDevtools});
const handleMini = require('./lib/mini-routes').createMiniRoutes({
  storage, learning:miniLearning, voices:miniVoice, sentence:miniSentence, mini:miniWechat, devtools:miniDevtools, mirroring, upstream,
  allowDevRequest:req => isLoopbackRequest(req) && req.headers.host === '127.0.0.1:' + PORT,
  desktopSession:requireSession, requireCsrf, readJson, json, clientIp,
});
const handleModel = require('./lib/model-routes').createModelRoutes({
  storage, upstream, mirroring, mode: MODE, requireSession, requireCsrf, readJson, json,
});
const handleMedia = require('./lib/media/media-routes').createMediaRoutes({
  dataDir: DATA_DIR, storage, upstream, mirroring, mode: MODE, isSameMachineRequest, requestSession, requireCsrf, readBody, json,
});
const handleDeviceAuth = require('./lib/device-auth').createDeviceAuth({
  storage, upstream, desktopCloud, json, readJson, requireOrigin, requireCsrf, requireSession,
  requestSession, authRateAllowed, expectedOrigin, oauthProviderConfigured, newSession,
  // Keep already-issued primary codes valid when enabling a second public origin.
  deviceScope: origin => PUBLIC_ORIGINS && origin !== PUBLIC_ORIGIN ? origin : '',
  isLoopbackRequest, mode: MODE, sessionDays: SESSION_DAYS, parseCookies, openSystemBrowser,
  pairedHostEnabled: req => !mirroring() && syncServer?.listening &&
    (isLoopbackRequest(req) || req.socket.localAddress === syncServer.address().address),
});
const localGoogleAuth = createLocalGoogleAuth({
  dataDir: DATA_DIR, storage, localOrigin: localGoogleOrigin, requestSession, requireCsrf, readJson, json, parseCookies,
  appendSetCookies, authRateAllowed, authorizationUrl: googleAuthorizationUrl, openSystemBrowser: openLocalGoogleBrowser,
  googleIdentity: (code, flow, client) => googleIdentity(code, flow, client, process.platform === 'darwin' && process.env.NODE_ENV !== 'test'
    ? require('./lib/local-google-network').localGoogleProviderJson : providerJson),
  newLocalSession: (req, res, user) => newSession(req, res, user, false, 'Strict', true),
  accountErrors: ACCOUNT_ERRORS, accountAuthMs: ACCOUNT_AUTH_MS,
});

// Only advertise published releases with an uploaded installer. main/VERSION
// may move ahead while packages are still being built or uploaded.
const BUNDLED_VERSION = (() => { try { return fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim(); } catch { return ''; } })();
let latestVersion = '';
let updateApplying = false;   // 应用内更新进行中(CSRF 保护后的互斥)
let lastRefreshProbe = 0;     // 上次手动 refresh 的时间戳(30s 限速)
let updateProgress = null;   // {fraction, stage} — 前端经 /api/update/status 轮询
let updateError = '';
function versionNewer(candidate, current) {
  const a = String(candidate).split('.').map(n => parseInt(n, 10) || 0);
  const b = String(current).split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; }
  return false;
}
// 并发竞态保护:一次只有一个探索在跑
let updateChecking = false;
let updateCheckPromise = null;
async function checkForUpdate() {
  if (!BUNDLED_VERSION || MODE !== 'local') return false;
  if (updateChecking) return updateCheckPromise;
  updateChecking = true;
  updateCheckPromise = (async () => {
    try {
      const release = await updater.latestRelease();
      latestVersion = release.version;
      return true;
    } catch {
      return false;
    } finally {
      updateChecking = false;
    }
  })();
  return updateCheckPromise;
}
checkForUpdate();
setInterval(checkForUpdate, 24 * 60 * 60 * 1000).unref();
function updateNotice() {
  return latestVersion && BUNDLED_VERSION && versionNewer(latestVersion, BUNDLED_VERSION) ? { latest: latestVersion } : null;
}
function updateStatus() {
  return { applying: updateApplying, progress: updateProgress, error: updateError,
    current: BUNDLED_VERSION || '', target: latestVersion || '', latest: latestVersion || '',
    available: Boolean(updateNotice()), checked: Boolean(latestVersion) };
}
function beginUpdate(target) {
  updateApplying = true;
  updateError = '';
  updateProgress = { fraction: 0, stage: 'download' };
  updater.applyUpdate(BUNDLED_VERSION, target, (fraction, stage) => {
    updateProgress = { fraction, stage };
  }).then(() => {
    updateProgress = { fraction: 1, stage: 'restart' };
    // Only a successful install has a restart flag. Keep failed installs online.
    setTimeout(shutdown, 1200);
  }).catch(error => {
    updateApplying = false;
    updateProgress = null;
    updateError = String(error.message || error);
    if (error.code === 'RELEASE_CHANGED') latestVersion = '';
    lastRefreshProbe = 0; // An explicit retry must be able to refresh stale metadata.
    console.error('[update] apply failed:', updateError);
  });
}
storage.deleteExpiredEmailVerifications();
setInterval(() => {
  try {
    storage.deleteExpiredSessions();
    storage.deleteExpiredOAuthFlows();
    storage.deleteExpiredEmailVerifications();
  } catch (error) { console.error('[auth] expired record cleanup:', error.message); }
}, 60 * 60 * 1000).unref();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const FALLBACK_ROOT_HTML_PAGES = ['index.html', 'login.html', 'connect.html', 'pet-chat.html', 'pet-sentence.html', 'desktop-live-wallpaper.html'];
const ROOT_HTML_PAGES = (() => {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'lib', 'payload-manifest.json'), 'utf8'));
    if (Array.isArray(raw.rootHtmlPages) && raw.rootHtmlPages.length) return new Set(raw.rootHtmlPages);
  } catch {}
  return new Set(FALLBACK_ROOT_HTML_PAGES);
})();

const STATIC_RULES = {
  css: new Set(['.css', '.woff', '.woff2', '.png', '.svg']),
  js: new Set(['.js']),
  data: new Set(['.json']),
  // assets/ 只放图标等同资源(favicon/app 图标/DMG 背景);类型白名单拦 .icns/.json 等,
  // 且入口判定已在 safeStaticPath 里挡 ".."/隐藏文件,无目录穿越风险。
  assets: new Set(['.png', '.svg', '.ico']),
};

const COMPANION_METHODS = new Map([
  ['/ocr.php', new Set(['HEAD', 'POST'])],
  ['/set-wallpaper.php', new Set(['HEAD', 'POST'])],
  ['/pet.php', new Set(['POST'])],
  ['/pet-mode.php', new Set(['POST'])],
  ['/pet-speak.php', new Set(['POST'])],
  ['/pet-shortcuts.php', new Set(['GET', 'POST'])],
  ['/pet-voices.json', new Set(['GET'])],
  ['/pet-voice.php', new Set(['POST'])],
  ['/pet-voice-preview.php', new Set(['POST'])],
  ['/pet-voice-audio.php', new Set(['GET', 'HEAD'])],
  ['/pet-quiz.php', new Set(['POST'])],
  ['/pet-quiz-shown.php', new Set(['POST'])],
  ['/pet-sentence-window.php', new Set(['POST'])],
  ['/pet-sentence.php', new Set(['POST'])],
  ['/pet-sentence.json', new Set(['GET'])],
  ['/pet-model-settings.php', new Set(['POST'])],
  ['/pet-ime.php', new Set(['POST'])],
  ['/pet-celebrate.php', new Set(['POST'])],
  ['/pet-patrick.json', new Set(['GET'])],
  ['/pet-size.php', new Set(['HEAD', 'POST'])],
  ['/pet-page.php', new Set(['POST'])],
  ['/pet-sync.php', new Set(['POST'])],
  ['/pet-subtitle.php', new Set(['POST'])],
  ['/desktop-live-podcast.php', new Set(['POST'])],
  ['/desktop-live-podcast.json', new Set(['GET'])],
  ['/desktop-live-podcast-action.php', new Set(['POST'])],
  ['/desktop-live-podcast-action.json', new Set(['GET'])],
  ['/desktop-live-canvas.php', new Set(['POST'])],
  ['/desktop-live-canvas.png', new Set(['GET', 'HEAD'])],
  ['/desktop-live-events', new Set(['GET'])],
  ['/pet-novel-page.php', new Set(['POST'])],
  ['/pet-novel-page.json', new Set(['GET'])],
  ['/pet-studio.json', new Set(['GET'])],
  ['/pet-pack-asset.php', new Set(['GET', 'HEAD'])],
  ['/pet-pack-export.json', new Set(['GET'])],
  ['/pet-studio-settings.php', new Set(['POST'])],
  ['/pet-studio-pack.php', new Set(['POST'])],
  ['/pet-studio-test.php', new Set(['POST'])],
  ['/pet-memory-events.json', new Set(['GET'])],
  ['/pet-current.json', new Set(['GET'])],
  ['/next.php', new Set(['POST'])],
  ['/prev.php', new Set(['POST'])],
]);

function isLoopbackHost(host) {
  return ['127.0.0.1', 'localhost', '::1'].includes(String(host).replace(/^\[|\]$/g, ''));
}

function isLoopbackRequest(req) {
  const address = req.socket && req.socket.remoteAddress;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

/* 本机网卡地址集合(每次现算,网卡/DHCP 变化也能跟上;只用于伴侣这种低频判断)。 */
function ownInterfaceAddresses() {
  const set = new Set();
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const ni of list || []) if (ni && ni.address) set.add(ni.address);
    }
  } catch {}
  return set;
}

/* 「这台机器自己」的请求:回环,或源地址是本机任意网卡 IP(同一台 Mac 用自己的
   局域网 IP / mDNS 主机名访问时,源地址就是本机网卡地址)。真正的远端机器(卫星机)
   源地址不在本机网卡列表里,仍被挡在门外——伴侣驱动的是这台机器的桌面,不该被远程控制。
   TCP 三次握手决定了远端无法伪造本机源地址完成连接,所以这个判断是安全的。 */
function isSameMachineRequest(req) {
  const raw = req.socket && req.socket.remoteAddress;
  if (!raw) return false;
  if (raw === '127.0.0.1' || raw === '::1' || raw === '::ffff:127.0.0.1') return true;
  const addr = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  return ownInterfaceAddresses().has(addr);
}

function securityHeaders(res, connectSource = "'self'") {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src ${connectSource}; media-src 'self' blob:; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`);
}

const GZIP_MIN_BYTES = 1024;
const STATIC_GZIP_CACHE_MAX = 64;
const STATIC_GZIP_MAX_RAW_BYTES = 2 * 1024 * 1024;
const DATA_STATIC_ROOT = path.resolve(ROOT, 'data') + path.sep;
const staticGzipCache = new Map();

function acceptsGzip(req) {
  const header = String(req?.headers?.['accept-encoding'] || '');
  if (!header) return false;
  for (const part of header.split(',')) {
    const [rawEnc, ...params] = part.split(';');
    if (rawEnc.trim().toLowerCase() !== 'gzip') continue;
    const qParam = params.map(s => s.trim().toLowerCase()).find(s => s.startsWith('q='));
    if (!qParam) return true;
    const q = Number(qParam.slice(2));
    return Number.isFinite(q) && q > 0;
  }
  return false;
}

function isCompressibleContentType(contentType) {
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  return mime === 'application/json' ||
    mime === 'application/javascript' ||
    mime === 'image/svg+xml' ||
    mime.startsWith('text/');
}

function appendVary(headers, token) {
  const existingKey = Object.keys(headers).find(k => k.toLowerCase() === 'vary');
  if (!existingKey) { headers.Vary = token; return; }
  const parts = String(headers[existingKey] || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!parts.some(item => item.toLowerCase() === token.toLowerCase())) {
    headers[existingKey] = parts.concat(token).join(', ');
  }
}

function etagMatches(ifNoneMatch, etag) {
  if (!ifNoneMatch || !etag) return false;
  const raw = String(ifNoneMatch).trim();
  if (raw === '*') return true;
  const normalize = tag => tag.trim().replace(/^W\//i, '');
  const target = normalize(etag);
  return raw.split(',').some(part => normalize(part) === target);
}

function putStaticGzipCache(filePath, entry) {
  if (staticGzipCache.size >= STATIC_GZIP_CACHE_MAX && !staticGzipCache.has(filePath)) {
    const oldest = staticGzipCache.keys().next().value;
    if (oldest !== undefined) staticGzipCache.delete(oldest);
  }
  staticGzipCache.set(filePath, entry);
}

function sendBody(res, status, headers, body) {
  const req = res.req;
  const outHeaders = Object.assign({}, headers || {});
  const contentType = Object.entries(outHeaders).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '';
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8');
  const compressible = isCompressibleContentType(contentType);
  if (compressible) appendVary(outHeaders, 'Accept-Encoding');

  const hasEncoding = Object.keys(outHeaders).some(k => k.toLowerCase() === 'content-encoding');
  const canGzip = status !== 204 && status !== 304 && compressible && !hasEncoding &&
    buf.length >= GZIP_MIN_BYTES && req && req.method !== 'HEAD' && acceptsGzip(req);

  if (!canGzip) {
    outHeaders['Content-Length'] = buf.length;
    res.writeHead(status, outHeaders);
    res.end(buf);
    return;
  }

  zlib.gzip(buf, { level: 6 }, (error, compressed) => {
    if (res.writableEnded || res.destroyed) return;
    if (error || !compressed || compressed.length >= buf.length) {
      outHeaders['Content-Length'] = buf.length;
      res.writeHead(status, outHeaders);
      res.end(buf);
      return;
    }
    outHeaders['Content-Encoding'] = 'gzip';
    outHeaders['Content-Length'] = compressed.length;
    res.writeHead(status, outHeaders);
    res.end(compressed);
  });
}

function json(res, status, value, headers) {
  sendBody(res, status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  }, headers || {}), JSON.stringify(value));
}

function text(res, status, value) {
  sendBody(res, status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  }, String(value ?? ''));
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function isSafeObjectKey(key) {
  return typeof key === 'string' && key.length > 0 && !FORBIDDEN_OBJECT_KEYS.has(key);
}

function parseCookies(req) {
  const cookies = Object.create(null);
  String(req.headers.cookie || '').split(';').forEach(part => {
    const index = part.indexOf('=');
    if (index < 0) return;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (isSafeObjectKey(key)) cookies[key] = value;
  });
  return cookies;
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function localGoogleSessionHash(token) {
  // Another WordPaper process may share this database. HTTP rejects NUL in
  // cookie headers, so its normal token hash cannot address the local scope.
  return tokenHash('\0wordpaper-local-google:' + token);
}

function requestSession(req) {
  const cookies = parseCookies(req);
  const token = cookies['__Host-wp_session'] || cookies.wp_session;
  let session = token ? storage.findSession(tokenHash(token)) : null;
  if (!session && /^[A-Za-z0-9_-]{43}$/.test(token || '') && localGoogleOrigin(req)) {
    session = storage.findSession(localGoogleSessionHash(token));
  }
  if (session && mirroring() && session.user.id !== upstream.localUserId()) return null;
  if (session && desktopCloud && !mirroring() &&
      (desktopCloud.pausedSession(session.tokenHash) || desktopCloud.inactiveAccount(session.user.id))) return null;
  return session;
}

function lastForwardedValue(req, headerName) {
  if (!TRUST_PROXY) return '';
  const values = String(req.headers[headerName] || '').split(',').map(value => value.trim()).filter(Boolean);
  return values.length ? values[values.length - 1] : '';
}

function isSecureRequest(req) {
  if (req.socket && req.socket.encrypted) return true;
  if (!TRUST_PROXY) return false;
  return lastForwardedValue(req, 'x-forwarded-proto') === 'https';
}

function sessionCookie(req, token, maxAge, sameSite) {
  const secure = isSecureRequest(req);
  const name = secure ? '__Host-wp_session' : 'wp_session';
  return `${name}=${token}; Path=/; HttpOnly; SameSite=${sameSite || 'Strict'}; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

function clearSessionCookies() {
  return [
    'wp_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0',
    '__Host-wp_session=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0',
  ];
}

function oauthFlowCookie(req, binding, maxAge) {
  const secure = isSecureRequest(req);
  const name = secure ? '__Host-wp_oauth_flow' : 'wp_oauth_flow';
  return `${name}=${binding}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

function clearOAuthFlowCookies() {
  return [
    'wp_oauth_flow=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
    '__Host-wp_oauth_flow=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0',
  ];
}

function appendSetCookies(res, cookies) {
  const current = res.getHeader('Set-Cookie');
  const values = current == null ? [] : Array.isArray(current) ? current : [current];
  res.setHeader('Set-Cookie', values.concat(cookies));
}

function parseHostHeader(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\s/@\\?#]/.test(trimmed)) return null;
  let bare, hostname, portStr;
  if (trimmed.startsWith('[')) {
    const m = /^\[([0-9a-fA-F:]+)\](?::(\d+))?$/.exec(trimmed);
    if (!m || !net.isIPv6(m[1])) return null;
    bare = m[1].toLowerCase();
    hostname = `[${bare}]`;
    portStr = m[2] || '';
  } else {
    const m = /^([a-zA-Z0-9.-]+)(?::(\d+))?$/.exec(trimmed);
    if (!m) return null;
    bare = m[1].toLowerCase();
    if (!bare || bare.startsWith('.') || bare.endsWith('.') || bare.startsWith('-') || bare.endsWith('-') || bare.includes('..')) return null;
    hostname = bare;
    portStr = m[2] || '';
  }
  let port = null;
  if (portStr) {
    if (!/^[1-9]\d{0,4}$/.test(portStr)) return null;
    port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  }
  return { raw: port != null ? `${hostname}:${port}` : hostname, hostname, bare, port };
}

function requestLocalPort(req) {
  return Number(req.socket && req.socket.localPort) || PORT;
}

function effectiveHostPort(parsed, req) {
  return parsed.port != null ? parsed.port : (isSecureRequest(req) ? 443 : 80);
}

function isAllowedLocalHostname(bare) {
  if (isLoopbackHost(bare)) return true;
  if (net.isIP(bare) !== 0) return true;
  if (bare.endsWith('.ts.net') && bare.length > '.ts.net'.length) return true;
  if (bare.endsWith('.local') && bare.length > '.local'.length) return true;
  return false;
}

function isConfiguredPublicHost(req, parsed) {
  if (!parsed) return false;
  if (PUBLIC_ORIGINS) {
    // The TLS terminator must preserve Host. Forwarded-Host cannot select a site.
    return Boolean(isSecureRequest(req) && PUBLIC_ORIGINS.has(parsed.raw));
  }
  if (!PUBLIC_ORIGIN) return false;
  const pub = URL.parse(PUBLIC_ORIGIN);
  if (!pub) return false;
  const pubHost = pub.host.toLowerCase();
  const pubPort = Number(pub.port || (pub.protocol === 'https:' ? 443 : 80));
  if (parsed.raw === pubHost || (parsed.hostname === pub.hostname.toLowerCase() && effectiveHostPort(parsed, req) === pubPort)) {
    return true;
  }
  if (TRUST_PROXY) {
    const fwd = parseHostHeader(lastForwardedValue(req, 'x-forwarded-host'));
    if (fwd && (fwd.raw === pubHost || (fwd.hostname === pub.hostname.toLowerCase() && effectiveHostPort(fwd, req) === pubPort))
        && (isLoopbackHost(parsed.bare) || net.isIP(parsed.bare) !== 0)
        && effectiveHostPort(parsed, req) === requestLocalPort(req)) {
      return true;
    }
  }
  return false;
}

function isAllowedHost(req) {
  const parsed = parseHostHeader(req.headers.host);
  if (!parsed) return false;
  if (MODE === 'public') {
    if (PUBLIC_ORIGINS || PUBLIC_ORIGIN) return isConfiguredPublicHost(req, parsed);
    return effectiveHostPort(parsed, req) === requestLocalPort(req)
      && (isLoopbackHost(parsed.bare) || net.isIP(parsed.bare) !== 0);
  }
  if (PUBLIC_ORIGIN && isConfiguredPublicHost(req, parsed)) return true;
  return effectiveHostPort(parsed, req) === requestLocalPort(req) && isAllowedLocalHostname(parsed.bare);
}

function isLoopbackHostHeader(req) {
  const parsed = parseHostHeader(req.headers.host);
  return Boolean(parsed && isLoopbackHost(parsed.bare) && effectiveHostPort(parsed, req) === requestLocalPort(req));
}

function requireLoopbackHost(req, res) {
  if (isLoopbackHostHeader(req)) return true;
  json(res, 421, { error: '该接口仅允许本机回环主机访问' });
  return false;
}

function requestOrigin(req) {
  if (!isAllowedHost(req)) return '';
  const protocol = isSecureRequest(req) ? 'https' : 'http';
  const rawFwd = lastForwardedValue(req, 'x-forwarded-host');
  if (rawFwd) {
    const fwd = parseHostHeader(rawFwd);
    if (!fwd) return '';
    const fwdAllowed = MODE === 'public'
      ? (PUBLIC_ORIGINS || PUBLIC_ORIGIN
          ? isConfiguredPublicHost(req, fwd)
          : effectiveHostPort(fwd, req) === requestLocalPort(req) && (isLoopbackHost(fwd.bare) || net.isIP(fwd.bare) !== 0))
      : effectiveHostPort(fwd, req) === requestLocalPort(req) && isAllowedLocalHostname(fwd.bare);
    return fwdAllowed ? `${protocol}://${fwd.raw}` : '';
  }
  const parsed = parseHostHeader(req.headers.host);
  return parsed ? `${protocol}://${parsed.raw}` : '';
}

function additionalPublicOrigins() {
  const aliases = String(process.env.WORDPAPER_ADDITIONAL_PUBLIC_ORIGINS || '').trim();
  if (MODE !== 'public' || !aliases) return null;
  const origins = new Map();
  for (const entry of [PUBLIC_ORIGIN, ...aliases.split(',')]) {
    const value = entry.trim().replace(/\/$/, '');
    const url = URL.parse(value);
    if (!url || url.protocol !== 'https:' || url.origin !== value || url.hostname.includes('*')) {
      throw new Error('配置多个公开入口时，主入口和每个附加入口都必须是完整的 HTTPS origin');
    }
    origins.set(url.host, url.origin);
  }
  return origins;
}

function expectedOrigin(req) {
  if (PUBLIC_ORIGINS) {
    // The TLS terminator must preserve Host. Forwarded-Host cannot select a site.
    if (!isSecureRequest(req)) return '';
    return PUBLIC_ORIGINS.get(String(req.headers.host || '').trim().toLowerCase()) || '';
  }
  if (PUBLIC_ORIGIN) return isAllowedHost(req) ? PUBLIC_ORIGIN : '';
  return requestOrigin(req);
}

function localGoogleOrigin(req) {
  if (MODE !== 'local' || mirroring() || !isLoopbackRequest(req) || !isLoopbackHost(req.socket.localAddress)) return '';
  if (req.headers.forwarded || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'] || req.headers['x-forwarded-proto']) return '';
  const request = URL.parse(requestOrigin(req));
  if (!request || !isLoopbackHost(request.hostname) || request.href !== request.origin + '/') return '';
  return request.origin;
}

function validMutationOrigin(req) {
  const origin = String(req.headers.origin || '');
  if (!origin) return !PUBLIC_ORIGINS && process.env.NODE_ENV !== 'production';
  return origin === expectedOrigin(req);
}

function requireOrigin(req, res) {
  if (validMutationOrigin(req)) return true;
  json(res, 403, { error: '请求来源校验失败' });
  return false;
}

function requireSession(req, res) {
  const session = requestSession(req);

  if (session) return session;
  json(res, 401, { error: '请先登录' });
  return null;
}

function requireCsrf(req, res, session) {
  if (!requireOrigin(req, res)) return false;
  const supplied = String(req.headers['x-csrf-token'] || '');
  const actual = Buffer.from(supplied);
  const expected = Buffer.from(session.csrfToken);
  if (actual.length === expected.length && crypto.timingSafeEqual(actual, expected)) return true;
  json(res, 403, { error: 'CSRF 校验失败' });
  return false;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const length = Number(req.headers['content-length'] || 0);
    if (length > limit) {
      const error = new Error('payload too large'); error.status = 413; reject(error); req.resume(); return;
    }
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) { const error = new Error('payload too large'); error.status = 413; reject(error); return; }
      resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

async function readJson(req) {
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    const error = new Error('Content-Type 必须是 application/json'); error.status = 415; throw error;
  }
  const body = await readBody(req, MAX_JSON_BYTES);
  try { return JSON.parse(body.toString('utf8') || '{}'); }
  catch { const error = new Error('JSON 格式无效'); error.status = 400; throw error; }
}

function normalizeUsername(value) {
  return String(value || '').trim().normalize('NFKC');
}

function usernameKey(value) {
  return normalizeUsername(value).toLowerCase();
}

function normalizeEmail(value) {
  return String(value || '').trim().normalize('NFKC').toLowerCase();
}

function validEmail(value) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value);
}

function emailDeliveryConfigured() {
  return Boolean(RESEND_API_KEY && EMAIL_FROM && EMAIL_FROM.length <= 320 && !/[\r\n]/.test(EMAIL_FROM));
}

function emailDebugAllowed(req) {
  return process.env.NODE_ENV === 'test'
    || (process.env.NODE_ENV !== 'production' && MODE === 'local' && isLoopbackRequest(req));
}

function emailRegistrationEnabled(req) {
  return !desktopCloud && (emailDeliveryConfigured() || emailDebugAllowed(req));
}

function emailCodeHash(email, code) {
  return tokenHash(`${email}\0${code}`);
}

function validateCredentials(body) {
  const rawIdentifier = body && (body.email != null ? body.email : body.identifier != null ? body.identifier : body.username);
  const normalized = normalizeUsername(rawIdentifier);
  const explicitEmail = Boolean(body && body.email != null);
  const email = explicitEmail || normalized.includes('@') ? normalizeEmail(normalized) : '';
  const username = email || normalized;
  const password = String(body && body.password || '');
  if ((explicitEmail || email) && !validEmail(email)) {
    const error = new Error('请输入有效的邮箱地址'); error.status = 400; throw error;
  }
  if (!email && !/^[\p{L}\p{N}_.-]{3,32}$/u.test(username)) {
    const error = new Error('用户名需为 3-32 位文字、数字、点、横线或下划线'); error.status = 400; throw error;
  }
  if (Buffer.byteLength(password, 'utf8') < 8 || Buffer.byteLength(password, 'utf8') > 256) {
    const error = new Error('密码长度需为 8-128 个字符'); error.status = 400; throw error;
  }
  return { username, usernameKey: email || usernameKey(username), email, password };
}

async function passwordHash(password) {
  const salt = crypto.randomBytes(16);
  const N = 32768, r = 8, p = 1;
  const derived = await scryptAsync(password, salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

async function passwordMatches(password, encoded) {
  const parts = String(encoded || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');
  if (!N || !r || !p || salt.length < 16 || expected.length !== 64) return false;
  const actual = await scryptAsync(password, salt, expected.length, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(expected, actual);
}

function newSession(req, res, user, allowLegacyImport, sameSite, localGoogle = false) {
  const previous = requestSession(req);
  if (previous) storage.deleteSession(previous.tokenHash);
  const token = crypto.randomBytes(32).toString('base64url');
  const csrfToken = crypto.randomBytes(24).toString('base64url');
  const maxAge = SESSION_DAYS * 24 * 60 * 60;
  const hash = localGoogle ? localGoogleSessionHash(token) : tokenHash(token);
  storage.createSession(hash, user.id, csrfToken, Date.now() + maxAge * 1000, allowLegacyImport);
  const obsolete = isSecureRequest(req)
    ? 'wp_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'
    : '__Host-wp_session=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0';
  res.setHeader('Set-Cookie', [sessionCookie(req, token, maxAge, sameSite), obsolete]);
  return { user: { id: user.id, username: user.username }, csrfToken };
}

const authAttempts = new Map();
const AUTH_WINDOW_MS = 10 * 60 * 1000;
const AUTH_ATTEMPT_LIMIT = 30;
function clientIp(req) {
  // With one trusted reverse-proxy hop, the proxy-appended rightmost address is
  // authoritative; client-supplied values can only appear to its left.
  const forwardedCandidate = lastForwardedValue(req, 'x-forwarded-for');
  const forwarded = net.isIP(forwardedCandidate) ? forwardedCandidate : '';
  return forwarded || String(req.socket.remoteAddress || 'unknown');
}
function authRateAllowed(req) {
  const key = clientIp(req);
  if (storage.claimAuthAttempt) return storage.claimAuthAttempt(tokenHash(key), AUTH_WINDOW_MS, AUTH_ATTEMPT_LIMIT);
  const now = Date.now();
  let entry = authAttempts.get(key);
  if (!entry || entry.resetAt <= now) entry = { count: 0, resetAt: now + AUTH_WINDOW_MS };
  entry.count += 1;
  authAttempts.set(key, entry);
  return entry.count <= AUTH_ATTEMPT_LIMIT;
}

function safeNextPath(value) {
  const candidate = String(value || '/');
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.includes('\\')) return '/';
  try {
    const parsed = new URL(candidate, 'http://wordpaper.invalid');
    if (parsed.origin !== 'http://wordpaper.invalid' || parsed.pathname.startsWith('//')) return '/';
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return '/';
  }
}

function oauthProviderConfigured(req, provider) {
  return Boolean(oauthRedirectUri(req, provider));
}

function oauthRedirectUri(req, provider) {
  if (mirroring()) return '';
  let configured;
  if (provider === 'google' && GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET) configured = GOOGLE_REDIRECT_URI;
  else if (provider === 'github' && MODE === 'public' && GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET) configured = GITHUB_REDIRECT_URI;
  else if (provider === 'wechat' && WECHAT_APP_ID && WECHAT_APP_SECRET) configured = WECHAT_REDIRECT_URI;
  else return '';
  const production = process.env.NODE_ENV === 'production';
  if (production && !configured && !PUBLIC_ORIGIN) return '';
  const pathname = `/api/auth/${provider}/callback`;
  if (PUBLIC_ORIGINS) {
    const origin = expectedOrigin(req);
    if (!origin || (configured && configured !== PUBLIC_ORIGIN + pathname)) return '';
    return origin + pathname;
  }
  const value = configured || expectedOrigin(req) + pathname;
  try {
    const parsed = new URL(value);
    const allowLoopbackHttp = !production && parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname);
    if (parsed.protocol !== 'https:' && !allowLoopbackHttp) return '';
    if (parsed.href !== parsed.origin + pathname) return '';
    // The flow cookie belongs to the browser origin that starts authorization.
    if (parsed.origin !== new URL(requestOrigin(req)).origin) return '';
    if (PUBLIC_ORIGIN && parsed.origin !== new URL(PUBLIC_ORIGIN).origin) return '';
    return value;
  } catch {
    return '';
  }
}

function oauthBinding(req) {
  const cookies = parseCookies(req);
  return String(cookies['__Host-wp_oauth_flow'] || cookies.wp_oauth_flow || '');
}

function oauthFailure(res, code, flow) {
  appendSetCookies(res, clearOAuthFlowCookies());
  if (flow && flow.purpose !== 'login') {
    redirect(res, `/?accountError=${encodeURIComponent(code)}#account`);
    return;
  }
  const query = new URLSearchParams({ authError: code });
  const nextPath = safeNextPath(flow?.nextPath);
  if (nextPath !== '/') query.set('next', nextPath);
  redirect(res, `/login.html?${query}`);
}

function pkceAuthorizationUrl(endpoint, clientId, redirectUri, state, codeVerifier) {
  const authorization = new URL(endpoint);
  authorization.searchParams.set('client_id', clientId);
  authorization.searchParams.set('redirect_uri', redirectUri);
  authorization.searchParams.set('state', state);
  authorization.searchParams.set('code_challenge', crypto.createHash('sha256').update(codeVerifier).digest('base64url'));
  authorization.searchParams.set('code_challenge_method', 'S256');
  authorization.searchParams.set('prompt', 'select_account');
  return authorization;
}

function googleAuthorizationUrl(clientId, redirectUri, state, codeVerifier) {
  const authorization = pkceAuthorizationUrl(GOOGLE_AUTHORIZATION_ENDPOINT, clientId, redirectUri, state, codeVerifier);
  authorization.searchParams.set('response_type', 'code');
  authorization.searchParams.set('scope', 'openid email profile');
  return authorization.toString();
}

function oauthStart(req, res, parsed, provider, accountFlow) {
  const nextPath = accountFlow ? '/#account' : safeNextPath(parsed.searchParams.get('next'));
  const redirectUri = oauthRedirectUri(req, provider);
  if (!redirectUri) {
    if (accountFlow) json(res, 503, { error: `${OAUTH_NAMES[provider]}登录尚未配置完成` });
    else oauthFailure(res, `${provider}_not_configured`, { purpose: 'login', nextPath });
    return;
  }
  if (!accountFlow && !authRateAllowed(req)) {
    oauthFailure(res, 'rate_limited', { purpose: 'login', nextPath });
    return;
  }

  const state = crypto.randomBytes(32).toString('base64url');
  const binding = crypto.randomBytes(32).toString('base64url');
  const codeVerifier = provider === 'wechat' ? '' : crypto.randomBytes(48).toString('base64url');
  const initiatingSession = requestSession(req);
  storage.createOAuthFlow(
    tokenHash(state), tokenHash(binding), provider, codeVerifier,
    initiatingSession && initiatingSession.tokenHash,
    redirectUri, nextPath, Date.now() + OAUTH_FLOW_SECONDS * 1000,
    accountFlow?.purpose || 'login', accountFlow?.expectedSubject || '',
  );
  res.setHeader('Set-Cookie', oauthFlowCookie(req, binding, OAUTH_FLOW_SECONDS));
  if (accountFlow && initiatingSession) {
    // Keep the existing account available on the cross-site callback and its
    // redirect, including provider cancellation. Mutations still require CSRF.
    const cookies = parseCookies(req);
    const token = cookies['__Host-wp_session'] || cookies.wp_session;
    appendSetCookies(res, [sessionCookie(req, token, Math.max(1, Math.floor((initiatingSession.expiresAt - Date.now()) / 1000)), 'Lax')]);
  }

  let authorizationUrl;
  if (provider === 'google') {
    authorizationUrl = googleAuthorizationUrl(GOOGLE_CLIENT_ID, redirectUri, state, codeVerifier);
  } else if (provider === 'github') {
    // GET /user exposes the durable GitHub account ID without extra OAuth scopes.
    authorizationUrl = pkceAuthorizationUrl(GITHUB_AUTHORIZATION_ENDPOINT, GITHUB_CLIENT_ID, redirectUri, state, codeVerifier).href;
  } else {
    authorizationUrl = wechatAuthorizationUrl(redirectUri, state);
  }
  if (accountFlow) json(res, 200, { authorizationUrl });
  else redirect(res, authorizationUrl);
}

function wechatAuthorizationUrl(redirectUri, state) {
  const authorization = new URL(WECHAT_AUTHORIZATION_ENDPOINT);
  authorization.searchParams.set('appid', WECHAT_APP_ID);
  authorization.searchParams.set('redirect_uri', redirectUri);
  authorization.searchParams.set('response_type', 'code');
  authorization.searchParams.set('scope', 'snsapi_login');
  authorization.searchParams.set('state', state);
  authorization.hash = 'wechat_redirect';
  return authorization.toString();
}

async function providerJson(url, options) {
  const response = await fetch(url, Object.assign({}, options || {}, { signal: AbortSignal.timeout(10_000) }));
  const raw = await response.text();
  if (Buffer.byteLength(raw, 'utf8') > 128 * 1024) throw new Error('identity provider response too large');
  let body;
  try { body = JSON.parse(raw); }
  catch { throw new Error(`identity provider returned invalid JSON (${response.status})`); }
  if (!response.ok) throw new Error(`identity provider HTTP ${response.status}`);
  return body;
}

async function sendEmailVerification(email, code) {
  await providerJson(RESEND_EMAIL_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Idempotency-Key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      from: EMAIL_FROM,
      to: [email],
      subject: 'WordPaper 邮箱验证码',
      text: `你的 WordPaper 验证码是 ${code}。验证码 10 分钟内有效；如果不是你本人操作，请忽略此邮件。`,
      html: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1d1d1f;line-height:1.7"><p>你的 WordPaper 验证码是：</p><p style="font-size:30px;font-weight:700;letter-spacing:.18em">${code}</p><p style="color:#6e6e73">验证码 10 分钟内有效；如果不是你本人操作，请忽略此邮件。</p></div>`,
    }),
  });
}

function usableAccessToken(value) {
  const token = String(value || '');
  return token && token.length <= 4096 && !/[\r\n]/.test(token) ? token : '';
}

async function googleIdentity(code, flow, desktopClient, requestJson = providerJson) {
  const form = new URLSearchParams({
    code,
    client_id: desktopClient?.clientId || GOOGLE_CLIENT_ID,
    redirect_uri: flow.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: flow.codeVerifier,
  });
  const clientSecret = desktopClient ? desktopClient.clientSecret : GOOGLE_CLIENT_SECRET;
  if (clientSecret) form.set('client_secret', clientSecret);
  const tokenBody = await requestJson(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    ...(desktopClient ? { redirect: 'error' } : {}),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form.toString(),
  });
  const accessToken = usableAccessToken(tokenBody.access_token);
  if (!accessToken) throw new Error('Google did not return an access token');
  const profile = await requestJson(GOOGLE_USERINFO_ENDPOINT, {
    ...(desktopClient ? { redirect: 'error' } : {}),
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  const subject = String(profile.sub || '').trim();
  const email = normalizeEmail(profile.email);
  if (!subject || subject.length > 255 || !validEmail(email) || profile.email_verified !== true) {
    throw new Error('Google identity is missing a verified subject or email');
  }
  return {
    subject,
    profile: {
      email,
      emailVerified: true,
      displayName: String(profile.name || email.split('@')[0] || 'Google 用户'),
    },
  };
}

async function githubIdentity(code, flow) {
  const token = await providerJson(GITHUB_TOKEN_ENDPOINT, {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: GITHUB_CLIENT_ID, client_secret: GITHUB_CLIENT_SECRET,
      redirect_uri: flow.redirectUri, code, code_verifier: flow.codeVerifier,
    }).toString(),
  });
  const accessToken = usableAccessToken(token.access_token);
  if (!accessToken || String(token.token_type).toLowerCase() !== 'bearer') throw new Error('GitHub did not return a bearer token');
  const profile = await providerJson(GITHUB_USERINFO_ENDPOINT, {
    redirect: 'error',
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'WordPaper', 'X-GitHub-Api-Version': '2026-03-10' },
  });
  if (!Number.isSafeInteger(profile.id) || profile.id <= 0) throw new Error('GitHub identity is missing a valid account ID');
  return { subject: String(profile.id), profile: { displayName: profile.login || 'GitHub 用户' } };
}

async function wechatIdentity(code, flow) {
  const tokenUrl = new URL(WECHAT_TOKEN_ENDPOINT);
  tokenUrl.searchParams.set('appid', WECHAT_APP_ID);
  tokenUrl.searchParams.set('secret', WECHAT_APP_SECRET);
  tokenUrl.searchParams.set('code', code);
  tokenUrl.searchParams.set('grant_type', 'authorization_code');
  const tokenBody = await providerJson(tokenUrl, { headers: { Accept: 'application/json' } });
  if (tokenBody.errcode) throw new Error(`WeChat token error ${tokenBody.errcode}`);
  const accessToken = usableAccessToken(tokenBody.access_token);
  const openid = String(tokenBody.openid || '').trim();
  if (!accessToken || !openid || openid.length > 255) throw new Error('WeChat did not return a usable identity');

  const profileUrl = new URL(WECHAT_USERINFO_ENDPOINT);
  profileUrl.searchParams.set('access_token', accessToken);
  profileUrl.searchParams.set('openid', openid);
  profileUrl.searchParams.set('lang', 'zh_CN');
  const profile = await providerJson(profileUrl, { headers: { Accept: 'application/json' } });
  if (profile.errcode) throw new Error(`WeChat profile error ${profile.errcode}`);
  if (String(profile.openid || '') !== openid) throw new Error('WeChat identity mismatch');
  return {
    // openid is scoped to one website AppID, so include that namespace in the
    // durable subject. Nickname and unionid are never used as the login key.
    subject: `${WECHAT_APP_ID}:${openid}`,
    profile: { displayName: String(profile.nickname || '微信用户'), email: '', emailVerified: false },
  };
}

async function oauthCallback(req, res, parsed, provider) {
  const redirectUri = oauthRedirectUri(req, provider);
  if (!redirectUri) {
    oauthFailure(res, `${provider}_not_configured`);
    return;
  }
  const state = String(parsed.searchParams.get('state') || '');
  const code = String(parsed.searchParams.get('code') || '');
  const binding = oauthBinding(req);
  if (!state || state.length > 256 || !binding || binding.length > 256) {
    oauthFailure(res, 'oauth_expired');
    return;
  }
  const flow = storage.consumeOAuthFlow(tokenHash(state), tokenHash(binding), provider, redirectUri);
  if (!flow) {
    oauthFailure(res, 'oauth_expired');
    return;
  }
  const providerError = parsed.searchParams.get('error');
  if (providerError || !code) {
    const cancelled = providerError === 'access_denied' || (!providerError && provider === 'wechat');
    oauthFailure(res, cancelled ? 'oauth_cancelled' : 'oauth_failed', flow);
    return;
  }
  if (code.length > 4096) { oauthFailure(res, 'oauth_expired', flow); return; }

  try {
    // Password sessions are SameSite=Strict and may be absent on the cross-site
    // callback. The Lax flow cookie binds this browser to its initiating session;
    // that session must still exist, both before and after the provider request.
    const boundSession = () => {
      const session = storage.findSession(flow.initiatingSessionHash);
      const current = requestSession(req);
      if (!session || (current && current.tokenHash !== session.tokenHash)) {
        throw Object.assign(new Error('oauth_expired'), { code: 'oauth_expired' });
      }
      return session;
    };
    if (flow.purpose !== 'login') boundSession();
    const readIdentity = { google: googleIdentity, github: githubIdentity, wechat: wechatIdentity }[provider];
    const identity = await readIdentity(code, flow);
    if (flow.purpose !== 'login') {
      const session = boundSession();
      if (flow.purpose === 'reauth') {
        const linked = storage.accountCredentials(session.user.id).identities.find(row => row.provider === provider);
        if (!linked || linked.provider_subject !== identity.subject || identity.subject !== flow.expectedSubject) {
          throw Object.assign(new Error('binding_changed'), { code: 'binding_changed' });
        }
        storage.markSessionAuthenticated(session.tokenHash);
      } else {
        if (Date.now() - session.authenticatedAt > ACCOUNT_AUTH_MS) {
          throw Object.assign(new Error('reauth_required'), { code: 'reauth_required' });
        }
        storage.bindIdentity(session.user.id, provider, identity.subject, identity.profile, flow.expectedSubject, session.tokenHash);
      }
      appendSetCookies(res, clearOAuthFlowCookies());
      redirect(res, `/?accountSuccess=${flow.purpose === 'reauth' ? 'verified' : 'bound'}#account`);
      return;
    }
    const account = storage.findOrCreateFederatedUser(provider, identity.subject, identity.profile);
    newSession(req, res, account.user, account.created, 'Lax');
    if (flow.initiatingSessionHash) storage.deleteSession(flow.initiatingSessionHash);
    appendSetCookies(res, clearOAuthFlowCookies());
    redirect(res, safeNextPath(flow.nextPath));
  } catch (error) {
    if (!ACCOUNT_ERRORS[error.code]) console.error(`${provider} OAuth failed:`, error && error.message ? error.message : error);
    oauthFailure(res, ACCOUNT_ERRORS[error.code] ? error.code : 'oauth_failed', flow);
  }
}

async function handleAccount(req, res, parsed) {
  const session = requireSession(req, res);
  if (!session) return;
  if (mirroring()) {
    const origin = upstream.normalizeUrl(upstream.pairedInfo().url);
    const accountUrl = origin + '/login.html?next=' + encodeURIComponent('/#account');
    if (parsed.pathname === '/api/account' && req.method === 'GET') {
      json(res, 200, { managedExternally: true, accountUrl });
    } else if (parsed.pathname === '/api/account/open-center') {
      if (req.method !== 'POST') return json(res, 405, { error: 'Method Not Allowed' });
      if (!isLoopbackRequest(req) || !openSystemBrowser) return json(res, 403, { error: '请在这台 Mac 上打开账号中心。' });
      if (!requireCsrf(req, res, session)) return;
      // Older native bridges discard private HTTP origins. Dispatch only the
      // account page derived from this Mac's existing pairing.
      try {
        await openSystemBrowser(accountUrl);
        json(res, 200, { ok: true });
      } catch {
        json(res, 503, { error: '系统浏览器未能打开，请复制下方地址到浏览器。' });
      }
    } else json(res, 409, { error: '请在主账号所在的 WordPaper 网站管理登录绑定。' });
    return;
  }
  const credentials = storage.accountCredentials(session.user.id);
  const enabledProviders = Object.keys(OAUTH_NAMES).filter(provider => oauthProviderConfigured(req, provider));
  const localGoogle = localGoogleAuth.enabled(req);
  const accountGoogle = localGoogle || (localGoogleOrigin(req) && credentials.identities.some(row => row.provider === LOCAL_GOOGLE_PROVIDER))
    ? LOCAL_GOOGLE_PROVIDER : 'google';
  if (localGoogle) enabledProviders.push(LOCAL_GOOGLE_PROVIDER);
  const reauthRequired = () => Date.now() - session.authenticatedAt > ACCOUNT_AUTH_MS;
  if (parsed.pathname === '/api/account' && req.method === 'GET') {
    json(res, 200, {
      user: session.user, hasPassword: Boolean(credentials.passwordHash), reauthRequired: reauthRequired(),
      providers: Object.keys(OAUTH_NAMES).map(provider => {
        const accountProvider = provider === 'google' ? accountGoogle : provider;
        const identity = credentials.identities.find(row => row.provider === accountProvider);
        return {
          provider, enabled: enabledProviders.includes(accountProvider), bound: Boolean(identity),
          ...(accountProvider === LOCAL_GOOGLE_PROVIDER ? { localDesktop: true } : {}),
          label: identity ? identity.email || identity.display_name || OAUTH_NAMES[provider] + '账号' : '',
          canUnlink: Boolean(identity && (credentials.passwordHash || credentials.identities.some(row => row.provider !== accountProvider && enabledProviders.includes(row.provider)))),
        };
      }),
    });
    return;
  }
  if (req.method !== 'POST') { json(res, 405, { error: 'Method Not Allowed' }); return; }
  if (!requireCsrf(req, res, session)) return;
  if (!authRateAllowed(req)) { json(res, 429, { error: '操作过于频繁，请稍后再试' }); return; }
  if (parsed.pathname === '/api/account/reauth') {
    const body = await readJson(req);
    const password = String(body?.password || '');
    const valid = credentials.passwordHash && password.length <= 128 && await passwordMatches(password, credentials.passwordHash);
    if (!valid) { json(res, 403, { error: '当前账号密码不正确' }); return; }
    if (!storage.findSession(session.tokenHash)) { json(res, 401, { error: '请重新登录' }); return; }
    storage.markSessionAuthenticated(session.tokenHash);
    json(res, 200, { ok: true });
    return;
  }
  const match = /^\/api\/account\/(google|github|wechat)\/(link|replace|unlink|reauth)$/.exec(parsed.pathname);
  if (!match) { json(res, 404, { error: 'Not Found' }); return; }
  const [, provider, purpose] = match;
  const accountProvider = provider === 'google' ? accountGoogle : provider;
  const identity = credentials.identities.find(row => row.provider === accountProvider);
  if ((purpose === 'link' && identity) || (purpose !== 'link' && !identity)) {
    json(res, 409, { error: ACCOUNT_ERRORS.binding_changed }); return;
  }
  if (purpose !== 'reauth' && reauthRequired()) {
    json(res, 403, { error: ACCOUNT_ERRORS.reauth_required, code: 'reauth_required' }); return;
  }
  if (purpose === 'unlink') {
    try {
      storage.unlinkIdentity(session.user.id, accountProvider, session.tokenHash, enabledProviders);
      json(res, 200, { ok: true });
    } catch (error) {
      if (!ACCOUNT_ERRORS[error.code]) throw error;
      json(res, error.status || 409, { error: ACCOUNT_ERRORS[error.code], code: error.code });
    }
    return;
  }
  if (accountProvider === LOCAL_GOOGLE_PROVIDER) return json(res, 409, { error: '请在 WordPaper App 内使用 Google 桌面授权。' });
  oauthStart(req, res, parsed, provider, { purpose, expectedSubject: identity?.provider_subject || '' });
}

function safeStaticPath(pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  if (decoded === '/') return path.join(ROOT, 'index.html');
  if (decoded === '/login') return path.join(ROOT, 'login.html');
  if (decoded === '/pet-voices.html') return path.join(ROOT, 'assets', 'pet-voices.html');
  if (decoded === '/desktop-live-wallpaper.html') {
    const rootLive = path.join(ROOT, 'desktop-live-wallpaper.html');
    return fs.existsSync(rootLive) ? rootLive : path.join(ROOT, 'assets', 'desktop-live-wallpaper.html');
  }
  const rootName = decoded.startsWith('/') ? decoded.slice(1) : '';
  if (rootName && !rootName.includes('/') && ROOT_HTML_PAGES.has(rootName)) {
    return path.join(ROOT, rootName);
  }

  const segments = decoded.split('/').filter(Boolean);
  if (segments.length < 2 || segments.some(segment => segment === '.' || segment === '..' || segment.startsWith('.'))) return null;
  const rule = STATIC_RULES[segments[0]];
  const extension = path.extname(segments[segments.length - 1]).toLowerCase();
  if (!rule || !rule.has(extension)) return null;

  const allowedRoot = path.resolve(ROOT, segments[0]);
  const resolved = path.resolve(ROOT, '.' + decoded);
  if (resolved !== allowedRoot && !resolved.startsWith(allowedRoot + path.sep)) return null;
  return resolved;
}

function serveStatic(req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method)) { text(res, 405, 'Method Not Allowed'); return; }
  const filePath = safeStaticPath(pathname);
  if (!filePath) { text(res, 404, 'Not Found'); return; }
  fs.stat(filePath, { bigint: true }, (statError, stat) => {
    if (statError || !stat.isFile()) { text(res, 404, 'Not Found'); return; }
    const extension = path.extname(filePath).toLowerCase();
    const isDocument = extension === '.html';
    const contentType = MIME_TYPES[extension] || 'application/octet-stream';
    const compressible = isCompressibleContentType(contentType);
    // 文档与 js/css 都每次重验证(no-cache):配合全量弱 ETag 走 304 协商缓存，
    // 改动即换 ETag 与 ?v= 版本号，既避免重传又保证浏览器总能拿到最新。
    const cacheControl = (isDocument || extension === '.js' || extension === '.css') ? 'no-cache' : 'public, max-age=3600';
    const etag = `W/"${stat.size.toString(16)}-${stat.mtimeNs.toString(16)}"`;

    if (etagMatches(req.headers['if-none-match'], etag)) {
      const notModHeaders = {
        'Cache-Control': cacheControl,
        ETag: etag,
      };
      if (compressible) notModHeaders.Vary = 'Accept-Encoding';
      res.writeHead(304, notModHeaders);
      res.end();
      return;
    }

    const headers = {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      ...(etag ? { ETag: etag } : {}),
    };
    if (compressible) appendVary(headers, 'Accept-Encoding');

    if (req.method === 'HEAD') {
      res.writeHead(200, headers);
      res.end();
      return;
    }

    const wantGzip = compressible && stat.size >= BigInt(GZIP_MIN_BYTES) && acceptsGzip(req);
    const cached = wantGzip ? staticGzipCache.get(filePath) : null;
    if (cached && cached.size === stat.size && cached.mtimeNs === stat.mtimeNs) {
      headers['Content-Encoding'] = 'gzip';
      headers['Content-Length'] = cached.gzip.length;
      res.writeHead(200, headers);
      res.end(cached.gzip);
      return;
    }

    fs.readFile(filePath, (readError, data) => {
      if (readError) { text(res, 404, 'Not Found'); return; }
      if (!wantGzip) {
        headers['Content-Length'] = data.length;
        res.writeHead(200, headers);
        res.end(data);
        return;
      }
      zlib.gzip(data, { level: 6 }, (gzError, compressed) => {
        if (res.writableEnded || res.destroyed) return;
        if (gzError || !compressed || compressed.length >= data.length) {
          headers['Content-Length'] = data.length;
          res.writeHead(200, headers);
          res.end(data);
          return;
        }
        if (data.length <= STATIC_GZIP_MAX_RAW_BYTES) {
          putStaticGzipCache(filePath, { size: stat.size, mtimeNs: stat.mtimeNs, gzip: compressed });
        }
        headers['Content-Encoding'] = 'gzip';
        headers['Content-Length'] = compressed.length;
        res.writeHead(200, headers);
        res.end(compressed);
      });
    });
  });
}

function notifySpeechChange(userId) {
  const request = http.request({ host: '127.0.0.1', port: COMPANION_PORT, path: '/pet-speech-reset.php', method: 'POST',
    timeout: 1000, headers: { 'X-WordPaper-Local': '1', 'X-WordPaper-User-Id': String(userId) } }, response => response.resume());
  request.on('error', () => {});  // A stopped companion reads the saved selection on its next start.
  request.on('timeout', () => request.destroy());
  request.end();
}

function speechSettingsAvailable(req) {
  return (MODE === 'local' && isSameMachineRequest(req)) || (MODE === 'public' && miniWechat.config().loginAvailable);
}

async function handleSpeechSettings(req, res, preview) {
  if (!speechSettingsAvailable(req)) return json(res, 404, { error: '语音设置仅适用于本机桌面伴侣。' });
  const session = requireSession(req, res);
  if (!session) return;
  const id = session.user.id;
  if (!preview && req.method === 'GET') return json(res, 200, storage.speech.summary(id));
  if (!(preview ? req.method === 'POST' : ['PUT', 'DELETE'].includes(req.method))) return json(res, 405, { error: '不支持此操作。' });
  if (!requireCsrf(req, res, session)) return;
  try {
    let result;
    if (req.method === 'DELETE') result = storage.speech.remove(id);
    else {
      const fields = await readJson(req);
      const provider = require('./lib/speech-provider');
      const config = provider.normalizeSpeech(fields, fields?.apiKey ? null : storage.speech.get(id), MODE === 'local');
      if (preview) {
        const audio = await provider.generateSpeech(config, require('./lib/speech').SAMPLE, {allowPrivate: MODE === 'local'});
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': audio.length, 'Cache-Control': 'no-store' });
        return res.end(audio);
      }
      result = storage.speech.save(id, config);
    }
    if (MODE === 'local') notifySpeechChange(id);
    json(res, 200, result);
  } catch (error) {
    json(res, error.status || 500, { error: error.status ? error.message : '无法读取或保存语音设置。' });
  }
}

function probeCompanion() {
  return new Promise(resolve => {
    const request = http.get({ host: '127.0.0.1', port: COMPANION_PORT, path: '/status.json', timeout: 1200 }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => {
        try {
          const status = JSON.parse(body);
          resolve(status && status.config ? status : null);
        } catch { resolve(null); }
      });
    });
    request.on('error', () => resolve(null));
    request.on('timeout', () => { request.destroy(); resolve(null); });
  });
}

function companionAllowed(req, session, claimOwner) {
  /* 同机多账号共享:伴侣驱动的是这台 Mac 的桌面(壁纸/小窗是物理共享资源),
     所以本机请求 + 任意登录账号即可用——同一台机器上的几个账号往往就是同一个人。
     用户之间的数据隔离不受影响:settings/review 等状态在服务器上仍按账号分命名空间,
     共享的只是「桌面显示什么」。真正的远端机器仍被 isSameMachineRequest 挡在门外。 */
  if (!COMPANION_ENABLED || !isSameMachineRequest(req)) return false;
  if (claimOwner) storage.claimCompanionOwner(session.user.id); // 记录首个使用者(仅信息,不再做闸门)
  return true;
}

async function proxyToCompanion(req, res, session) {
  const body = ['GET', 'HEAD'].includes(req.method) ? Buffer.alloc(0) : await readBody(req, MAX_PROXY_BYTES);
  const endpoint = new URL(req.url, 'http://wordpaper.invalid').pathname;
  const audioRequest = endpoint === '/pet-voice-audio.php';
  const sseRequest = endpoint === '/desktop-live-events';
  const gracefulWhenStopped = !['/ocr.php', '/set-wallpaper.php', '/desktop-live-events'].includes(endpoint);
  if (sseRequest) {
    req.setTimeout(0);
    res.setTimeout(0);
    if (req.socket && req.socket.setNoDelay) req.socket.setNoDelay(true);
    if (res.socket && res.socket.setNoDelay) res.socket.setNoDelay(true);
  }
  await new Promise(resolve => {
    const headers = { 'X-WordPaper-User-Id': String(session.user.id) };
    if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
    if (req.headers['x-wordpaper-theme']) headers['X-WordPaper-Theme'] = String(req.headers['x-wordpaper-theme']).slice(0, 2048);
    if (audioRequest && req.headers.range) headers.Range = req.headers.range;
    if (body.length) headers['Content-Length'] = body.length;
    const reqOpts = {
      host: '127.0.0.1', port: COMPANION_PORT, path: req.url,
      method: req.method, headers,
    };
    if (!sseRequest) {
      reqOpts.timeout = ['/pet-voice-preview.php', '/pet-sentence.php', '/pet-chat.php', '/pet-ask.php'].includes(endpoint) ? 65000 : 30000;
    }
    const upstream = http.request(reqOpts, response => {
      const responseHeaders = {
        'Content-Type': response.headers['content-type'] || 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      };
      if (sseRequest) {
        responseHeaders['Connection'] = 'keep-alive';
        responseHeaders['X-Accel-Buffering'] = 'no';
      }
      if (response.headers['content-length'] && !sseRequest) {
        responseHeaders['Content-Length'] = response.headers['content-length'];
      }
      if (response.headers['x-wordpaper-theme']) {
        responseHeaders['X-WordPaper-Theme'] = response.headers['x-wordpaper-theme'];
      }
      if (response.headers['x-wordpaper-canvas-ver']) {
        responseHeaders['X-WordPaper-Canvas-Ver'] = response.headers['x-wordpaper-canvas-ver'];
      }
      if (audioRequest) for (const name of ['content-length','content-range','accept-ranges']) {
        if (response.headers[name]) responseHeaders[name] = response.headers[name];
      }
      res.writeHead(response.statusCode || 502, responseHeaders);
      if (sseRequest && res.flushHeaders) res.flushHeaders();
      response.pipe(res);
      response.on('end', resolve);
      response.on('error', resolve);
    });
    if (sseRequest) {
      req.on('close', () => { try { upstream.destroy(); } catch {} resolve(); });
    }
    upstream.on('error', () => { if (!res.headersSent) json(res, gracefulWhenStopped ? 200 : 503, { ok: false, companion: false }); resolve(); });
    upstream.on('timeout', () => { upstream.destroy(); if (!res.headersSent) json(res, gracefulWhenStopped ? 200 : 504, { ok: false, companion: false, error: '桌面伴侣响应超时' }); resolve(); });
    upstream.end(body);
  });
}

function spawnCompanion(extraEnv) {
  const companionJs = path.join(ROOT, 'companion.js');
  if (!fs.existsSync(companionJs)) return false;
  const logDir = path.join(os.homedir(), 'Library', 'Logs');
  try { fs.mkdirSync(logDir, { recursive: true }); } catch {}
  const logPath = path.join(logDir, 'daily-wallpaper-companion.log');
  let logFd = 2;
  try { logFd = fs.openSync(logPath, 'a'); } catch {}
  const child = spawn(process.execPath, [companionJs], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: Object.assign({}, process.env, {
      WORDPAPER_PORT: String(COMPANION_PORT),
      WORDPAPER_WEB_ORIGIN: `http://localhost:${PORT}`,
      // 伴侣跟随本 server 生命周期:server 退出(update/菜单栏退出/被杀)后
      // 伴侣 3 个探测周期内自杀,服务链由 launcher 接管。launchd/server 派生
      // 的伴侣才带这个标记;开发目录手动 `node companion.js` 不带,防误杀。
      WORDPAPER_FOLLOW_SERVER: '1',
    }, extraEnv),
  });
  child.unref();
  if (logFd !== 2) { try { fs.closeSync(logFd); } catch {} }
  return true;
}

async function startCompanion(req, res) {
  if (req.url.includes('dry=1')) { json(res, 200, { ok: true, dry: true }); return; }
  const running = await probeCompanion();
  if (running) { json(res, 200, { ok: true, already: true }); return; }
  if (!fs.existsSync(path.join(ROOT, 'companion.js'))) { json(res, 500, { ok: false, error: 'companion.js 不存在' }); return; }
  spawnCompanion();

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 300));
    if (await probeCompanion()) { json(res, 200, { ok: true, spawned: true }); return; }
  }
  json(res, 504, { ok: false, error: `启动超时，请查看 ${path.join(os.homedir(), 'Library', 'Logs', 'daily-wallpaper-companion.log')}` });
}

/* ── 开机自启(Wallpaper-Engine 式,仅桌面端)──────────────────────────────
 * 登录服务(launchd)拉起 server 后,由 server 自动派生 companion——与手动
 * /companion/start 完全同一条派生链,所以 osascript→System Events 的 TCC
 * 自动化授权继续有效(千万别改成独立 LaunchAgent,责任进程变了会重新弹授权)。
 * 闸门:plist 注入 WORDPAPER_COMPANION_AUTOSTART=1 才启用(dev/e2e 无此环境变量,
 * 不会误起伴侣);companion-config.json 里 "autoStart": false 可整机关停。
 * 附带看门狗:每 60s 探活,伴侣崩溃/被杀后自动重拉。 */
const COMPANION_CONFIG_PATH = process.env.WORDPAPER_CONFIG_PATH
  || path.join(process.env.WORDPAPER_COMPANION_DATA_DIR
    || path.join(os.homedir(), 'Library', 'Application Support', 'WordPaper', 'companion'), 'companion-config.json');

function companionAutoStartEnabled() {
  if (!COMPANION_ENABLED || process.env.WORDPAPER_COMPANION_AUTOSTART !== '1') return false;
  try {
    const cfg = JSON.parse(fs.readFileSync(COMPANION_CONFIG_PATH, 'utf8'));
    if (cfg.autoStart === false) return false;
  } catch {}
  return true;
}

let companionSpawnInFlight = false;
async function ensureCompanionRunning(reason) {
  if (!companionAutoStartEnabled() || companionSpawnInFlight) return;
  if (await probeCompanion()) return;
  companionSpawnInFlight = true;
  try {
    console.log(`[companion] autostart: spawning (${reason})`);
    // SILENT:开机自启不弹浏览器窗口,对应 Wallpaper Engine 的 -silent
    spawnCompanion({ WORDPAPER_COMPANION_SILENT: '1' });
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 500));
      if (await probeCompanion()) { console.log(`[companion] autostart: up (${reason})`); return; }
    }
    console.error('[companion] autostart: spawn timed out, will retry on next watchdog tick');
  } finally {
    companionSpawnInFlight = false;
  }
}

let companionPackaging = false;
function serveCompanionZip(req, res) {
  if (companionPackaging) { json(res, 429, { error: '安装包正在生成，请稍后重试' }); return; }
  const zipPath = path.join(ROOT, 'scripts', '每日壁纸伴侣.zip');
  const sendZip = () => fs.readFile(zipPath, (error, data) => {
    if (error) { text(res, 503, '桌面伴侣安装包暂不可用'); return; }
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="wordpaper-companion.zip"',
      'Cache-Control': 'private, no-cache',
    });
    res.end(data);
  });

  if (MODE !== 'local') {
    if (fs.existsSync(zipPath)) sendZip();
    else text(res, 503, '生产镜像未包含桌面伴侣安装包');
    return;
  }
  companionPackaging = true;
  execFile('python3', [path.join(ROOT, 'scripts', 'package_companion.py')], { timeout: 30000 }, error => {
    companionPackaging = false;
    if (error) { text(res, 500, '桌面伴侣打包失败'); return; }
    sendZip();
  });
}

async function handleAuth(req, res, parsed) {
  const pathname = parsed.pathname;
  if (pathname === '/api/auth/providers' && req.method === 'GET') {
    json(res, 200, {
      email: { enabled: true, registrationEnabled: emailRegistrationEnabled(req) },
      google: { enabled: oauthProviderConfigured(req, 'google') },
      github: { enabled: oauthProviderConfigured(req, 'github') },
      wechat: { enabled: oauthProviderConfigured(req, 'wechat') },
      ...(localGoogleAuth.enabled(req) ? { localGoogle: { enabled: true } } : {}),
      pairingAllowed: MODE === 'local' && isLoopbackRequest(req),
      paired: upstream.pairedInfo(),
      ...(desktopCloud && isLoopbackRequest(req) ? {
        desktopCloud: true, hasLocalAccount: desktopCloud.hasLocalAccount(),
        legacyConnection: desktopCloud.legacyConnection(),
      } : {}),
    });
    return true;
  }

  // ── 主账号配对(仅本机 local 模式;回环 + Origin 校验 + 限流) ──────────
  if (pathname === '/api/pair' && req.method === 'POST') {
    if (desktopCloud) { json(res, 404, { error: '请在这台 Mac 的登录页选择云账号登录。' }); return true; }
    if (MODE !== 'local' || !isLoopbackRequest(req)) { json(res, 404, { error: '只有本机部署可以连接主账号' }); return true; }
    if (!requireLoopbackHost(req, res)) return true;
    if (!requireOrigin(req, res)) return true;
    if (!authRateAllowed(req)) { json(res, 429, { error: '操作过于频繁，请稍后再试' }); return true; }
    // 已配对时重复调用视为「重新验证/换绑」:复用影子账号,刷新上游会话。
    const body = await readJson(req);
    try {
      const user = await upstream.pair({ url: body && body.url, identifier: body && body.identifier, password: body && body.password });
      const session = newSession(req, res, user, true);
      json(res, 200, session);
    } catch (error) {
      json(res, error.status || 502, { error: error.message || '连接主账号失败' });
    }
    return true;
  }

  if (pathname === '/api/unpair' && req.method === 'POST') {
    if (desktopCloud?.legacyConnection()) { json(res, 409, { error: '请在登录页确认是否断开旧连接。' }); return true; }
    if (MODE !== 'local' || !isLoopbackRequest(req)) { json(res, 404, { error: '只有本机部署可以断开主账号' }); return true; }
    if (!requireLoopbackHost(req, res)) return true;
    const session = requireSession(req, res);
    if (!session) return true;
    if (!requireCsrf(req, res, session)) return true;
    if (!authRateAllowed(req)) { json(res, 429, { error: '操作过于频繁，请稍后再试' }); return true; }
    upstream.unpair();   // 删除本机影子账号(含会话),当前页面随即回到登录页
    res.setHeader('Set-Cookie', clearSessionCookies());
    json(res, 200, { ok: true });
    return true;
  }

  if (pathname === '/api/auth/resume' && req.method === 'POST') {
    if (MODE !== 'local' || !isLoopbackRequest(req)) { json(res, 404, { error: 'Not Found' }); return true; }
    if (!requireLoopbackHost(req, res)) return true;
    if (!requireOrigin(req, res)) return true;
    if (!authRateAllowed(req)) { json(res, 429, { error: '操作过于频繁，请稍后再试' }); return true; }
    const user = upstream.resumeUser();
    if (!user) { json(res, 409, { error: '这台设备还没有连接主账号' }); return true; }
    const session = newSession(req, res, user, false);
    json(res, 200, session);
    return true;
  }

  if (pathname === '/api/auth/email/code' && req.method === 'POST') {
    if (!requireOrigin(req, res)) return true;
    if (!authRateAllowed(req)) { json(res, 429, { error: '验证码请求过于频繁，请稍后再试' }); return true; }
    if (!emailRegistrationEnabled(req)) {
      json(res, 503, { error: '邮箱注册尚未配置，请联系管理员' });
      return true;
    }
    const body = await readJson(req);
    const email = normalizeEmail(body && body.email);
    if (!validEmail(email)) { json(res, 400, { error: '请输入有效的邮箱地址' }); return true; }
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
    const codeHash = emailCodeHash(email, code);
    const claim = storage.claimEmailVerification(
      email, codeHash, Date.now() + EMAIL_CODE_SECONDS * 1000, EMAIL_CODE_COOLDOWN_MS,
    );
    if (!claim.claimed) {
      json(res, 429, { error: '验证码已发送，请稍后再试', retryAfter: Math.ceil(claim.retryAfterMs / 1000) });
      return true;
    }
    if (emailDeliveryConfigured()) {
      try {
        await sendEmailVerification(email, code);
      } catch (error) {
        storage.releaseEmailVerification(email, codeHash);
        console.error('Email verification delivery failed:', error && error.message ? error.message : error);
        json(res, 502, { error: '验证码发送失败，请稍后重试' });
        return true;
      }
    }
    const response = { ok: true, expiresIn: EMAIL_CODE_SECONDS };
    if (!emailDeliveryConfigured() && emailDebugAllowed(req)) response.debugCode = code;
    json(res, 200, response);
    return true;
  }

  const oauthMatch = /^\/api\/auth\/(google|github|wechat)\/(start|callback)$/.exec(pathname);
  if (oauthMatch) {
    if (mirroring()) { json(res, 403, { error: '请在主账号所在的网站使用第三方登录' }); return true; }
    if (req.method !== 'GET') { text(res, 405, 'Method Not Allowed'); return true; }
    const provider = oauthMatch[1];
    if (oauthMatch[2] === 'start') oauthStart(req, res, parsed, provider);
    else await oauthCallback(req, res, parsed, provider);
    return true;
  }

  if (pathname === '/api/auth/register' && req.method === 'POST') {
    if (!requireOrigin(req, res)) return true;
    if (desktopCloud) { json(res, 403, { error: '请在登录页选择云账号注册。' }); return true; }
    if (mirroring()) { json(res, 403, { error: '这台设备已连接主账号，无需注册本地账号' }); return true; }
    if (!authRateAllowed(req)) { json(res, 429, { error: '操作过于频繁，请稍后再试' }); return true; }
    const body = await readJson(req);
    const { username, usernameKey: key, email, password } = validateCredentials(body);
    if (email) {
      if (storage.findUserByKey(key)) { json(res, 409, { error: '该邮箱已注册' }); return true; }
      const verificationCode = String(body && body.verificationCode || '').trim();
      if (!/^\d{6}$/.test(verificationCode)
          || !storage.consumeEmailVerification(email, emailCodeHash(email, verificationCode))) {
        json(res, 400, { error: '邮箱验证码无效或已过期' });
        return true;
      }
    }
    const hash = await passwordHash(password);
    let user;
    try { user = storage.createUser(username, key, hash); }
    catch (error) {
      if (error.code === '23505' || String(error.code || '').startsWith('SQLITE_CONSTRAINT') || /UNIQUE constraint failed/i.test(String(error.message || ''))) { json(res, 409, { error: username.includes('@') ? '该邮箱已注册' : '该用户名已存在' }); return true; }
      throw error;
    }
    const session = newSession(req, res, user, true);
    json(res, 201, Object.assign({}, session, { user: Object.assign({}, session.user, { role: user.role || 'user' }) }));
    return true;
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    if (!requireOrigin(req, res)) return true;
    if (mirroring()) { json(res, 403, { error: '这台设备已连接主账号，直接点「继续」即可进入' }); return true; }
    if (!authRateAllowed(req)) { json(res, 429, { error: '登录尝试过多，请稍后再试' }); return true; }
    const body = await readJson(req);
    const { usernameKey: key, password } = validateCredentials(body);
    const user = storage.findUserByKey(key);
    let valid = false;
    if (user && user.password_hash) valid = await passwordMatches(password, user.password_hash);
    else await scryptAsync(password, Buffer.alloc(16, 7), 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    if (!user || !valid) { json(res, 401, { error: '邮箱、用户名或密码错误' }); return true; }
    const session = newSession(req, res, { id: Number(user.id), username: user.username }, false);
    json(res, 200, Object.assign({}, session, { user: Object.assign({}, session.user, { role: user.role || 'user' }) }));
    return true;
  }
  return false;
}

async function handle(req, res) {
  securityHeaders(res);
  const parsed = new URL(req.url, 'http://wordpaper.invalid');
  const pathname = parsed.pathname;

  if (pathname === '/healthz' && req.method === 'GET') {
    let database = {};
    if (databaseUrl) {
      try { database = { database: 'postgres', schemaVersion: storage.check().version }; }
      catch { json(res, 503, { ok: false, mode: MODE, database: 'postgres' }); return; }
    }
    json(res, 200, { ok: true, mode: MODE, version: BUNDLED_VERSION || '', ...(desktopCloud ? { desktopCloud: true } : {}), ...database });
    return;
  }

  if (!isAllowedHost(req)) {
    json(res, 421, { error: PUBLIC_ORIGINS ? '未配置的公开请求入口' : '不允许的请求主机头' });
    return;
  }

  if (pathname.startsWith('/api/mini/') || pathname === '/api/account/mini' || pathname.startsWith('/api/account/mini/')) {
    return handleMini(req, res, parsed);
  }

  // The guest document is a public shell. It never resolves or issues a session.
  if (pathname === '/guest' || pathname === '/guest/') {
    if (pathname === '/guest/') { redirect(res, '/guest'); return; }
    // Guest scripts may fetch the bundled dictionaries, including in a browser
    // that also has a signed-in account cookie for this origin.
    const origin = URL.parse(expectedOrigin(req))?.origin;
    securityHeaders(res, origin ? origin + '/data/' : "'none'");
    serveStatic(req, res, '/index.html'); return;
  }

  // ── 应用内自更新(独立版专属):检查 + 安装。棘轮与权限校验都在 POST /apply
  //    里重做一遍,GET /check 只读无副作用。 ──────────────────────────────
  if (pathname === '/api/update/check' && req.method === 'GET') {
    if (MODE === 'local' && !requireLoopbackHost(req, res)) return;
    // ?refresh=1: 请求方明确要新探测(点击「重新检查」/菜单栏更新时)。限速 30s 防滥用。
    if (parsed.searchParams.get('refresh') === '1' && BUNDLED_VERSION && MODE === 'local') {
      const now = Date.now();
      if (now - lastRefreshProbe > 30000) {
        lastRefreshProbe = now;
        latestVersion = '';   // 清掉旧值,强制重新取
        await checkForUpdate();
      }
    }
    json(res, 200, {
      available: Boolean(updateNotice()),
      current: BUNDLED_VERSION || '',
      latest: latestVersion || '',
      checked: Boolean(latestVersion),
      supported: Boolean(BUNDLED_VERSION && MODE === 'local' && process.platform === 'darwin'),
    });
    return;
  }

  if (await handleAuth(req, res, parsed)) return;
  if (await handleDeviceAuth(req, res, parsed)) return;
  if (pathname.startsWith('/api/local-google/')) { await localGoogleAuth.handle(req, res, pathname); return; }

  if (pathname === '/api/account/speech' || pathname === '/api/account/speech/preview') {
    await handleSpeechSettings(req, res, pathname.endsWith('/preview'));
    return;
  }
  if (['/api/account/model', '/api/account/model/test', '/api/account/model/models', '/api/ai/chat'].includes(pathname)) {
    await handleModel(req, res, pathname);
    return;
  }
  if (pathname.startsWith('/api/media/')) {
    await handleMedia(req, res, pathname);
    return;
  }
  if (pathname === '/api/account' || pathname.startsWith('/api/account/')) {
    await handleAccount(req, res, parsed);
    return;
  }

  const session = requestSession(req);

  if (pathname === '/api/update/apply' && req.method === 'POST') {
    if (MODE === 'local' && !requireLoopbackHost(req, res)) return;
    if (!session) { json(res, 401, { error: '请先登录' }); return; }
    if (!requireCsrf(req, res, session)) return;
    if (MODE !== 'local' || !isLoopbackRequest(req) || !BUNDLED_VERSION) {
      json(res, 404, { error: '只有本机安装的 WordPaper.app 支持内置更新' });
      return;
    }
    if (updateApplying) { json(res, 429, { error: '更新正在进行中,请勿重复点击' }); return; }
    if (!latestVersion || !versionNewer(latestVersion, BUNDLED_VERSION)) {
      json(res, 409, { error: '没有可安装的新版本(已是最新,或尚未检查到更新)' });
      return;
    }
    const target = latestVersion;
    beginUpdate(target);
    json(res, 200, { ok: true, started: true, target });
    return;
  }

  if (pathname === '/api/update/status' && req.method === 'GET') {
    if (MODE === 'local' && !requireLoopbackHost(req, res)) return;
    if (!session) { json(res, 401, { error: '请先登录' }); return; }
    json(res, 200, updateStatus());
    return;
  }

  if (pathname === '/api/update/status-local' && req.method === 'GET') {
    if (!requireLoopbackHost(req, res)) return;
    if (!isLoopbackRequest(req) || req.headers['x-wordpaper-local'] !== '1') { json(res, 403, { error: '仅限本机菜单栏调用' }); return; }
    if (MODE !== 'local') { json(res, 404, { error: 'Not Found' }); return; }
    json(res, 200, updateStatus());
    return;
  }

  /* ── 菜单栏专用(伴侣子进程 JXA 调用;仅本机回环 + 共享密钥头)────────
   * /api/update/apply-local:与 /api/update/apply 相同的安装流程,但不要求
   * 浏览器登录会话 —— 菜单栏没有 cookie,靠「回环来源 + X-WordPaper-Local」
   * 闸门(与伴侣 mutation 端点同一信任级别)。菜单栏先经 /api/update/check
   * 拿到 latest 才会触发这里。 */
  if (pathname === '/api/update/apply-local' && req.method === 'POST') {
    if (!requireLoopbackHost(req, res)) return;
    if (!isLoopbackRequest(req) || req.headers['x-wordpaper-local'] !== '1') { json(res, 403, { error: '仅限本机菜单栏调用' }); return; }
    if (MODE !== 'local' || !BUNDLED_VERSION) { json(res, 404, { error: '只有本机安装的 WordPaper.app 支持内置更新' }); return; }
    if (updateApplying) { json(res, 429, { error: '更新正在进行中,请勿重复点击' }); return; }
    if (!latestVersion || !versionNewer(latestVersion, BUNDLED_VERSION)) {
      json(res, 409, { error: '没有可安装的新版本(已是最新,或尚未检查到更新)' });
      return;
    }
    const targetLocal = latestVersion;
    beginUpdate(targetLocal);
    json(res, 200, { ok: true, started: true, target: targetLocal });
    return;
  }

  /* ── 菜单栏「退出 WordPaper」:server 先走正常 shutdown(存库/关连接),
   *    伴侣经 follow-server 探测到死亡后跟随退出,launcher 的 wait 返回,
   *    服务链整体干净收场。闸门同上。 ─────────────────────────────── */
  if (pathname === '/api/quit' && req.method === 'POST') {
    if (!requireLoopbackHost(req, res)) return;
    if (!isLoopbackRequest(req) || req.headers['x-wordpaper-local'] !== '1') { json(res, 403, { error: '仅限本机菜单栏调用' }); return; }
    if (MODE !== 'local') { json(res, 404, { error: '公网部署不响应退出命令' }); return; }
    json(res, 200, { ok: true });
    console.log('[server] 菜单栏请求退出:1.2s 后 shutdown');
    setTimeout(() => { try { shutdown(); } catch {} }, 1200);
    return;
  }


  if ((pathname === '/' || pathname === '/index.html' || pathname === '/connect.html') && !session) {
    redirect(res, pathname === '/connect.html' ? '/login.html?next=' + encodeURIComponent(pathname + parsed.search) : '/login.html');
    return;
  }
  const showingOAuthError = parsed.searchParams.has('authError');
  const showingDesktopSync = MODE === 'local' && parsed.searchParams.get('sync') === '1';
  if ((pathname === '/login' || pathname === '/login.html') && session && !showingOAuthError && !showingDesktopSync) {
    redirect(res, safeNextPath(parsed.searchParams.get('next')));
    return;
  }

  if (pathname === '/api/session' && req.method === 'GET') {
    if (!session) { json(res, 401, { error: '请先登录' }); return; }
    const meRow = storage.findUserById(session.user.id);
    json(res, 200, {
      user: Object.assign({}, session.user, { role: (meRow && meRow.role) || 'user' }),
      csrfToken: session.csrfToken, allowLegacyImport: session.allowLegacyImport,
      speechSettingsAvailable: speechSettingsAvailable(req),
      mirrored: mirroring(), upstream: mirroring() ? upstream.status() : null,
      update: updateNotice(),
    });
    return;
  }

  if (pathname === '/api/session' && req.method === 'DELETE') {
    if (!session) { res.setHeader('Set-Cookie', clearSessionCookies()); json(res, 200, { ok: true }); return; }
    if (!requireCsrf(req, res, session)) return;
    storage.deleteSession(session.tokenHash);
    res.setHeader('Set-Cookie', clearSessionCookies());
    json(res, 200, { ok: true });
    return;
  }


  /* ── 管理员接口(内测/账号管理)────────────────────────────────
   * 只有 users.role='admin' 的账号可用。所有写操作都要 CSRF + 同源校验。
   * 首次升级时把历史主账号 chaest 提为 admin(幂等,已有 admin 则不动)。 */
  if (pathname.startsWith('/api/admin/')) {
    if (!session) { json(res, 401, { error: '请先登录' }); return true; }
    const me = storage.findUserById(session.user.id);
    if (!me || me.role !== 'admin') { json(res, 403, { error: '需要管理员权限' }); return true; }

    if (pathname === '/api/admin/users' && req.method === 'GET') {
      json(res, 200, { users: storage.listUsers() });
      return true;
    }

    if (req.method === 'POST') {
      if (!requireCsrf(req, res, session)) return true;
      const body = await readJson(req);
      if (pathname === '/api/admin/password') {
        const targetId = Number(body.userId);
        const target = storage.findUserById(targetId);
        if (!target) { json(res, 404, { error: '账号不存在' }); return true; }
        const password = String(body.password || '');
        if (Buffer.byteLength(password, 'utf8') < 8 || Buffer.byteLength(password, 'utf8') > 256) {
          json(res, 400, { error: '密码长度需为 8-128 个字符' }); return true;
        }
        storage.setUserPassword(targetId, await passwordHash(password));
        json(res, 200, { ok: true, username: target.username });
        return true;
      }
      if (pathname === '/api/admin/role') {
        const targetId = Number(body.userId);
        const role = body.role === 'admin' ? 'admin' : 'user';
        const target = storage.findUserById(targetId);
        if (!target) { json(res, 404, { error: '账号不存在' }); return true; }
        if (target.id === session.user.id && role !== 'admin') {
          json(res, 400, { error: '不能取消自己的管理员权限' }); return true;
        }
        json(res, 200, { user: storage.setUserRole(targetId, role) });
        return true;
      }
      if (pathname === '/api/admin/feature') {
        // 内测功能开关:key 白名单,值存 app_meta('feature:<key>')。
        const ALLOWED = new Set(['betaPetQuiz', 'betaPatrickVoice', 'betaCompanionRoam', 'betaMirror']);
        const key = String(body.key || '');
        if (!ALLOWED.has(key)) { json(res, 400, { error: '未知功能开关' }); return true; }
        storage.setMeta('feature:' + key, body.enabled ? '1' : '0');
        json(res, 200, { ok: true, key, enabled: !!body.enabled });
        return true;
      }
    }

    if (pathname === '/api/admin/features' && req.method === 'GET') {
      const ALLOWED = ['betaPetQuiz', 'betaPatrickVoice', 'betaCompanionRoam', 'betaMirror'];
      const features = {};
      ALLOWED.forEach(k => { features[k] = storage.getMeta('feature:' + k) === '1'; });
      json(res, 200, { features });
      return true;
    }

    json(res, 404, { error: 'not found' });
    return true;
  }

  if (pathname === '/api/sync/conflicts' && mirroring()) {
    if (!session) { json(res, 401, { error: '请先登录' }); return; }
    if (req.method === 'GET') { json(res, 200, { conflicts: storage.mirrorConflicts(session.user.id) }); return; }
    if (req.method === 'DELETE') {
      if (!requireCsrf(req, res, session)) return;
      if (parsed.searchParams.get('all') === '1') storage.dismissAllMirrorConflicts(session.user.id);
      else storage.dismissMirrorConflict(session.user.id, parsed.searchParams.get('id') || '');
      json(res, 200, { ok: true }); return;
    }
  }

  if (pathname === '/api/state' && req.method === 'GET') {
    if (!session) { json(res, 401, { error: '请先登录' }); return; }
    const paired = mirroring();
    let known;
    let stamps;
    const header = req.headers['x-wordpaper-revisions'];
    const stampHeader = req.headers['x-wordpaper-updated-at'];
    if (paired && stampHeader) {
      try { stamps = JSON.parse(stampHeader); } catch {}
      if (!stamps || typeof stamps !== 'object' || Array.isArray(stamps) || Object.keys(stamps).length > 100) {
        json(res, 400, { error: '同步时间戳无效' }); return;
      }
    }
    if ((!paired || stamps) && header) {
      try { known = JSON.parse(header); } catch {}
      if (!known || typeof known !== 'object' || Array.isArray(known) || Object.keys(known).length > 100) {
        json(res, 400, { error: '同步版本无效' }); return;
      }
    }
    let requestedKeys = null;
    const rawKeys = parsed.searchParams.get('keys');
    if (rawKeys !== null) {
      requestedKeys = rawKeys.split(',').map(k => k.trim()).filter(Boolean);
      if (!requestedKeys.length || requestedKeys.length > STATE_NAMESPACES.size || requestedKeys.some(k => !STATE_NAMESPACES.has(k))) {
        json(res, 400, { error: '未知数据类型' }); return;
      }
    }
    const options = {
      passive: Boolean(known) && req.headers['x-wordpaper-passive'] === '1',
      knownUpdatedAt: stamps,
      ...(requestedKeys ? { keys: requestedKeys } : {}),
    };
    const snapshot = paired ? await upstream.mirroredState(known, options) : storage.getState(session.user.id, known, options);
    await expandBackground(session.user.id, snapshot);
    json(res, 200, { user: session.user, ...snapshot, ...(known || requestedKeys ? { partial: true } : {}),
      ...(paired ? { upstream: upstream.status(), pending: upstream.pendingCount(), conflictCount: storage.mirrorConflicts(session.user.id, true) } : {}) });
    return;
  }

  const stateMatch = /^\/api\/state\/([^/]+)$/.exec(pathname);
  if (stateMatch && req.method === 'PUT') {
    if (!session) { json(res, 401, { error: '请先登录' }); return; }
    if (!requireCsrf(req, res, session)) return;
    const namespace = decodeURIComponent(stateMatch[1]);
    if (!STATE_NAMESPACES.has(namespace)) { json(res, 404, { error: '未知数据类型' }); return; }
    const body = await readJson(req);
    if (!Object.prototype.hasOwnProperty.call(body, 'value') || !Number.isInteger(body.expectedRevision) || body.expectedRevision < 0) {
      json(res, 400, { error: 'value 或 expectedRevision 无效' }); return;
    }
    if (requestSession(req)?.user.id !== session.user.id) { json(res, 401, { error: '账号已改变，请重新登录' }); return; }
    if (mirroring()) {
      const mirrored = await upstream.pushState(namespace, body.value, body.expectedRevision);
      const upstreamStatus = upstream.status();
      if (mirrored.kind === 'conflict') { json(res, 409, { conflict: true, revision: mirrored.revision, ...(Number.isSafeInteger(mirrored.updatedAt) ? { updatedAt: mirrored.updatedAt } : {}), value: mirrored.value, upstream: upstreamStatus, ...(mirrored.archived ? { archived: true } : {}) }); return; }
      json(res, 200, { conflict: false, revision: mirrored.revision, updatedAt: mirrored.updatedAt ?? Date.now(), queued: mirrored.kind === 'queued', pending: upstream.pendingCount(), upstream: upstreamStatus, ...(Object.hasOwn(mirrored, 'value') ? { value: mirrored.value } : {}) });
      return;
    }
    if (namespace === 'settings' && backgroundObjects) {
      const current = storage.getSettingsRow(session.user.id);
      if (current && current.revision !== body.expectedRevision) {
        json(res, 409, { conflict: true, revision: current.revision, updatedAt: current.updatedAt || 0, value: await backgroundObjects.expand(session.user.id, current.value) });
        return;
      }
      body.value = await backgroundObjects.write(session.user.id, body.value, current?.value);
    }
    const result = storage.putState(session.user.id, namespace, body.value, body.expectedRevision);
    if (result.conflict && namespace === 'settings' && backgroundObjects) {
      result.value = await backgroundObjects.expand(session.user.id, result.value);
    }
    if (result.conflict) { json(res, 409, result); return; }
    if (namespace === 'review') onDesktopScheduleChanged(session.user.id);
    json(res, 200, result);
    return;
  }

/* 把三种可能的导入输入统一成 { libs: { libId: { words: {...} } } }。
 *   - progress JSON:{ format:'wordpaper-progress', raw:{ libId:{words} }, words:[...] }
 *   - 备份 JSON:{ format:'wordpaper-backup', state:{ review:{ libId:{words} } } }
 *   - 裸 review 对象:{ libId:{ words:{...} } }
 * 识别不出来返回 null。 */
function sanitizeImportedLibs(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const libs = Object.create(null);
  let found = false;
  for (const libId of Object.keys(obj)) {
    if (!isSafeObjectKey(libId) || libId.length > 64) continue;
    const src = obj[libId];
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    if (!src.words || typeof src.words !== 'object' || Array.isArray(src.words)) continue;
    const words = Object.create(null);
    for (const key of Object.keys(src.words)) {
      if (!isSafeObjectKey(key)) continue;
      words[key] = src.words[key];
    }
    libs[libId] = { words };
    found = true;
  }
  return found ? { libs } : null;
}

function normalizeImportedReview(payload) {
  if (!payload || typeof payload !== 'object') return null;
  // 1) 完整备份
  if (payload.state && typeof payload.state === 'object') {
    const fromState = sanitizeImportedLibs(payload.state.review);
    if (fromState) return fromState;
  }
  // 2) progress JSON 的 raw
  const fromRaw = sanitizeImportedLibs(payload.raw);
  if (fromRaw) return fromRaw;
  // 3) progress JSON 只有 words 数组 → 按 library 字段重新分组
  if (Array.isArray(payload.words) && payload.words.length) {
    const libs = Object.create(null);
    payload.words.forEach(w => {
      if (!w || !w.word) return;
      const libId = String(w.library || 'custom');
      if (!isSafeObjectKey(libId) || libId.length > 64) return;
      const key = String(w.word) + '|' + String(w.meaning || '');
      if (!isSafeObjectKey(key)) return;
      if (!libs[libId]) libs[libId] = { cursor: 0, groups: Object.create(null), words: Object.create(null) };
      libs[libId].words[key] = {
        word: { word: w.word, phonetic: w.phonetic || '', pos: w.pos || '', meaning: w.meaning || '' },
        learnedAt: w.learnedAt ? Date.parse(w.learnedAt) || Date.now() : Date.now(),
        stage: Number(w.stage) || 0,
        due: w.due ? Date.parse(w.due) || null : null,
        lastSeenAt: w.lastSeenAt ? Date.parse(w.lastSeenAt) || 0 : 0,
        learnedCount: Number(w.learnedCount) || 0,
        reviewCount: Number(w.reviewCount) || 0,
        successCount: Number(w.successCount) || 0,
        failCount: Number(w.failCount) || 0,
        events: [],
      };
    });
    return Object.keys(libs).length ? { libs } : null;
  }
  // 4) 裸 review 对象
  return sanitizeImportedLibs(payload);
}

  /* 导入背单词情况(与 /api/export/progress 配套,形成闭环)。
   * 支持两种输入:
   *   1) 本应用导出的 progress JSON({format:'wordpaper-progress', raw:{...}} 或 words:[...])
   *   2) 完整备份 JSON({format:'wordpaper-backup', state:{review:{...}}})
   * 也接受直接粘贴的 review namespace 对象。
   * 合并策略(不做整表覆盖,避免误删现有进度):
   *   - 同一个词(词+释义):保留 stage 更高的那条(学得更久的赢);
   *   - due 取更早的那个(更该复习);
   *   - 计数与事件合并累加;词条本身以导入的为准补齐缺失字段。
   * dryRun=1 时只回统计不落库且绝不修改原对象,便于用户先看会导入多少。 */
  if (pathname === '/api/import/progress' && req.method === 'POST') {
    if (!session) { json(res, 401, { error: '请先登录' }); return; }
    if (!requireOrigin(req, res)) return;
    if (!requireCsrf(req, res, session)) return;
    if (mirroring()) { json(res, 409, { error: '已连接主账号，请在主账号那台机器上导入' }); return; }
    const body = await readJson(req);
    if (!body || typeof body !== 'object') { json(res, 400, { error: '请求体无效' }); return; }
    const dryRun = body.dryRun === true;
    const incoming = normalizeImportedReview(body.payload !== undefined ? body.payload : body);
    if (!incoming || !incoming.libs) { json(res, 400, { error: '无法识别这份文件：既不是 WordPaper 进度导出，也不是备份 JSON' }); return; }
    const INTERVALS = srsPolicy.INTERVALS_MIN;
    const current = mirroring() ? await upstream.mirroredState() : storage.getState(session.user.id);
    const rawReview = (current.state && current.state.review && typeof current.state.review === 'object' && !Array.isArray(current.state.review))
      ? current.state.review : {};
    const review = Object.create(null);
    for (const k of Object.keys(rawReview)) {
      if (!isSafeObjectKey(k)) continue;
      const lib = rawReview[k];
      if (!lib || typeof lib !== 'object' || Array.isArray(lib)) continue;
      const clonedWords = Object.create(null);
      if (lib.words && typeof lib.words === 'object' && !Array.isArray(lib.words)) {
        for (const wk of Object.keys(lib.words)) {
          if (!isSafeObjectKey(wk)) continue;
          const entry = lib.words[wk];
          clonedWords[wk] = entry && typeof entry === 'object' ? structuredClone(entry) : entry;
        }
      }
      const clonedGroups = Object.create(null);
      if (lib.groups && typeof lib.groups === 'object' && !Array.isArray(lib.groups)) {
        for (const gk of Object.keys(lib.groups)) {
          if (!isSafeObjectKey(gk)) continue;
          clonedGroups[gk] = structuredClone(lib.groups[gk]);
        }
      }
      review[k] = { cursor: typeof lib.cursor === 'number' ? lib.cursor : 0, groups: clonedGroups, words: clonedWords };
    }
    const summary = { added: 0, upgraded: 0, merged: 0, skipped: 0, libraries: Object.create(null) };
    Object.keys(incoming.libs).forEach(libId => {
      if (!isSafeObjectKey(libId) || libId.length > 64) return;
      const src = incoming.libs[libId];
      if (!src || typeof src !== 'object' || !src.words || typeof src.words !== 'object') return;
      if (!Object.hasOwn(review, libId) || !review[libId] || typeof review[libId] !== 'object') {
        review[libId] = { cursor: 0, groups: Object.create(null), words: Object.create(null) };
      }
      const dstLib = review[libId];
      summary.libraries[libId] = 0;
      Object.keys(src.words).forEach(key => {
        if (!isSafeObjectKey(key)) return;
        const item = src.words[key];
        if (!item || typeof item !== 'object') return;
        const word = item.word || {};
        if (!word.word) { summary.skipped++; return; }
        const stage = Math.max(0, Math.min(INTERVALS.length, Number(item.stage) || 0));
        const clean = {
          word: {
            word: String(word.word),
            phonetic: String(word.phonetic || ''),
            pos: String(word.pos || ''),
            meaning: String(word.meaning || ''),
          },
          learnedAt: Number(item.learnedAt) || Date.now(),
          stage,
          due: stage >= INTERVALS.length ? null : (Number(item.due) || null),
          learnedCount: Math.max(0, Number(item.learnedCount) || 0),
          reviewCount: Math.max(0, Number(item.reviewCount) || 0),
          successCount: Math.max(0, Number(item.successCount) || 0),
          failCount: Math.max(0, Number(item.failCount) || 0),
          events: Array.isArray(item.events) ? item.events.slice(-64) : [],
        };
        if (item.lastSeenAt) clean.lastSeenAt = Number(item.lastSeenAt);
        if (Number(item.scheduledIntervalMs) > 0) clean.scheduledIntervalMs = Number(item.scheduledIntervalMs);
        if (Number(item.scheduledAt) > 0) clean.scheduledAt = Number(item.scheduledAt);
        if (srsPolicy.status(item)?.handled && item.overdue.toStage === clean.stage) clean.overdue = item.overdue;
        const existing = Object.hasOwn(dstLib.words, key) ? dstLib.words[key] : null;
        if (!existing) {
          if (!dryRun) dstLib.words[key] = clean;
          summary.added++;
          summary.libraries[libId]++;
          return;
        }
        // 合并:stage 高者胜;due 取更早;计数累加上限;事件去重合并
        const curStage = Math.max(0, Math.min(INTERVALS.length, Number(existing.stage) || 0));
        if (stage > curStage) {
          summary.upgraded++;
          summary.libraries[libId]++;
        } else {
          summary.merged++;
          summary.libraries[libId]++;      // 合并也是「会处理的词」,预览要算进去
        }
        if (dryRun) return;
        if (stage > curStage) {
          existing.word = clean.word;
          existing.stage = stage;
          existing.learnedAt = Math.min(Number(existing.learnedAt) || clean.learnedAt, clean.learnedAt);
        }
        const a = existing.due ? Number(existing.due) : Infinity;
        const b = clean.due ? Number(clean.due) : Infinity;
        const mergedDue = Math.min(a, b);
        existing.due = Number.isFinite(mergedDue) ? mergedDue : null;
        // Keep the marker for the schedule actually retained by the merge.
        // Export/import must not demote an already handled missed review again.
        if (existing.overdue && !srsPolicy.status(existing)?.handled) delete existing.overdue;
        if (!existing.overdue && clean.overdue && clean.due === existing.due && clean.stage === existing.stage) existing.overdue = clean.overdue;
        if (b < a) {
          delete existing.scheduledIntervalMs; delete existing.scheduledAt;
          if (clean.scheduledIntervalMs) existing.scheduledIntervalMs = clean.scheduledIntervalMs;
          if (clean.scheduledAt) existing.scheduledAt = clean.scheduledAt;
        }
        existing.learnedCount = Math.max(Number(existing.learnedCount) || 0, clean.learnedCount);
        existing.reviewCount = Math.max(Number(existing.reviewCount) || 0, clean.reviewCount);
        existing.successCount = Math.max(Number(existing.successCount) || 0, clean.successCount);
        existing.failCount = Math.max(Number(existing.failCount) || 0, clean.failCount);
        const seen = new Set((existing.events || []).map(e => (e && e.at) + '|' + (e && e.type)));
        (clean.events || []).forEach(e => {
          const k = (e && e.at) + '|' + (e && e.type);
          if (!seen.has(k)) { seen.add(k); existing.events.push(e); }
        });
        existing.events = (existing.events || []).slice(-64);
      });
    });
    const total = Object.keys(summary.libraries).reduce((n, k) => n + summary.libraries[k], 0);
    if (!dryRun && total > 0) {
      const rev = Number(current.revisions && current.revisions.review) || 0;
      const result = mirroring() ? await upstream.pushState('review', review, rev) : storage.putState(session.user.id, 'review', review, rev);
      if (result.conflict || result.kind === 'conflict') { json(res, 409, { error: '数据刚刚在别处被修改，请重试' }); return; }
      onDesktopScheduleChanged(session.user.id);
    }
    json(res, 200, {
      ok: true, dryRun, imported: total,
      added: summary.added, upgraded: summary.upgraded, merged: summary.merged, skipped: summary.skipped,
      libraries: summary.libraries,
    });
    return;
  }

  if (pathname === '/api/export' && req.method === 'GET') {
    if (!session) { json(res, 401, { error: '请先登录' }); return; }
    const snapshot = storage.getState(session.user.id);
    await expandBackground(session.user.id, snapshot);
    json(res, 200, {
      format: 'wordpaper-backup', schemaVersion: 1, exportedAt: new Date().toISOString(),
      username: session.user.username, state: snapshot.state,
    }, { 'Content-Disposition': 'attachment; filename="wordpaper-backup.json"' });
    return;
  }

  /* 背单词情况导出:只导复习/学习记录(review namespace),不夹带设置与账号信息。
   * format=csv → 表格(Excel/ Numbers/ 飞书都能开);其它 → 完整 JSON。
   * 数据源就是服务端的权威 review 状态,所以导出内容 = 你在任何设备上看到的一致。 */
  if (pathname === '/api/export/progress' && req.method === 'GET') {
    if (!session) { json(res, 401, { error: '请先登录' }); return; }
    let snapshot;
    try { snapshot = storage.getState(session.user.id); } catch { json(res, 500, { error: '读取数据失败' }); return; }
    const review = (snapshot && snapshot.state && snapshot.state.review) || {};
    const url = new URL(req.url, 'http://wordpaper.invalid');
    const format = String(url.searchParams.get('format') || 'csv').toLowerCase();
    const INTERVALS = srsPolicy.INTERVALS_MIN;
    const rows = [];
    Object.keys(review).forEach(libId => {
      const words = (review[libId] && review[libId].words) || {};
      Object.keys(words).forEach(key => {
        const item = words[key] || {};
        const word = item.word || {};
        const stage = Number(item.stage) || 0;
        rows.push({
          library: libId,
          word: String(word.word || ''),
          phonetic: String(word.phonetic || ''),
          pos: String(word.pos || ''),
          meaning: String(word.meaning || ''),
          stage,
          rounds: INTERVALS.length,
          mastered: stage >= INTERVALS.length,
          due: item.due ? new Date(Number(item.due)).toISOString() : '',
          learnedAt: item.learnedAt ? new Date(Number(item.learnedAt)).toISOString() : '',
          lastSeenAt: item.lastSeenAt ? new Date(Number(item.lastSeenAt)).toISOString() : '',
          learnedCount: Number(item.learnedCount) || 0,
          reviewCount: Number(item.reviewCount) || 0,
          successCount: Number(item.successCount) || 0,
          failCount: Number(item.failCount) || 0,
          events: Array.isArray(item.events) ? item.events.length : 0,
        });
      });
    });
    rows.sort((a, b) => (a.library === b.library ? a.due.localeCompare(b.due) : a.library.localeCompare(b.library)));
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'json') {
      json(res, 200, {
        format: 'wordpaper-progress', schemaVersion: 1,
        exportedAt: new Date().toISOString(), username: session.user.username,
        total: rows.length,
        mastered: rows.filter(r => r.mastered).length,
        learning: rows.filter(r => !r.mastered).length,
        words: rows,
        raw: review,
      }, { 'Content-Disposition': `attachment; filename="wordpaper-progress-${stamp}.json"` });
      return;
    }
    // CSV:带 BOM,Excel 打开中文不乱码;字段按 RFC4180 转义。
    const COLS = ['library', 'word', 'phonetic', 'pos', 'meaning', 'stage', 'rounds', 'mastered', 'due', 'learnedAt', 'lastSeenAt', 'learnedCount', 'reviewCount', 'successCount', 'failCount', 'events'];
    const HEAD = ['词库', '单词', '音标', '词性', '释义', '当前轮次', '总轮次', '已记牢', '下次复习', '首次学习', '最近复习', '学习次数', '复习次数', '记住次数', '遗忘次数', '事件数'];
    const esc = v => {
      const t = String(v == null ? '' : v);
      return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    const lines = [HEAD.join(',')];
    rows.forEach(r => lines.push(COLS.map(c => c === 'mastered' ? (r[c] ? '是' : '否') : r[c]).map(esc).join(',')));
    const csv = '\ufeff' + lines.join('\r\n') + '\r\n';
    sendBody(res, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="wordpaper-progress-${stamp}.csv"`,
      'Cache-Control': 'no-store',
    }, csv);
    return;
  }

  if (pathname === '/status.json' && req.method === 'GET') {
    if (!session) { json(res, 401, { error: '请先登录' }); return; }
    if (!companionAllowed(req, session, false)) {
      json(res, 200, { ok: true, companion: false, available: false, mode: MODE });
      return;
    }
    const status = await probeCompanion();
    json(res, 200, { ok: true, companion: Boolean(status), available: true, pet: Boolean(status && status.pet), petMode: status?.petMode, hotkey: status && status.hotkey });
    return;
  }

  if (pathname === '/companion/start') {
    if (req.method !== 'POST') { text(res, 405, 'Method Not Allowed'); return; }
    if (!session) { json(res, 401, { error: '请先登录' }); return; }
    if (!companionAllowed(req, session, true)) { json(res, 404, { ok: false, error: '公网模式不启动服务器上的桌面伴侣' }); return; }
    if (!requireCsrf(req, res, session)) return;
    await startCompanion(req, res);
    return;
  }

  if (pathname === '/companion.zip' && req.method === 'GET') {
    if (!session) { json(res, 401, { error: '请先登录' }); return; }
    serveCompanionZip(req, res);
    return;
  }

  if (COMPANION_METHODS.has(pathname)) {
    if (!session) { json(res, 401, { error: '请先登录' }); return; }
    if (!COMPANION_METHODS.get(pathname).has(req.method)) { text(res, 405, 'Method Not Allowed'); return; }
    if (!companionAllowed(req, session, true)) { json(res, 404, { ok: false, companion: false }); return; }
    if (!['GET', 'HEAD'].includes(req.method) && !requireCsrf(req, res, session)) return;
    await proxyToCompanion(req, res, session);
    return;
  }

  if (pathname.startsWith('/api/')) { json(res, 404, { error: 'Not Found' }); return; }
  serveStatic(req, res, pathname);
}

function serveRequest(req, res) {
  handle(req, res).catch(error => {
    console.error(error);
    if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : '服务器内部错误' });
    else res.destroy();
  });
}

const server = http.createServer(serveRequest);
let syncServer;
let syncRetry;
function listenForPairedMacs() {
  if (desktopCloud || MODE !== 'local' || !isLoopbackHost(HOST)) return;
  const file = path.join(DATA_DIR, 'tailscale-sync.json');
  if (!fs.existsSync(file)) return;
  try {
    const { address, peers, port } = JSON.parse(fs.readFileSync(file, 'utf8'));
    const tailnet = ip => net.isIPv4(ip) && ip.split('.')[0] === '100' && Number(ip.split('.')[1]) >= 64 && Number(ip.split('.')[1]) <= 127;
    if (!tailnet(address) || !Array.isArray(peers) || !peers.length || !peers.every(tailnet)) throw new Error('请填写本机及配对设备的 Tailscale IPv4 地址。');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('请填写固定的账号同步端口。');
    const allowed = new Set(peers);
    // Keep the original socket address so every desktop-only route retains its
    // same-machine checks. This listener never forwards as a loopback client.
    syncServer = http.createServer(serveRequest);
    syncServer.on('connection', socket => { if (!allowed.has(socket.remoteAddress)) socket.destroy(); });
    syncServer.on('error', error => {
      console.error('[sync] Tailscale listener:', error.code);
      if (error.code === 'EADDRNOTAVAIL' && !closing) syncRetry = setTimeout(listenForPairedMacs, 15000).unref();
    });
    syncServer.listen(port, address);
  } catch (error) { console.error('[sync] Tailscale configuration:', error.message); }
}

let stopMiniWorker;
server.on('listening', () => {
  if(MODE === 'public' && miniWechat.config().templateId) stopMiniWorker = miniWechat.startWorker();
  listenForPairedMacs();
  const maintainReviews = () => {
    try { storage.reconcileReviews(desktopCloud && (id => id !== upstream.localUserId() && desktopCloud.inactiveAccount(id))); } catch (error) { console.error('[review] overdue policy:', error.message); }
  };
  maintainReviews();
  setInterval(maintainReviews, 30000).unref();
  console.log(`WordPaper running at http://${HOST}:${PORT}`);
  console.log(`mode=${MODE} data=${storage.databasePath}`);
  if (MODE === 'public') console.log('desktop companion endpoints are disabled; expose only this app port behind HTTPS');
  if (COMPANION_ENABLED && process.env.WORDPAPER_COMPANION_AUTOSTART === '1') {
    console.log('[companion] autostart enabled (silent, Wallpaper-Engine-style)');
    // 延迟 3s:让桌面会话/网络就绪,也避开登录初期系统繁忙
    setTimeout(() => { ensureCompanionRunning('boot').catch(error => console.error('[companion] autostart error:', error)); }, 3000).unref();
    setInterval(() => { ensureCompanionRunning('watchdog').catch(() => {}); }, 60000).unref();
  }
});

server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用；为避免切换 origin 导致数据看似丢失，WordPaper 不会自动改用其他端口。`);
    process.exitCode = 1;
    storage.close();
    return;
  }
  throw error;
});

let closing = false;
// process.exit 会等 libuv 线程池排空才落地;卡死的 getaddrinfo(DNS 查询本身没有
// 超时,目标域名被污染/断网时可永不返回,req.destroy() 也撤不掉)会让 exit 永久阻塞,
// launchd kickstart 的 SIGTERM 于是杀不动本进程。最多等 3s 优雅落地,否则硬杀自己。
function hardExit(code) {
  const pendingRequests = typeof process._getActiveRequests === 'function' ? () => process._getActiveRequests().length : () => 0;
  const deadline = Date.now() + 3000;
  (function drain() {
    if (pendingRequests() === 0) return process.exit(code);
    if (Date.now() >= deadline) return process.kill(process.pid, 'SIGKILL');
    setTimeout(drain, 100);
  })();
}
function shutdown() {
  if (closing) return;
  closing = true;
  if(stopMiniWorker) stopMiniWorker();
  localGoogleAuth.close();
  clearTimeout(syncRetry);
  const listeners = syncServer?.listening ? [server, syncServer] : [server];
  let remaining = listeners.length;
  listeners.forEach(listener => listener.close(() => {
    if (--remaining) return;
    storage.close();
    hardExit(0);
  }));
  setTimeout(() => hardExit(1), 6000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST);
