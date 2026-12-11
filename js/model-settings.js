/* Account model settings: secrets only travel in authenticated requests. */
(function () {
  'use strict';
  window.ModelSettings = { init };
  function init() {
    const $ = id => document.getElementById(id);
    if (Store.isLocalMode()) return;
    const dialog = $('model-dialog'), trigger = $('btn-model'), key = $('model-key');
    const protocolSel = $('model-protocol');
    const baseUrlInput = $('model-base-url');
    const modelInput = $('model-name');
    const discoveredSel = $('model-discovered-select');
    const datalist = $('model-name-list');
    const fetchModelsBtn = $('model-fetch-models');
    const presetMagpieBtn = $('model-preset-magpie');
    const keyLabel = $('model-key-label');
    const scopeHint = $('model-scope-hint');
    let busy = false, configured = false, generation = 0;
    let localMagpieHint = null;
    trigger.hidden = false;

    const say = (text, error = false) => {
      $('model-status').textContent = text;
      $('model-status').dataset.error = String(error);
    };

    async function request(method, suffix = '', body) {
      const response = await fetch('/api/account/model' + suffix, {
        method,
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': Store.csrfToken() },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '接口操作失败，请重试。');
      return result;
    }

    function fields() {
      return {
        protocol: protocolSel.value,
        baseUrl: baseUrlInput.value.trim(),
        model: modelInput.value.trim(),
        apiKey: key.value.trim(),
      };
    }

    function syncProtocolUI() {
      const proto = protocolSel.value;
      const isMagpie = proto === 'magpie';
      const isAnthropic = proto === 'anthropic';
      if (baseUrlInput) {
        baseUrlInput.placeholder = isMagpie
          ? 'http://127.0.0.1:3425/v1 或 http://100.x.y.z:3425/v1'
          : (isAnthropic ? 'https://api.anthropic.com/v1' : 'https://api.deepseek.com');
      }
      if (modelInput) {
        modelInput.placeholder = isMagpie
          ? 'auto/deepseek-v4.1-flash（可点「拉取模型」选择）'
          : '服务商提供的模型名称';
      }
      if (keyLabel) {
        keyLabel.textContent = isMagpie ? 'API Key（本机免填；跨设备填 Magpie lanKey）' : 'API Key';
      }
      key.placeholder = configured
        ? (isMagpie ? '已绑定；留空保留原设置' : '已绑定；留空保留原 Key')
        : (isMagpie ? '本机 127.0.0.1 免填；局域网 / Tailscale 填 Magpie lanKey' : '粘贴 API Key');
      if (fetchModelsBtn) fetchModelsBtn.hidden = isAnthropic;
      if (discoveredSel && isAnthropic) discoveredSel.hidden = true;
    }

    function updateScopeHint(data) {
      if (!scopeHint) return;
      if (data && data.mirrored && data.configured && data.scope === 'device') {
        scopeHint.textContent = '当前已登录云端主账号：此 Magpie / 局域网 / Tailscale 接口加密保存在这台 Mac 并由本机直接调用（造句批改、派大星对话、小说与播客字幕翻译均无缝生效）。';
      } else if (data && data.mirrored) {
        scopeHint.textContent = '当前已连接云端主账号：公网模型由主账号服务器统一保管；本机、局域网或 Tailscale Magpie 会自动保存在这台 Mac 直接调用。';
      } else {
        scopeHint.textContent = '本机账号的设置保存在这台 Mac。造句批改、派大星对话、小说与播客双语翻译都会复用此接口。';
      }
    }

    function populateDiscoveredModels(items, models, preferred) {
      const list = Array.isArray(items) && items.length
        ? items
        : (Array.isArray(models) ? models.map(id => ({ id, label: id })) : []);
      if (datalist) {
        datalist.innerHTML = '';
        list.forEach(item => {
          const opt = document.createElement('option');
          opt.value = item.id;
          if (item.label && item.label !== item.id) opt.label = item.label;
          datalist.appendChild(opt);
        });
      }
      if (!discoveredSel) return;
      if (!list.length || protocolSel.value === 'anthropic') {
        discoveredSel.hidden = true;
        discoveredSel.innerHTML = '';
        return;
      }
      discoveredSel.innerHTML = '';
      const cur = modelInput.value.trim();
      const target = list.some(x => x.id === cur)
        ? cur
        : (preferred && list.some(x => x.id === preferred) ? preferred : list[0].id);
      list.forEach(item => {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = item.label && item.label !== item.id
          ? `${item.id}  (${item.label})`
          : item.id;
        if (item.id === target) opt.selected = true;
        discoveredSel.appendChild(opt);
      });
      discoveredSel.hidden = false;
      if (target) modelInput.value = target;
    }

    function render(data) {
      configured = !!data.configured;
      protocolSel.value = ['openai', 'magpie', 'anthropic'].includes(data.protocol) ? data.protocol : 'openai';
      baseUrlInput.value = data.baseUrl || '';
      modelInput.value = data.model || '';
      key.value = '';
      $('model-remove').disabled = !configured;
      syncProtocolUI();
      updateScopeHint(data);
    }

    async function open() {
      if (busy) return;
      const current = ++generation;
      if (window.ModalManager) window.ModalManager.open(dialog); else if (!dialog.open) dialog.showModal();
      if (discoveredSel) discoveredSel.hidden = true;
      say('正在读取当前账号…');
      loadLocalMagpieOptions(current);
      try {
        const data = await request('GET');
        if (generation !== current || !dialog.open) return;
        render(data);
        $('model-identity').textContent = '当前账号：' + (data.user?.username || '已登录账号');
        if (configured) {
          const badge = data.protocol === 'magpie' ? '（Magpie）' : (data.scope === 'device' && data.mirrored ? '（本机直连）' : '');
          say('已绑定 ' + data.model + badge + '，可测试连接或更换接口。');
        } else {
          say('尚未绑定模型。可连接本机 / 局域网 / Tailscale Magpie，或填写服务商 API Key。');
        }
      } catch (error) {
        if (generation === current) say(error.message, true);
      }
    }

    function setControlsDisabled(disabled) {
      dialog.querySelectorAll('input, select, button').forEach(el => {
        if (el.id !== 'btn-close-model') el.disabled = disabled;
      });
      if (!disabled) $('model-remove').disabled = !configured;
    }

    async function run(method, suffix = '') {
      if (busy) return;
      if (method !== 'DELETE' && !$('model-form').reportValidity()) return;
      busy = true;
      const current = generation;
      const body = method === 'DELETE' ? undefined : fields();
      if (method === 'PUT' || method === 'DELETE') key.value = '';
      setControlsDisabled(true);
      say(method === 'DELETE' ? '正在解除绑定…' : '正在验证接口，通常需要几秒钟…');
      try {
        const data = await request(method, suffix, body);
        if (current !== generation) return;
        if (method !== 'POST') render(data);
        if (method === 'DELETE') {
          say(data.restoredUpstream && data.configured
            ? `已解除本机直连覆盖，恢复使用云端主账号模型（${data.model}）。`
            : '已解除模型绑定，学习记录已保留。');
        } else {
          say(data.message || '连接验证成功。');
        }
      } catch (error) {
        if (current === generation) say(error.message, true);
      } finally {
        if (body) body.apiKey = '';
        busy = false;
        setControlsDisabled(false);
      }
    }

    async function fetchRemoteModels() {
      if (busy) return;
      if (!baseUrlInput.value.trim()) {
        baseUrlInput.focus();
        baseUrlInput.reportValidity();
        return;
      }
      busy = true;
      const current = generation;
      const payload = {
        protocol: protocolSel.value === 'anthropic' ? 'magpie' : protocolSel.value,
        baseUrl: baseUrlInput.value.trim(),
        apiKey: key.value.trim(),
      };
      setControlsDisabled(true);
      say('正在从接口拉取 /v1/models 模型列表…');
      try {
        const data = await request('POST', '/models', payload);
        if (current !== generation) return;
        if (data.baseUrl) baseUrlInput.value = data.baseUrl;
        populateDiscoveredModels(data.items, data.models, data.preferredModel);
        say(`已拉取 ${data.models.length} 个模型（优先展示 auto/* 路由模型），选好后点「验证并绑定」即可。`);
      } catch (error) {
        if (current === generation) say(error.message, true);
      } finally {
        payload.apiKey = '';
        busy = false;
        setControlsDisabled(false);
      }
    }

    trigger.addEventListener('click', open);
    protocolSel.addEventListener('change', syncProtocolUI);
    if (discoveredSel) {
      discoveredSel.addEventListener('change', () => {
        if (discoveredSel.value) modelInput.value = discoveredSel.value;
      });
    }
    if (fetchModelsBtn) {
      fetchModelsBtn.addEventListener('click', fetchRemoteModels);
    }

    if (presetMagpieBtn) {
      presetMagpieBtn.addEventListener('click', () => {
        protocolSel.value = 'magpie';
        const curUrl = baseUrlInput.value.trim();
        const isGenericPublic = !curUrl || /^https:\/\/api\.(deepseek|openai|anthropic)\.com\b/i.test(curUrl);
        if (isGenericPublic) {
          baseUrlInput.value = (localMagpieHint && (localMagpieHint.baseUrl || localMagpieHint.defaultBaseUrl)) || 'http://127.0.0.1:3425/v1';
        }
        const curModel = modelInput.value.trim();
        if (!curModel || curModel === 'deepseek-flash') {
          modelInput.value = (localMagpieHint && localMagpieHint.model) || 'auto/deepseek-v4.1-flash';
        }
        syncProtocolUI();
        if (localMagpieHint && localMagpieHint.available && baseUrlInput.value.trim() === localMagpieHint.baseUrl) {
          populateDiscoveredModels(localMagpieHint.items, localMagpieHint.models, localMagpieHint.model);
          say('已检测到本机 Magpie 模型列表，可直接点「验证并绑定」或上方「一键直连本机 Magpie」。');
        } else {
          baseUrlInput.focus();
          say('已切换为 Magpie 原生接口：可填本机 127.0.0.1:3425 或局域网 / Tailscale 地址（如 http://100.x.y.z:3425），再点「拉取模型」。');
        }
      });
    }

    $('model-deepseek').addEventListener('click', () => {
      protocolSel.value = 'openai';
      baseUrlInput.value = 'https://api.deepseek.com';
      modelInput.value = 'deepseek-flash';
      if (discoveredSel) discoveredSel.hidden = true;
      syncProtocolUI();
      key.value = '';
      key.focus();
      say('已填入 DeepSeek 官方地址和模型，请填写该平台的 API Key 后验证绑定。');
    });

    async function loadLocalMagpieOptions(current) {
      const bar = $('model-magpie-bar');
      const sel = $('model-magpie-select');
      if (!bar || !sel) return;
      try {
        const res = await fetch('/api/media/local-magpie', { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (current !== generation || !res.ok) { bar.hidden = true; return; }
        localMagpieHint = data;
        if (!data.available) { bar.hidden = true; return; }
        const models = Array.isArray(data.models) && data.models.length ? data.models : [data.model].filter(Boolean);
        sel.innerHTML = '';
        models.forEach(id => {
          const opt = document.createElement('option');
          opt.value = id;
          opt.textContent = id;
          if (id === data.model) opt.selected = true;
          sel.appendChild(opt);
        });
        bar.hidden = false;
      } catch {
        bar.hidden = true;
      }
    }

    const magpieBtn = $('model-magpie');
    if (magpieBtn) {
      magpieBtn.addEventListener('click', async () => {
        if (busy) return;
        const current = ++generation;
        busy = true;
        const pickedModel = ($('model-magpie-select') && $('model-magpie-select').value) || '';
        setControlsDisabled(true);
        say(`正在直连本机 Magpie${pickedModel ? '（' + pickedModel + '）' : ''}…`);
        try {
          const response = await fetch('/api/media/bind-local-magpie', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': Store.csrfToken() },
            body: JSON.stringify({ model: pickedModel }),
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(data.error || '未能连接本机 Magpie 模型');
          if (current !== generation) return;
          render({
            configured: true,
            protocol: data.protocol || 'magpie',
            baseUrl: data.baseUrl || '',
            model: data.model || pickedModel,
            scope: data.scope || 'device',
            mirrored: Boolean(data.mirrored),
          });
          say(data.message || '已一键直连本机 Magpie 模型 ✓');
        } catch (error) {
          if (current === generation) say(error.message, true);
        } finally {
          busy = false;
          setControlsDisabled(false);
        }
      });
    }

    $('model-form').addEventListener('submit', event => { event.preventDefault(); run('PUT'); });
    $('model-test').addEventListener('click', () => run('POST', '/test'));
    $('model-remove').addEventListener('click', () => run('DELETE'));
    $('btn-close-model').addEventListener('click', () => window.ModalManager ? window.ModalManager.close(dialog) : dialog.close());
    dialog.addEventListener('close', () => { key.value = ''; generation++; trigger.focus(); });
    function route() { if (location.hash === '#model') open(); }
    window.addEventListener('hashchange', route);
    route();
  }
})();
