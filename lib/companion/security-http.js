'use strict';

const http = require('http');
const zlib = require('zlib');

const EXPORT_PROXY_ALLOWLIST = new Set(['/api/export', '/api/export/progress']);

function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
}

function sendCompressed(req, res, status, headers, body) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body || ''), 'utf8');
  const ct = String(headers['Content-Type'] || headers['content-type'] || '');
  const compressible = /^(application\/json|application\/javascript|text\/|image\/svg\+xml)/i.test(ct);
  const acceptsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
  const outHeaders = Object.assign({ Vary: 'Accept-Encoding' }, headers);
  if (req.method === 'HEAD') {
    res.writeHead(status, outHeaders);
    res.end();
    return;
  }
  if (compressible && acceptsGzip && buf.length >= 1024) {
    zlib.gzip(buf, { level: 4 }, (err, gz) => {
      if (err) {
        res.writeHead(status, outHeaders);
        res.end(buf);
        return;
      }
      outHeaders['Content-Encoding'] = 'gzip';
      outHeaders['Content-Length'] = gz.length;
      res.writeHead(status, outHeaders);
      res.end(gz);
    });
    return;
  }
  res.writeHead(status, outHeaders);
  res.end(buf);
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_MEDIA_BODY_BYTES = 25 * 1024 * 1024;
function readBody(req, resOrCb, cbOrMax, maybeMax) {
  const hasRes = typeof resOrCb !== 'function';
  const res = hasRes ? resOrCb : null;
  const cb = hasRes ? cbOrMax : resOrCb;
  const maxBytes = hasRes ? maybeMax : cbOrMax;
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : MAX_BODY_BYTES;
  const rejectTooLarge = () => {
    if (res && !res.headersSent) {
      res.writeHead(413, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(JSON.stringify({ ok: false, error: '请求体过大' }), () => {
        const sock = res.socket || req.socket;
        if (sock && !sock.destroyed) {
          try { sock.end(); } catch {}
          const killer = setTimeout(() => { try { sock.destroy(); } catch {} }, 500);
          if (killer.unref) killer.unref();
        }
      });
    } else {
      try { req.destroy(); } catch {}
    }
  };
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    req.resume();
    return rejectTooLarge();
  }
  const chunks = [];
  let total = 0;
  let done = false;
  req.on('data', c => {
    if (done) return;
    total += c.length;
    if (total > limit) {
      done = true;
      chunks.length = 0;
      return rejectTooLarge();
    }
    chunks.push(c);
  });
  req.on('end', () => {
    if (done) return;
    done = true;
    cb(Buffer.concat(chunks));
  });
  req.on('error', () => { done = true; chunks.length = 0; });
}

function localWebOrigin(value) {
  try {
    const parsed = new URL(String(value || ''));
    if (parsed.protocol !== 'http:' || !['localhost', '127.0.0.1', '::1', '[::1]'].includes(parsed.hostname) || parsed.username || parsed.password) return '';
    return parsed.origin;
  } catch { return ''; }
}

function isLoopbackRemote(req) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket && req.socket.remoteAddress);
}

function hasTrustedLocalHeader(req) {
  if (req.headers['x-wordpaper-local'] === '1') return true;
  const uid = String(req.headers['x-wordpaper-user-id'] || '').trim();
  return /^\d+$/.test(uid);
}

function nativeLocalRequest(req) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    && req.headers['x-wordpaper-local'] === '1' && !req.headers.origin && !req.headers.referer;
}

function parseMultipart(buf, boundary) {
  const s = buf.toString('binary');
  const parts = s.split('--' + boundary);
  for (const part of parts) {
    if (!part.includes('filename=')) continue;
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd === -1) continue;
    let data = part.slice(headerEnd + 4);
    if (data.endsWith('\r\n')) data = data.slice(0, -2);
    return Buffer.from(data, 'binary');
  }
  return null;
}

