/* pet-studio.js — Phase 2.3: Custom Pet Studio (inspired by Codex pets).
 * Supports custom character spritesheet/single-avatar import, pet-pack JSON import/export,
 * editable action combos with live desktop preview, and full pet behavior/dialogue settings. */
(function () {
  'use strict';

  const $ = (s, r) => (r || document).querySelector(s);
  function csrfHeaders(extra) {
    const h = Object.assign({}, extra || {});
    try {
      const tok = window.Store && window.Store.csrfToken && window.Store.csrfToken();
      if (tok) h['X-CSRF-Token'] = tok;
    } catch {}
    return h;
  }
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  let studioData = null;
  let activeTab = 'packs'; // 'packs' | 'combos' | 'behavior'
  let pendingUploadB64 = '';
  let toastFn = (m) => console.log('[pet-studio]', m);

  const EFFECT_LABELS = {
    none: '无附加特效',
    bounce: '弹跳',
    sparkle: '撒星星光环',
    shake: '委屈抖动',
    cloud: '委屈小乌云',
    steam: '生气冒蒸汽',
  };

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  async function loadStudio() {
    const res = await fetch('pet-studio.json', { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || '桌面伴侣未运行，请先启用小词灵');
    studioData = data;
    renderAll();
  }

  function setTab(tab) {
    activeTab = tab;
    $$('#pet-studio-tabs .channel-tab').forEach(b => {
      const on = b.dataset.petTab === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
    ['packs', 'combos', 'behavior'].forEach(t => {
      const el = $(`#pet-studio-pane-${t}`);
      if (el) el.hidden = t !== tab;
    });
  }

  function renderAll() {
    if (!studioData) return;
    renderPacks();
    renderCombos();
    renderBehavior();
  }

  /* ---------------- Tab 1: Character Packs ---------------- */
  function renderPacks() {
    const grid = $('#pet-pack-grid');
    if (!grid || !studioData) return;
    grid.innerHTML = '';
    const activeId = studioData.studio.activePackId || 'patrick';
    (studioData.packs || []).forEach(pack => {
      const card = document.createElement('div');
      card.className = 'pet-pack-card' + (pack.id === activeId ? ' on' : '');
      const thumb = document.createElement('div');
      thumb.className = 'pet-pack-thumb';
      const canvas = document.createElement('canvas');
      canvas.width = 76; canvas.height = 76;
      const img = new Image();
      img.onload = () => {
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, 76, 76);
        const cols = Math.max(1, Number(pack.cols) || 1);
        const rows = Math.max(1, Number(pack.rows) || 1);
        const sw = img.naturalWidth / cols;
        const sh = img.naturalHeight / rows;
        const scale = Math.min(70 / sw, 70 / sh);
        const dw = sw * scale, dh = sh * scale;
        ctx.drawImage(img, 0, 0, sw, sh, (76 - dw) / 2, (76 - dh) / 2, dw, dh);
      };
      img.src = pack.previewUrl;
      thumb.appendChild(canvas);

      const info = document.createElement('div');
      info.className = 'pet-pack-info';
      info.innerHTML = `
        <strong>${escapeHtml(pack.name)}</strong>
        <span>${pack.cols}×${pack.rows} 精灵 · ${escapeHtml(pack.author || '')}</span>
      `;
      const actions = document.createElement('div');
      actions.className = 'pet-pack-actions';

      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = pack.id === activeId ? 'btn small primary' : 'btn small soft';
      useBtn.textContent = pack.id === activeId ? '✓ 使用中' : '切换';
      useBtn.disabled = pack.id === activeId;
      useBtn.addEventListener('click', async () => {
        await saveStudioPatch({ activePackId: pack.id });
        toastFn(`已切换桌面宠物为「${pack.name}」`);
      });

      const expBtn = document.createElement('button');
      expBtn.type = 'button'; expBtn.className = 'btn small ghost'; expBtn.textContent = '导出';
      expBtn.title = '导出完整宠物包 JSON（含形象、动作组合与台词）';
      expBtn.addEventListener('click', () => exportPack(pack.id, pack.name));

      actions.append(useBtn, expBtn);
      if (!pack.builtIn) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button'; delBtn.className = 'rem-del'; delBtn.textContent = '×'; delBtn.title = '删除自定义形象';
        delBtn.addEventListener('click', async () => {
          const r = await fetch(`pet-studio-pack.php?action=delete&id=${encodeURIComponent(pack.id)}`, { method: 'POST', headers: csrfHeaders() });
          const j = await r.json().catch(() => ({}));
          if (!r.ok || !j.ok) return toastFn(j.error || '删除失败');
          await loadStudio();
          toastFn(`已删除「${pack.name}」`);
        });
        actions.appendChild(delBtn);
      }
      card.append(thumb, info, actions);
      grid.appendChild(card);
    });
  }

  async function exportPack(id, name) {
    try {
      const r = await fetch(`pet-pack-export.json?id=${encodeURIComponent(id)}`, { cache: 'no-store' });
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `wordpaper-pet-${(name || id).replace(/[^\w\u4e00-\u9fff-]+/g, '_')}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toastFn('宠物包 JSON 已导出，可直接分享或重新导入');
    } catch {
      toastFn('导出失败');
    }
  }

  /* ---------------- Tab 2: Action Combos ---------------- */
  function renderCombos() {
    const list = $('#pet-combo-list');
    if (!list || !studioData) return;
    list.innerHTML = '';
    const combos = studioData.studio.actionCombos || {};
    const frameKeys = studioData.frameKeys || ['idle0', 'wave0', 'wave1', 'happy0', 'happy1', 'sad0', 'sad1', 'think0', 'angry0'];

    Object.entries(combos).forEach(([id, combo]) => {
      const row = document.createElement('div');
      row.className = 'pet-combo-card';
      row.dataset.comboId = id;
      row.innerHTML = `
        <div class="pet-combo-head">
          <strong>${escapeHtml(combo.label || id)}</strong>
          <button type="button" class="btn small soft pet-combo-test">▶ 桌面试播</button>
        </div>
        <div class="pet-combo-fields">
          <label class="media-mini-field" style="grid-column:1 / -1">
            <span>动作帧序列（逗号分隔，可选：${frameKeys.slice(0, 10).join(', ')}…）</span>
            <input type="text" class="pet-combo-frames" value="${escapeHtml((combo.frames || []).join(', '))}">
          </label>
          <label class="media-mini-field">
            <span>帧间隔 (ms)</span>
            <input type="number" class="pet-combo-ms" min="60" max="1200" step="20" value="${Number(combo.intervalMs) || 180}">
          </label>
          <label class="media-mini-field">
            <span>联动特效</span>
            <select class="pet-combo-fx">
              ${Object.entries(EFFECT_LABELS).map(([k, v]) => `<option value="${k}"${combo.effect === k ? ' selected' : ''}>${v}</option>`).join('')}
            </select>
          </label>
        </div>
      `;
      $('.pet-combo-test', row).addEventListener('click', async () => {
        const current = collectSingleCombo(row, combo.label || id);
        await fetch('pet-studio-test.php', {
          method: 'POST',
          headers: csrfHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ comboId: id, combo: current }),
        });
        toastFn(`已让桌面宠物试播「${combo.label || id}」`);
      });
      list.appendChild(row);
    });
  }

  function collectSingleCombo(cardEl, label) {
    const frames = ($('.pet-combo-frames', cardEl)?.value || '')
      .split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
    return {
      label,
      frames: frames.length ? frames : ['idle0'],
      intervalMs: Number($('.pet-combo-ms', cardEl)?.value) || 180,
      effect: $('.pet-combo-fx', cardEl)?.value || 'none',
    };
  }

  function collectAllCombos() {
    const out = {};
    $$('#pet-combo-list .pet-combo-card').forEach(card => {
      const id = card.dataset.comboId;
      const label = $('strong', card)?.textContent || id;
      out[id] = collectSingleCombo(card, label);
    });
    return out;
  }

  /* ---------------- Tab 3: Behavior & Dialogue ---------------- */
  function renderBehavior() {
    if (!studioData) return;
    const b = studioData.behavior || {};
    const st = studioData.studio || {};
    const sz = $('#inp-pet-size');
    if (sz) { sz.value = b.petSize || 190; $('#val-pet-size').textContent = `${sz.value}px`; }
    const roam = $('#chk-pet-roam'); if (roam) roam.checked = b.petRoam !== false;
    const rInt = $('#inp-pet-roam-int'); if (rInt) rInt.value = b.petRoamInterval || 11;
    const quiz = $('#chk-pet-quiz-auto'); if (quiz) quiz.checked = b.quizAutoStart !== false;
    const qInt = $('#inp-pet-quiz-min'); if (qInt) qInt.value = Math.max(1, Math.round((b.quizIntervalSec || 300) / 60));
    const sadM = $('#inp-pet-sad-min'); if (sadM) sadM.value = st.idleSadMinutes || 5;
    const angM = $('#inp-pet-angry-min'); if (angM) angM.value = st.idleAngryMinutes || 15;
    const sadL = $('#txt-pet-sad-lines'); if (sadL) sadL.value = (st.sadLines || []).join('\n');
    const angL = $('#txt-pet-angry-lines'); if (angL) angL.value = (st.angryLines || []).join('\n');
  }

  async function saveStudioPatch(patch) {
    const res = await fetch('pet-studio-settings.php', {
      method: 'POST',
      headers: csrfHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(patch),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.ok) throw new Error(j.error || '保存失败');
    await loadStudio();
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(new Error('文件读取失败'));
      r.readAsDataURL(file);
    });
  }

  function bindEvents() {
    $$('#pet-studio-tabs .channel-tab').forEach(b => {
      b.addEventListener('click', () => setTab(b.dataset.petTab));
    });
    const closePetStudio = () => {
      const m = $('#pet-studio-modal');
      if (window.ModalManager) window.ModalManager.close(m);
      else if (m) m.hidden = true;
    };
    $('#btn-close-pet-studio')?.addEventListener('click', closePetStudio);
    if (window.ModalManager) window.ModalManager.register('#pet-studio-modal');

    // Custom image upload preview
    $('#file-pet-image')?.addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        pendingUploadB64 = await readFileAsDataUrl(f);
        const nameInp = $('#inp-pet-pack-name');
        if (nameInp && !nameInp.value.trim()) nameInp.value = f.name.replace(/\.[^.]+$/, '');
        const prev = $('#pet-upload-preview');
        if (prev) { prev.src = pendingUploadB64; prev.hidden = false; }
        toastFn(`已加载形象图「${f.name}」，设置好行列数后点导入即可`);
      } catch (err) { toastFn(err.message); }
    });

    $('#btn-pet-import-image')?.addEventListener('click', async () => {
      if (!pendingUploadB64) return toastFn('请先选择一张 PNG / JPG / WebP 形象图或精灵表');
      const btn = $('#btn-pet-import-image');
      btn.disabled = true; btn.textContent = '导入中…';
      try {
        const res = await fetch('pet-studio-pack.php', {
          method: 'POST',
          headers: csrfHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            name: $('#inp-pet-pack-name')?.value?.trim() || '自定义桌宠',
            cols: Number($('#inp-pet-cols')?.value) || 1,
            rows: Number($('#inp-pet-rows')?.value) || 1,
            sheetBase64: pendingUploadB64,
          }),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j.ok) throw new Error(j.error || '导入失败');
        pendingUploadB64 = '';
        if ($('#inp-pet-pack-name')) $('#inp-pet-pack-name').value = '';
        if ($('#pet-upload-preview')) $('#pet-upload-preview').hidden = true;
        await loadStudio();
        toastFn(`已导入并启用新桌宠「${j.pack.name}」✓`);
      } catch (err) {
        toastFn(err.message || '导入失败');
      } finally {
        btn.disabled = false; btn.textContent = '导入并启用形象';
      }
    });

    // Import full pet pack JSON
    $('#file-pet-pack-json')?.addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        if (parsed.sheetBase64) {
          const res = await fetch('pet-studio-pack.php', {
            method: 'POST',
            headers: csrfHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(parsed),
          });
          const j = await res.json().catch(() => ({}));
          if (!res.ok || !j.ok) throw new Error(j.error || '宠物包导入失败');
          await loadStudio();
          toastFn(`已导入完整宠物包「${j.pack.name}」并自动切换 ✓`);
        } else if (parsed.actionCombos) {
          await saveStudioPatch({
            actionCombos: parsed.actionCombos,
            sadLines: parsed.sadLines,
            angryLines: parsed.angryLines,
          });
          toastFn('已导入动作组合与台词配置 ✓');
        } else {
          throw new Error('JSON 中缺少 sheetBase64 或 actionCombos');
        }
      } catch (err) {
        toastFn(err.message || 'JSON 解析失败');
      }
    });

    // Save / Export / Reset action combos
    $('#btn-pet-combos-save')?.addEventListener('click', async () => {
      try {
        await saveStudioPatch({ actionCombos: collectAllCombos() });
        toastFn('动作组合已保存并热同步到桌面宠物 ✓');
      } catch (err) { toastFn(err.message); }
    });
    $('#btn-pet-combos-reset')?.addEventListener('click', async () => {
      try {
        await saveStudioPatch({ resetCombos: true });
        toastFn('已恢复默认动作组合');
      } catch (err) { toastFn(err.message); }
    });
    $('#btn-pet-combos-export')?.addEventListener('click', () => {
      const payload = { format: 'wordpaper-pet-combos-v1', actionCombos: collectAllCombos() };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'wordpaper-pet-combos.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toastFn('动作组合 JSON 已导出');
    });

    // Behavior & dialogue save
    $('#inp-pet-size')?.addEventListener('input', e => {
      $('#val-pet-size').textContent = `${e.target.value}px`;
    });
    $('#btn-pet-behavior-save')?.addEventListener('click', async () => {
      try {
        const sadLines = ($('#txt-pet-sad-lines')?.value || '').split('\n').map(s => s.trim()).filter(Boolean);
        const angryLines = ($('#txt-pet-angry-lines')?.value || '').split('\n').map(s => s.trim()).filter(Boolean);
        await saveStudioPatch({
          petSize: Number($('#inp-pet-size')?.value) || 190,
          petRoam: Boolean($('#chk-pet-roam')?.checked),
          petRoamInterval: Number($('#inp-pet-roam-int')?.value) || 11,
          quizAutoStart: Boolean($('#chk-pet-quiz-auto')?.checked),
          quizIntervalSec: Math.max(1, Number($('#inp-pet-quiz-min')?.value) || 5) * 60,
          idleSadMinutes: Number($('#inp-pet-sad-min')?.value) || 5,
          idleAngryMinutes: Number($('#inp-pet-angry-min')?.value) || 15,
          sadLines,
          angryLines,
        });
        toastFn('桌宠设置已保存并立即生效 ✓');
      } catch (err) { toastFn(err.message); }
    });
  }

  async function open() {
    const modal = $('#pet-studio-modal');
    if (!modal) return;
    if (window.ModalManager) window.ModalManager.open(modal);
    else modal.hidden = false;
    setTab(activeTab);
    try {
      await loadStudio();
    } catch (err) {
      toastFn(err.message || '请先启用桌面小词灵');
    }
  }

  function init(opts) {
    if (opts && opts.toast) toastFn = opts.toast;
    bindEvents();
    $('#btn-pet-studio')?.addEventListener('click', open);
  }

  window.PetStudio = { init, open };
})();
