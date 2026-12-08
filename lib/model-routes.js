'use strict';

const ai = require('./ai-model');

function createModelRoutes({ storage, upstream, mirroring, mode, requireSession, requireCsrf, readJson, json }) {
  const busy = new Set();

  async function probeWithLoopbackMagpieFallback(config, allowPrivate) {
    try {
      const result = await ai.complete(config, [{ role: 'user', content: 'Reply with OK only.' }], { allowPrivate, maxTokens: 64 });
      return { config, result };
    } catch (err) {
      if (allowPrivate && config.protocol === 'magpie' && !config.apiKey && ai.isLoopbackEndpoint(config.baseUrl)
        && ['invalid_api_key', 'provider_forbidden', 'magpie_ip_blocked'].includes(err?.code)) {
        const creds = ai.readNativeMagpieCredentials();
        if (creds.apiKey) {
          const withLanKey = { ...config, apiKey: creds.apiKey };
          const result = await ai.complete(withLanKey, [{ role: 'user', content: 'Reply with OK only.' }], { allowPrivate, maxTokens: 64 });
          return { config: withLanKey, result };
        }
      }
      throw err;
    }
  }

  async function resolveModelsList(userId, body, allowPrivate) {
    const protocol = body?.protocol || 'magpie';
    let apiKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : '';
    if (!apiKey && storage.models.summary(userId).configured) {
      try {
        const prev = storage.models.get(userId);
        const targetNorm = ai.normalizeBaseUrl(body?.baseUrl, protocol, allowPrivate).baseUrl;
        const prevNorm = ai.normalizeBaseUrl(prev.baseUrl, protocol, allowPrivate).baseUrl;
        if (prevNorm === targetNorm && prev.apiKey) apiKey = prev.apiKey;
      } catch {}
    }
    try {
      return await ai.listModels({ baseUrl: body?.baseUrl, protocol, apiKey }, { allowPrivate, timeoutMs: 8000 });
    } catch (err) {
      if (allowPrivate && !apiKey && ai.isLoopbackEndpoint(body?.baseUrl)
        && ['invalid_api_key', 'provider_forbidden', 'magpie_ip_blocked'].includes(err?.code)) {
        const creds = ai.readNativeMagpieCredentials();
        if (creds.apiKey) {
          return await ai.listModels({ baseUrl: body?.baseUrl, protocol, apiKey: creds.apiKey }, { allowPrivate, timeoutMs: 8000 });
        }
      }
      throw err;
    }
  }

  return async function handleModel(req, res, pathname) {
    const session = requireSession(req, res);
    if (!session) return;
    const configRoute = pathname === '/api/account/model';
    const allowed = configRoute ? ['GET', 'PUT', 'DELETE'] : ['POST'];
    if (!allowed.includes(req.method)) return json(res, 405, { error: 'Method Not Allowed' });
    if (req.method !== 'GET' && !requireCsrf(req, res, session)) return;
    const userId = session.user.id;
    if (busy.has(userId)) return json(res, 429, { error: '上一个模型请求仍在处理中，请稍候。', code: 'model_busy' });
    busy.add(userId);
    try {
      const body = ['PUT', 'POST'].includes(req.method) ? await readJson(req) : undefined;
      const allowPrivate = mode === 'local';
      const isMirrored = typeof mirroring === 'function' && mirroring();
      if (isMirrored && userId !== upstream.localUserId()) {
        throw ai.failure('account_mismatch', '请重新登录当前同步账号。', 403);
      }

      if (pathname === '/api/account/model/models') {
        const listed = await resolveModelsList(userId, body || {}, allowPrivate);
        return json(res, 200, { ok: true, ...listed });
      }

      const localSummary = storage.models.summary(userId);
      const localConfigured = Boolean(localSummary && localSummary.configured);

      if (isMirrored) {
        if (req.method === 'GET') {
          if (localConfigured) {
            return json(res, 200, { ...localSummary, scope: 'device', mirrored: true, user: session.user });
          }
          const remote = await upstream.modelRequest('GET', pathname);
          if (remote.status === 404) throw ai.failure('upstream_upgrade_required', '主账号服务器尚未支持模型绑定，请先更新主账号服务器。', 409);
          return json(res, remote.status, remote.json ? { ...remote.json, scope: 'account', mirrored: true } : { error: '主账号服务器返回异常。' });
        }

        if (req.method === 'DELETE') {
          if (localConfigured) {
            storage.models.remove(userId);
            try {
              const remote = await upstream.modelRequest('GET', '/api/account/model');
              if (remote.status === 200 && remote.json && remote.json.configured) {
                return json(res, 200, { ...remote.json, scope: 'account', mirrored: true, restoredUpstream: true });
              }
            } catch {}
            return json(res, 200, { configured: false, mirrored: true });
          }
          const remote = await upstream.modelRequest('DELETE', pathname);
          if (remote.status === 404) throw ai.failure('upstream_upgrade_required', '主账号服务器尚未支持模型绑定，请先更新主账号服务器。', 409);
          return json(res, remote.status, remote.json || { error: '主账号服务器返回异常。' });
        }

        if (pathname === '/api/ai/chat') {
          if (localConfigured) {
            const result = await ai.complete(storage.models.get(userId), body?.messages, { allowPrivate: true, maxTokens: body?.maxTokens });
            return json(res, 200, { ok: true, ...result });
          }
          const remote = await upstream.modelRequest('POST', pathname, body);
          if (remote.status === 404) throw ai.failure('upstream_upgrade_required', '主账号服务器尚未支持模型绑定，请先更新主账号服务器。', 409);
          return json(res, remote.status, remote.json || { error: '主账号服务器返回异常。' });
        }

        const hasInput = body && Object.keys(body).length > 0;
        const wantsDeviceLocal = allowPrivate && (hasInput
          ? (body.protocol === 'magpie' || ai.isLocalEndpoint(body.baseUrl))
          : localConfigured);

        if (!wantsDeviceLocal) {
          const remote = await upstream.modelRequest(req.method, pathname, body);
          if (remote.status === 404) throw ai.failure('upstream_upgrade_required', '主账号服务器尚未支持模型绑定，请先更新主账号服务器。', 409);
          if (req.method === 'PUT' && remote.status >= 200 && remote.status < 300 && localConfigured) {
            storage.models.remove(userId);
          }
          return json(res, remote.status, remote.json ? { ...remote.json, scope: 'account', mirrored: true } : { error: '主账号服务器返回异常。' });
        }

        let candidate;
        if (hasInput) {
          const previous = !body.apiKey && localConfigured ? storage.models.get(userId) : null;
          candidate = ai.normalizeConfig(body, previous, true);
        } else {
          candidate = storage.models.get(userId);
        }
        const { config, result } = await probeWithLoopbackMagpieFallback(candidate, true);
        if (req.method === 'PUT') {
          if (!storage.findSession(session.tokenHash)) throw ai.failure('session_expired', '登录已过期，请重新登录。', 401);
          storage.models.save(userId, config);
        }
        return json(res, 200, {
          ok: true,
          ...(req.method === 'PUT' ? storage.models.summary(userId) : {}),
          scope: 'device',
          mirrored: true,
          model: result.model,
          message: req.method === 'PUT'
            ? '连接成功，已绑定到这台 Mac（局域网 / Tailscale / Magpie 接口由本机直接调用）。'
            : '本机直连测试成功。',
        });
      }

      if (req.method === 'GET') return json(res, 200, { ...localSummary, scope: allowPrivate ? 'device' : 'account', user: session.user });
      if (req.method === 'DELETE') {
        storage.models.remove(userId);
        return json(res, 200, { configured: false });
      }
      if (pathname === '/api/ai/chat') {
        const result = await ai.complete(storage.models.get(userId), body?.messages, { allowPrivate, maxTokens: body?.maxTokens });
        return json(res, 200, { ok: true, ...result });
      }
      const hasInput = body && Object.keys(body).length > 0;
      let candidate;
      if (hasInput) {
        const previous = !body.apiKey && localConfigured ? storage.models.get(userId) : null;
        candidate = ai.normalizeConfig(body, previous, allowPrivate);
      } else candidate = storage.models.get(userId);
      const { config, result } = await probeWithLoopbackMagpieFallback(candidate, allowPrivate);
      // A failed probe cannot replace the existing key or endpoint.
      if (req.method === 'PUT') {
        if (!storage.findSession(session.tokenHash)) throw ai.failure('session_expired', '登录已过期，请重新登录。', 401);
        storage.models.save(userId, config);
      }
      return json(res, 200, {
        ok: true,
        ...(req.method === 'PUT' ? storage.models.summary(userId) : {}),
        model: result.model,
        message: req.method === 'PUT' ? '连接成功，已绑定当前账号。' : '连接测试成功。',
      });
    } catch (error) {
      return json(res, error.status || 503, { ok: false, code: error.status ? error.code : 'model_unavailable', error: error.status ? error.message : '模型服务暂时不可用，请稍后重试。' });
    } finally { busy.delete(userId); }
  };
}

module.exports = { createModelRoutes };
