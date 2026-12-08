'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const dns = require('dns').promises;
const net = require('net');

const SUPPORTED_PROTOCOLS = ['openai', 'anthropic', 'magpie'];
const PREFERRED_AUTO_MODELS = [
  'auto/deepseek-v4.1-flash',
  'auto/glm-5.3-flash',
  'auto/fast',
  'auto/deepseek-v3',
];

function failure(code, message, status = 400) {
  return Object.assign(new Error(message), { code, status });
}

function privateAddress(address) {
  const host = address.toLowerCase().replace(/^\[|\]$/g, '');
  if (host.startsWith('::ffff:')) return net.isIP(host.slice(7)) === 4 ? privateAddress(host.slice(7)) : true;
  if (net.isIP(host) === 6) return !/^[23][0-9a-f]{3}:/.test(host);
  const [a, b] = host.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || a >= 224;
}

function isLocalHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  return host === 'localhost' || host.endsWith('.local') || host.endsWith('.ts.net') || (net.isIP(host) !== 0 && privateAddress(host));
}

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '::ffff:127.0.0.1' || /^127\.\d+\.\d+\.\d+$/.test(host);
}

function isLocalEndpoint(urlStr) {
  try { return isLocalHost(new URL(String(urlStr || '').trim()).hostname); } catch { return false; }
}

function isLoopbackEndpoint(urlStr) {
  try { return isLoopbackHost(new URL(String(urlStr || '').trim()).hostname); } catch { return false; }
}