function createSecurityHttp(ctx) {
  const companionListenPort = () => String(ctx.getListenPort());
  const getWebOrigin = () => ctx.getWebOrigin();
  const serverBase = () => ctx.getServerBase();

  function validCompanionHost(hostHeader) {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw || /[\s/\\@]/.test(raw)) return false;
  const port = companionListenPort();
  if (raw === `127.0.0.1:${port}` || raw === `localhost:${port}` || raw === `[::1]:${port}`) return true;
  if (port === '80' && (raw === '127.0.0.1' || raw === 'localhost' || raw === '[::1]')) return true;
  return false;
}
function allowedLocalOrigins() {
  const port = companionListenPort();
  const set = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://[::1]:${port}`,
  ]);
  const web = localWebOrigin(getWebOrigin());
  if (web) {
    set.add(web);
    try {
      const u = new URL(web);
      const p = u.port ? `:${u.port}` : '';
      set.add(`http://127.0.0.1${p}`);
      set.add(`http://localhost${p}`);
      set.add(`http://[::1]${p}`);
    } catch {}
  }
  return set;
}
function isAllowedOrigin(source) {
  try { return allowedLocalOrigins().has(new URL(String(source || '')).origin); }
  catch { return false; }
}
function trustedLocalMutation(req) {
  if (!isLoopbackRemote(req)) return false;
  const hasOrigin = Object.prototype.hasOwnProperty.call(req.headers, 'origin');
  const hasReferer = Object.prototype.hasOwnProperty.call(req.headers, 'referer');
  if (hasOrigin || hasReferer) {
    if (hasOrigin && !isAllowedOrigin(req.headers.origin)) return false;
    if (!hasOrigin && hasReferer && !isAllowedOrigin(req.headers.referer)) return false;
    return true;
  }
  return hasTrustedLocalHeader(req);
}
function trustedHeadOrigin(req) {
  const hasOrigin = Object.prototype.hasOwnProperty.call(req.headers, 'origin');
  const hasReferer = Object.prototype.hasOwnProperty.call(req.headers, 'referer');
  if (hasOrigin && !isAllowedOrigin(req.headers.origin)) return false;
  if (!hasOrigin && hasReferer && !isAllowedOrigin(req.headers.referer)) return false;
  return true;
}
function trustedModelRequest(req) {
  if (!isLoopbackRemote(req)) return false;
  const hasOrigin = Object.prototype.hasOwnProperty.call(req.headers, 'origin');
  const hasReferer = Object.prototype.hasOwnProperty.call(req.headers, 'referer');
  if (hasOrigin || hasReferer) {
    if (hasOrigin && !isAllowedOrigin(req.headers.origin)) return false;
    if (!hasOrigin && hasReferer && !isAllowedOrigin(req.headers.referer)) return false;
    return true;
  }
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  return hasTrustedLocalHeader(req);
}


  function proxyToMainApi(req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(405, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ error: 'Method Not Allowed' }));
  }
  const rawUrl = String(req.url || '');
  const rawPath = rawUrl.split('?')[0];
  if (/(?:\.\.|%2e|%2f|%5c|\\|\0|[\x00-\x1f])/i.test(rawPath)) {
    res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ error: 'invalid export path' }));
  }
  let parsed;
  try { parsed = new URL(rawUrl, 'http://127.0.0.1'); }
  catch {
    res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ error: 'invalid export path' }));
  }
  if (!EXPORT_PROXY_ALLOWLIST.has(parsed.pathname)) {
    res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ error: 'Not Found' }));
  }
  const hasOrigin = Object.prototype.hasOwnProperty.call(req.headers, 'origin');
  const hasReferer = Object.prototype.hasOwnProperty.call(req.headers, 'referer');
  if (hasOrigin && !isAllowedOrigin(req.headers.origin)) {
    res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ error: 'forbidden origin' }));
  }
  if (!hasOrigin && hasReferer && !isAllowedOrigin(req.headers.referer)) {
    res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ error: 'forbidden origin' }));
  }
  let target;
  try { target = new URL(serverBase()); } catch { res.writeHead(502, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: '主服务地址无效' })); }
  const headers = {};
  if (req.headers.cookie) headers.Cookie = req.headers.cookie;
  if (req.headers.accept) headers.Accept = req.headers.accept;
  if (hasOrigin && req.headers.origin) headers.Origin = req.headers.origin;
  const upstream = http.request({
    hostname: target.hostname, port: target.port || 80, path: parsed.pathname + parsed.search, method: req.method, headers, timeout: 20000,
  }, resp => {
    const out = {};
    if (resp.headers['content-type']) out['Content-Type'] = resp.headers['content-type'];
    if (resp.headers['content-disposition']) out['Content-Disposition'] = resp.headers['content-disposition'];
    out['Cache-Control'] = 'no-store';
    res.writeHead(resp.statusCode || 502, out);
    resp.pipe(res);
  });
  upstream.on('error', () => { try { if (!res.headersSent) { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: '主服务未运行' })); } } catch {} });
  upstream.on('timeout', () => { upstream.destroy(); });
  upstream.end();
}

  return {
    EXPORT_PROXY_ALLOWLIST,
    MAX_BODY_BYTES,
    MAX_MEDIA_BODY_BYTES,
    applySecurityHeaders,
    sendCompressed,
    readBody,
    validCompanionHost,
    allowedLocalOrigins,
    isAllowedOrigin,
    isLoopbackRemote,
    hasTrustedLocalHeader,
    trustedLocalMutation,
    trustedHeadOrigin,
    trustedModelRequest,
    localWebOrigin,
    nativeLocalRequest,
    proxyToMainApi,
    parseMultipart,
  };
}

module.exports = {
  EXPORT_PROXY_ALLOWLIST,
  MAX_BODY_BYTES,
  MAX_MEDIA_BODY_BYTES,
  applySecurityHeaders,
  sendCompressed,
  readBody,
  localWebOrigin,
  isLoopbackRemote,
  hasTrustedLocalHeader,
  nativeLocalRequest,
  parseMultipart,
  createSecurityHttp,
};