function normalizeBaseUrl(rawBaseUrl, protocol = 'openai', allowPrivate = false) {
  let url;
  try { url = new URL(String(rawBaseUrl || '').trim()); } catch { throw failure('invalid_url', '请填写完整的接口地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.href.length > 2048) {
    throw failure('invalid_url', '接口地址只允许 HTTP / HTTPS，不能包含密码、查询参数或片段。');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const local = isLocalHost(host);
  if ((!allowPrivate && local) || (url.protocol === 'http:' && !(allowPrivate && local))) {
    throw failure('invalid_url', '公网接口必须使用 HTTPS；本机客户端可以连接局域网或 Tailscale 接口。');
  }
  url.pathname = url.pathname.replace(/\/(?:chat\/completions|messages|models)\/?$/, '').replace(/\/+$/, '');
  const looksLikeMagpiePort = url.port === '3425' || url.port === '13425';
  if ((protocol === 'magpie' || (protocol === 'openai' && looksLikeMagpiePort)) && (!url.pathname || url.pathname === '/')) {
    url.pathname = '/v1';
  }
  const baseUrl = url.toString().replace(/\/+$/, '');
  return { baseUrl, url, host, local, loopback: isLoopbackHost(host) };
}

function normalizeConfig(input, previous, allowPrivate = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure('invalid_config', '请填写模型接口配置。');
  const protocol = input.protocol || 'openai';
  if (!SUPPORTED_PROTOCOLS.includes(protocol)) throw failure('invalid_protocol', '不支持这种接口格式。');
  const { baseUrl } = normalizeBaseUrl(input.baseUrl, protocol, allowPrivate);
  const model = String(input.model || '').trim();
  if (!model || model.length > 200 || /[\r\n\x00-\x1f]/.test(model)) throw failure('invalid_model', '请填写有效的模型名称。');
  let apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (!apiKey && !input.clearKey && previous) {
    let prevBase = previous.baseUrl;
    try { prevBase = normalizeBaseUrl(previous.baseUrl, protocol, true).baseUrl; } catch {}
    const compatibleProto = previous.protocol === protocol
      || (['openai', 'magpie'].includes(previous.protocol) && ['openai', 'magpie'].includes(protocol));
    if (prevBase === baseUrl && compatibleProto && previous.apiKey) {
      apiKey = previous.apiKey;
    }
  }
  if (protocol === 'magpie') {
    if (apiKey && (apiKey.length > 4096 || /[^\x21-\x7e]/.test(apiKey))) {
      throw failure('invalid_api_key', 'Magpie Gateway Key 格式不正确。');
    }
  } else if (!apiKey || apiKey.length > 4096 || /[^\x21-\x7e]/.test(apiKey)) {
    throw failure('key_required', '请填写 API Key；更换接口地址或格式时需要重新填写。');
  }
  return { baseUrl, protocol, model, apiKey };
}

// Keys are separate from user_state, browser caches and user-data exports.
// Bind authenticated ciphertext to the account ID so swapping rows fails closed.
function createAccountCipher(dataDir, modelKey) {
  function key(create) {
    if (modelKey) return modelKey;
    const file = path.join(dataDir, 'model-key.bin');
    if (create && !fs.existsSync(file)) {
      try { fs.writeFileSync(file, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    const value = fs.readFileSync(file);
    if (value.length !== 32) throw failure('key_unavailable', '模型密钥无法读取，请重新绑定。', 503);
    return value;
  }
  function encrypt(scope, plaintext) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key(true), iv);
    cipher.setAAD(Buffer.from(String(scope)));
    const encrypted = Buffer.concat([cipher.update(String(plaintext || ''), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
  }
  function decrypt(scope, value) {
    try {
      const blob = Buffer.from(value, 'base64');
      const cipher = crypto.createDecipheriv('aes-256-gcm', key(false), blob.subarray(0, 12));
      cipher.setAAD(Buffer.from(String(scope)));
      cipher.setAuthTag(blob.subarray(12, 28));
      return Buffer.concat([cipher.update(blob.subarray(28)), cipher.final()]).toString('utf8');
    } catch { throw failure('key_unavailable', '密钥无法读取，请重新绑定。', 503); }
  }
  return { encrypt, decrypt };
}

function createModelStore(db, dataDir, modelKey) {
  const cipher = createAccountCipher(dataDir, modelKey);
  function row(userId) { return db.prepare('SELECT * FROM user_models WHERE user_id=?').get(userId); }
  function summary(userId) {
    const value = row(userId);
    if (!value) return { configured: false, baseUrl: '', protocol: 'openai', model: '', hasKey: false };
    let hasKey = false;
    try { hasKey = Boolean(cipher.decrypt(userId, value.key_cipher)); } catch { hasKey = true; }
    return {
      configured: true,
      baseUrl: value.base_url,
      protocol: value.protocol,
      model: value.model,
      hasKey,
      updatedAt: value.updated_at,
    };
  }
  function get(userId) {
    const value = row(userId);
    if (!value) throw failure('model_not_configured', '请先在「模型接口」中为当前账号绑定模型或连接 Magpie。', 409);
    const apiKey = cipher.decrypt(userId, value.key_cipher);
    return { baseUrl: value.base_url, protocol: value.protocol, model: value.model, apiKey };
  }
  function save(userId, config) {
    const value = cipher.encrypt(userId, config.apiKey || '');
    db.prepare(`INSERT INTO user_models (user_id,base_url,protocol,model,key_cipher,updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET base_url=excluded.base_url,protocol=excluded.protocol,
      model=excluded.model,key_cipher=excluded.key_cipher,updated_at=excluded.updated_at`)
      .run(userId, config.baseUrl, config.protocol, config.model, value, Date.now());
    return summary(userId);
  }
  return { get, save, summary, remove: userId => db.prepare('DELETE FROM user_models WHERE user_id=?').run(userId) };
}

function sanitizeProviderDetail(raw, apiKey = '') {
  let s = String(raw || '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (apiKey && apiKey.length >= 4) {
    s = s.split(apiKey).join('[已隐藏密钥]');
  }
  s = s
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [已隐藏密钥]')
    .replace(/\b(?:sk|mgp|pk|rk|ak)-[A-Za-z0-9_-]{8,}\b/gi, '[已隐藏密钥]');
  if (s.length > 360) s = s.slice(0, 357) + '…';
  return s;
}

function extractRawErrorMessage(rawBody) {
  const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  if (!text.trim()) return '';
  try {
    const parsed = JSON.parse(text);
    const msg = (parsed && typeof parsed.error === 'object' && parsed.error && parsed.error.message)
      || (parsed && typeof parsed.error === 'string' ? parsed.error : '')
      || (parsed && typeof parsed.message === 'string' ? parsed.message : '');
    return typeof msg === 'string' ? msg.trim() : '';
  } catch {
    if (/\bmagpie\b|\bMAGPIE_ALLOW_IPS\b/i.test(text)) return text.trim();
    return '';
  }
}

function providerError(status, rawBody = '', context = {}) {
  const errors = {
    401: ['invalid_api_key', 'API Key 无效或已过期，请重新填写。'],
    402: ['insufficient_balance', '模型账户余额不足，请在服务商处检查余额。'],
    403: ['provider_forbidden', '模型服务拒绝访问：账号受限或没有该模型权限，请联系服务商或更换接口。'],
    404: ['model_not_found', '接口地址或模型名称不存在，请检查配置。'],
    429: ['rate_limited', '模型请求受到限流，请稍后再试。'],
  };
  const extracted = extractRawErrorMessage(rawBody);
  const isMagpie = context?.protocol === 'magpie' || /\bmagpie\b|\bMAGPIE_ALLOW_IPS\b/i.test(extracted);
  if (isMagpie && extracted) {
    const clean = sanitizeProviderDetail(extracted, context?.apiKey || '');
    if (clean) {
      if (/allow\s*list|MAGPIE_ALLOW_IPS/i.test(clean)) {
        return failure(
          'magpie_ip_blocked',
          `Magpie IP 白名单拦截：${clean}（跨设备访问请填写 Magpie 的 lanKey / Caller Key，或在运行 Magpie 的电脑将当前设备 IP 加入 MAGPIE_ALLOW_IPS）`,
          502
        );
      }
      if ((status === 401 || status === 403) && /key|token|auth|bearer|secret|credential|gateway/i.test(clean)) {
        return failure(
          'invalid_api_key',
          `Magpie 网关密钥未通过验证：${clean}（本机 127.0.0.1 可留空免 Key；局域网 / Tailscale 访问请填写 Magpie 的 lanKey）`,
          502
        );
      }
      if (status === 404 || /knows no model/i.test(clean)) {
        return failure('model_not_found', `Magpie 未找到该模型或路径：${clean}`, 502);
      }
      const [fallbackCode] = errors[status] || ['provider_error'];
      return failure(fallbackCode, `Magpie 返回 HTTP ${status}：${clean}`, 502);
    }
  }
  const [code, message] = errors[status] || ['provider_error', `模型服务返回 HTTP ${status}，请检查接口配置或稍后再试。`];
  return failure(code, message, 502);
}

async function resolveProviderAddress(hostname, allowPrivate) {
  const addresses = net.isIP(hostname) ? [{ address: hostname, family: net.isIP(hostname) }] : await dns.lookup(hostname, { all: true });
  if (!addresses.length || (!allowPrivate && addresses.some(a => privateAddress(a.address)))) throw failure('private_endpoint', '云端接口不能访问私有网络地址。');
  return addresses[0];
}

function sortMagpieModelItems(items) {
  const rank = (id) => {
    const idx = PREFERRED_AUTO_MODELS.indexOf(id);
    if (idx !== -1) return idx;
    if (id.startsWith('auto/')) return 100;
    return 1000;
  };
  return [...items].sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
}

function requestJson(target, { method = 'GET', headers = {}, body = null, selected, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    let req, settled = false;
    const timer = setTimeout(() => {
      const err = failure('model_timeout', '模型响应超时，请检查地址、Tailscale / 局域网连通性或稍后重试。', 504);
      req?.destroy(err);
      done(err);
    }, timeoutMs);
    const done = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      error ? reject(error) : resolve(value);
    };
    const finalHeaders = { ...headers };
    if (body !== null) finalHeaders['Content-Length'] = Buffer.byteLength(body);
    req = (target.protocol === 'https:' ? https : http).request(target, {
      method,
      headers: finalHeaders,
      ...(selected ? { lookup: (_host, options, cb) => cb(null, options.all ? [selected] : selected.address, selected.family) } : {}),
    }, res => {
      const chunks = [];
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 1024 * 1024) req.destroy(failure('invalid_response', '模型返回内容过大。', 502));
        else chunks.push(chunk);
      });
      res.on('error', () => done(failure('model_network', '模型连接中断，请重试。', 502)));
      res.on('end', () => done(null, { status: res.statusCode || 0, raw: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', error => done(error.status ? error : failure('model_network', '无法连接模型接口，请检查地址、网络和服务是否在线。', 502)));
    if (body !== null) req.end(body);
    else req.end();
  });
}

async function listModels(input, { allowPrivate = false, timeoutMs = 8000 } = {}) {
  if (!input || typeof input !== 'object') throw failure('invalid_config', '请先填写接口地址。');
  const protocol = SUPPORTED_PROTOCOLS.includes(input.protocol) ? input.protocol : 'magpie';
  if (protocol === 'anthropic') throw failure('invalid_protocol', 'Anthropic 接口不支持 /v1/models 列表拉取，请直接填写模型名称。');
  const normalized = normalizeBaseUrl(input.baseUrl, protocol, allowPrivate);
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (apiKey && (apiKey.length > 4096 || /[^\x21-\x7e]/.test(apiKey))) {
    throw failure('invalid_api_key', 'API Key 格式不正确。');
  }
  const selected = await resolveProviderAddress(normalized.host, allowPrivate);
  const headers = apiKey ? { Authorization: 'Bearer ' + apiKey } : {};
  let resolvedBaseUrl = normalized.baseUrl;
  let resp = await requestJson(new URL(resolvedBaseUrl + '/models'), { method: 'GET', headers, selected, timeoutMs });
  if (resp.status === 404 && !/\/v\d+$/i.test(resolvedBaseUrl)) {
    const v1Base = resolvedBaseUrl + '/v1';
    const retry = await requestJson(new URL(v1Base + '/models'), { method: 'GET', headers, selected, timeoutMs });
    if (retry.status === 200 || /\bmagpie\b/i.test(retry.raw)) {
      resolvedBaseUrl = v1Base;
      resp = retry;
    }
  }
  if (resp.status !== 200) {
    throw providerError(resp.status, resp.raw, { protocol, apiKey });
  }
  let parsed;
  try { parsed = JSON.parse(resp.raw); } catch {
    throw failure('invalid_response', '接口未返回有效的 JSON 模型列表，请检查接口地址。', 502);
  }
  const list = Array.isArray(parsed?.data) ? parsed.data : (Array.isArray(parsed?.models) ? parsed.models : []);
  const seen = new Set();
  const rawItems = [];
  for (const m of list) {
    const id = typeof m === 'string' ? m.trim() : String(m?.id || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = (typeof m === 'object' && m && String(m.magpie_label || m.display_name || '').trim()) || id;
    rawItems.push({ id, label });
  }
  if (!rawItems.length) {
    throw failure('invalid_response', '该接口返回的模型列表为空，请检查 Magpie 是否已添加上游服务。', 502);
  }
  const items = sortMagpieModelItems(rawItems);
  const models = items.map(x => x.id);
  const preferredModel = PREFERRED_AUTO_MODELS.find(id => models.includes(id))
    || models.find(id => id.startsWith('auto/'))
    || models[0];
  return { baseUrl: resolvedBaseUrl, models, items, preferredModel };
}

function readNativeMagpieCredentials() {
  const magpieHome = process.env.WORDPAPER_MAGPIE_HOME !== undefined
    ? String(process.env.WORDPAPER_MAGPIE_HOME || '').trim()
    : path.join(os.homedir(), '.config', 'magpie');
  if (!magpieHome) return { hasConfig: false, apiKey: '', preferredHints: [] };
  let hasConfig = false;
  let apiKey = '';
  const preferredHints = [];
  const settingsPath = path.join(magpieHome, 'settings.json');
  try {
    if (fs.existsSync(settingsPath)) {
      hasConfig = true;
      const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      if (typeof settings?.lanKey === 'string' && settings.lanKey.trim()) {
        apiKey = settings.lanKey.trim();
      }
      if (settings?.visible && typeof settings.visible === 'object') {
        for (const arr of Object.values(settings.visible)) {
          if (!Array.isArray(arr)) continue;
          for (const raw of arr) {
            const s = String(raw || '').trim();
            if (s.startsWith('auto/')) preferredHints.push(s);
            else if (s.startsWith('auto-')) preferredHints.push('auto/' + s.slice(5));
          }
        }
      }
    }
  } catch {}
  if (!apiKey) {
    const callerKeysPath = path.join(magpieHome, 'caller-keys.json');
    try {
      if (fs.existsSync(callerKeysPath)) {
        hasConfig = true;
        const arr = JSON.parse(fs.readFileSync(callerKeysPath, 'utf8'));
        if (Array.isArray(arr)) {
          const hit = arr.find(k => k && typeof k.secret === 'string' && k.secret.trim());
          if (hit) apiKey = hit.secret.trim();
        }
      }
    } catch {}
  }
  return { hasConfig, apiKey, preferredHints };
}

function readCompanionMagpieJson() {
  const explicit = process.env.WORDPAPER_COMPANION_MAGPIE_JSON;
  const candidates = explicit !== undefined
    ? (explicit ? [explicit] : [])
    : [
        path.join(os.homedir(), 'Library', 'Application Support', 'WordPaper', 'companion', 'magpie.json'),
        path.join(os.homedir(), '.wordpaper', 'companion', 'magpie.json'),
      ];
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p)) continue;
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      const rawUrl = String(j.baseUrl || j.url || '').trim();
      if (!rawUrl) continue;
      const protocol = j.protocol === 'anthropic' ? 'anthropic' : 'magpie';
      const { baseUrl } = normalizeBaseUrl(rawUrl, protocol, true);
      const apiKey = String(j.apiKey || j.key || '').trim();
      const model = String(j.model || '').trim();
      const fallbackModels = Array.isArray(j.fallbackModels) ? j.fallbackModels.map(String).filter(Boolean) : [];
      return {
        source: 'companion-json',
        path: p,
        baseUrl,
        apiKey,
        model: model || fallbackModels[0] || 'auto/deepseek-v4.1-flash',
        fallbackModels,
        protocol,
      };
    } catch {}
  }
  return null;
}

async function discoverLocalMagpie({ probeTimeoutMs = 1500 } = {}) {
  const port = String(process.env.WORDPAPER_MAGPIE_PORT || '3425').trim() || '3425';
  const defaultBaseUrl = String(process.env.WORDPAPER_MAGPIE_URL || `http://127.0.0.1:${port}/v1`).trim();
  const companionCfg = readCompanionMagpieJson();
  if (companionCfg) {
    try {
      const listed = await listModels(
        { baseUrl: companionCfg.baseUrl, protocol: companionCfg.protocol === 'anthropic' ? 'magpie' : companionCfg.protocol, apiKey: companionCfg.apiKey },
        { allowPrivate: true, timeoutMs: probeTimeoutMs }
      );
      const preferred = listed.models.includes(companionCfg.model)
        ? companionCfg.model
        : ((companionCfg.fallbackModels || []).find(m => listed.models.includes(m)) || listed.preferredModel || companionCfg.model);
      return {
        available: true,
        source: companionCfg.source,
        path: companionCfg.path,
        baseUrl: listed.baseUrl,
        apiKey: companionCfg.apiKey,
        protocol: companionCfg.protocol,
        model: preferred,
        fallbackModels: companionCfg.fallbackModels,
        models: listed.models,
        items: listed.items,
        hasNativeConfig: true,
        defaultBaseUrl,
      };
    } catch {
      return {
        available: true,
        source: companionCfg.source,
        path: companionCfg.path,
        baseUrl: companionCfg.baseUrl,
        apiKey: companionCfg.apiKey,
        protocol: companionCfg.protocol,
        model: companionCfg.model,
        fallbackModels: companionCfg.fallbackModels,
        models: [companionCfg.model, ...(companionCfg.fallbackModels || [])].filter((v, i, a) => v && a.indexOf(v) === i),
        items: [],
        hasNativeConfig: true,
        defaultBaseUrl,
      };
    }
  }

  const creds = readNativeMagpieCredentials();
  const keysToTry = creds.apiKey ? [creds.apiKey, ''] : [''];
  for (const candidateKey of keysToTry) {
    try {
      const listed = await listModels(
        { baseUrl: defaultBaseUrl, protocol: 'magpie', apiKey: candidateKey },
        { allowPrivate: true, timeoutMs: probeTimeoutMs }
      );
      const hinted = creds.preferredHints.find(h => listed.models.includes(h));
      const model = hinted || listed.preferredModel;
      return {
        available: true,
        source: 'native-magpie',
        path: '',
        baseUrl: listed.baseUrl,
        apiKey: candidateKey,
        protocol: 'magpie',
        model,
        fallbackModels: listed.models.filter(m => m.startsWith('auto/')).slice(0, 6),
        models: listed.models,
        items: listed.items,
        hasNativeConfig: creds.hasConfig,
        defaultBaseUrl: listed.baseUrl,
      };
    } catch {}
  }

  return {
    available: false,
    source: 'none',
    path: '',
    baseUrl: defaultBaseUrl,
    apiKey: creds.apiKey,
    protocol: 'magpie',
    model: 'auto/deepseek-v4.1-flash',
    fallbackModels: [],
    models: [],
    items: [],
    hasNativeConfig: creds.hasConfig,
    lanKeyAvailable: Boolean(creds.apiKey),
    defaultBaseUrl,
  };
}

async function complete(config, messages, { allowPrivate = false, maxTokens = 1000, timeoutMs = 45000 } = {}) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 20 || messages.some(m => !m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string')
    || messages.reduce((n, m) => n + m.content.length, 0) > 16000) throw failure('invalid_messages', '对话内容过长或格式不正确。');
  const checked = normalizeConfig(config, null, allowPrivate);
  const target = new URL(checked.baseUrl + (checked.protocol === 'anthropic' ? '/messages' : '/chat/completions'));
  const hostname = target.hostname.replace(/^\[|\]$/g, '');
  const budget = Math.max(1, Math.min(4096, Number(maxTokens) || 1000));
  const body = JSON.stringify(checked.protocol === 'anthropic' ? {
    model: checked.model, max_tokens: budget,
    cache_control: { type: 'ephemeral' },
    system: messages.filter(m => m.role === 'system').map(m => m.content).join('\n'),
    messages: messages.filter(m => m.role !== 'system'),
  } : {
    model: checked.model, messages, max_tokens: budget, stream: false,
    // Short grading/probe responses must not spend their output budget on reasoning.
    ...(/deepseek-(?:flash|v4)/i.test(checked.model) ? { thinking: { type: 'disabled' } } : {}),
  });
  // Resolve once and pin the address to prevent public-server SSRF / DNS rebinding.
  const selected = await resolveProviderAddress(hostname, allowPrivate);
  const auth = checked.protocol === 'anthropic'
    ? { 'x-api-key': checked.apiKey, 'anthropic-version': '2023-06-01' }
    : (checked.apiKey ? { Authorization: 'Bearer ' + checked.apiKey } : {});
  const resp = await requestJson(target, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body,
    selected,
    timeoutMs,
  });
  if (resp.status !== 200) {
    throw providerError(resp.status, resp.raw, { protocol: checked.protocol, apiKey: checked.apiKey });
  }
  try {
    const value = JSON.parse(resp.raw);
    const text = checked.protocol === 'anthropic'
      ? (value.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n')
      : value.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw new Error('empty');
    return { text: text.trim(), model: checked.model };
  } catch {
    throw failure('invalid_response', '模型没有返回有效内容，请检查模型名称或重试。', 502);
  }
}

module.exports = {
  SUPPORTED_PROTOCOLS,
  resolveProviderAddress,
  createAccountCipher,
  providerError,
  sanitizeProviderDetail,
  createModelStore,
  normalizeBaseUrl,
  normalizeConfig,
  listModels,
  readNativeMagpieCredentials,
  discoverLocalMagpie,
  complete,
  failure,
  privateAddress,
  isLocalEndpoint,
  isLoopbackEndpoint,
};
