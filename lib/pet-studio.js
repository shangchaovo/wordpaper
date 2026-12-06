'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_FRAME_MAP = {
  idle0: 0, idle1: 1, blink: 2, lookL: 3, lookR: 4, wave0: 5,
  walkR0: 6, walkL0: 10, wave1: 14, happy0: 15, happy1: 16,
  sad0: 17, sad1: 18, think0: 19, angry0: 20, front0: 21,
};

const DEFAULT_ACTION_COMBOS = {
  onTap: {
    label: '单击互动',
    frames: ['wave0', 'wave1', 'happy0', 'idle0'],
    intervalMs: 140,
    effect: 'bounce',
  },
  onCorrect: {
    label: '答对庆祝',
    frames: ['happy0', 'happy1', 'happy0', 'happy1'],
    intervalMs: 160,
    effect: 'sparkle',
  },
  onWrong: {
    label: '答错委屈',
    frames: ['sad0', 'sad1', 'sad0', 'sad1', 'sad0'],
    intervalMs: 240,
    effect: 'shake',
  },
  onIdleSad: {
    label: '未学习委屈',
    frames: ['sad0', 'sad1', 'sad1', 'sad0'],
    intervalMs: 320,
    effect: 'cloud',
  },
  onIdleAngry: {
    label: '未学习生气',
    frames: ['angry0', 'angry0'],
    intervalMs: 260,
    effect: 'steam',
  },
};

const DEFAULT_LINES = {
  sad: [
    '我都蹲在角落画圈圈了，你还不来看一个词嘛…',
    '委屈巴巴…桌面上还有一只等你背词的派大星呢。',
    '我都走三圈了，你还没背一个词…',
  ],
  angry: [
    '你的单词没动，我的血压在动。',
    '再不背，我就把单词写在裤衩上了！',
  ],
};

/* Parse image width/height from PNG/JPEG/GIF/WebP buffer headers (zero deps). */
function readImageDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return { w: 192, h: 208 };
  // PNG signature
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  // GIF
  if (buf.toString('ascii', 0, 3) === 'GIF') {
    return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
  }
  // JPEG SOF0/SOF2
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xc0 || marker === 0xc2) {
        return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      }
      const segLen = buf.readUInt16BE(i + 2);
      if (!segLen) break;
      i += 2 + segLen;
    }
  }
  return { w: 192, h: 208 };
}

function clampInt(v, min, max, dflt) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : dflt;
}

function buildFrameMap(inputMap, totalFrames) {
  const maxIdx = Math.max(0, totalFrames - 1);
  const src = inputMap && typeof inputMap === 'object' ? inputMap : {};
  const out = {};
  for (const [key, defVal] of Object.entries(DEFAULT_FRAME_MAP)) {
    if (totalFrames === 1) {
      out[key] = 0;
    } else if (Number.isInteger(Number(src[key]))) {
      out[key] = clampInt(src[key], 0, maxIdx, 0);
    } else {
      out[key] = Math.min(defVal, maxIdx);
    }
  }
  return out;
}

function normalizeCombos(input) {
  const src = input && typeof input === 'object' ? input : {};
  const validKeys = new Set(Object.keys(DEFAULT_FRAME_MAP));
  const validEffects = new Set(['none', 'bounce', 'sparkle', 'shake', 'cloud', 'steam']);
  const out = {};
  for (const [id, def] of Object.entries(DEFAULT_ACTION_COMBOS)) {
    const raw = src[id] && typeof src[id] === 'object' ? src[id] : {};
    const frames = Array.isArray(raw.frames) && raw.frames.length
      ? raw.frames.map(String).filter(f => validKeys.has(f)).slice(0, 12)
      : def.frames.slice();
    out[id] = {
      label: def.label,
      frames: frames.length ? frames : def.frames.slice(),
      intervalMs: clampInt(raw.intervalMs, 60, 1200, def.intervalMs),
      effect: validEffects.has(raw.effect) ? raw.effect : def.effect,
    };
  }
  return out;
}

function normalizeLines(arr, fallback) {
  if (!Array.isArray(arr)) return fallback.slice();
  const clean = arr.map(s => String(s || '').trim().slice(0, 80)).filter(Boolean).slice(0, 12);
  return clean.length ? clean : fallback.slice();
}

function createPetStudio(runtimeRoot, builtInAssets) {
  const packsDir = path.join(runtimeRoot, 'pet-packs');
  const statePath = path.join(packsDir, 'studio.json');
  fs.mkdirSync(packsDir, { recursive: true, mode: 0o700 });

  function defaultState() {
    return {
      activePackId: 'patrick',
      idleSadMinutes: 5,
      idleAngryMinutes: 15,
      sadLines: DEFAULT_LINES.sad.slice(),
      angryLines: DEFAULT_LINES.angry.slice(),
      actionCombos: normalizeCombos(DEFAULT_ACTION_COMBOS),
    };
  }

  function loadStudioState() {
    const dflt = defaultState();
    try {
      const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      const sadMin = clampInt(raw.idleSadMinutes, 1, 120, dflt.idleSadMinutes);
      const angryMin = clampInt(raw.idleAngryMinutes, sadMin + 1, 240, Math.max(sadMin + 1, dflt.idleAngryMinutes));
      return {
        activePackId: String(raw.activePackId || 'patrick'),
        idleSadMinutes: sadMin,
        idleAngryMinutes: angryMin,
        sadLines: normalizeLines(raw.sadLines, dflt.sadLines),
        angryLines: normalizeLines(raw.angryLines, dflt.angryLines),
        actionCombos: normalizeCombos(raw.actionCombos),
      };
    } catch {
      return dflt;
    }
  }

  function saveStudioState(next) {
    const merged = loadStudioState();
    if (next && typeof next === 'object') {
      if (next.activePackId) merged.activePackId = String(next.activePackId);
      if (next.idleSadMinutes != null) merged.idleSadMinutes = clampInt(next.idleSadMinutes, 1, 120, merged.idleSadMinutes);
      if (next.idleAngryMinutes != null) {
        merged.idleAngryMinutes = clampInt(next.idleAngryMinutes, merged.idleSadMinutes + 1, 240, Math.max(merged.idleSadMinutes + 1, merged.idleAngryMinutes));
      } else if (merged.idleAngryMinutes <= merged.idleSadMinutes) {
        merged.idleAngryMinutes = merged.idleSadMinutes + 5;
      }
      if (Array.isArray(next.sadLines)) merged.sadLines = normalizeLines(next.sadLines, DEFAULT_LINES.sad);
      if (Array.isArray(next.angryLines)) merged.angryLines = normalizeLines(next.angryLines, DEFAULT_LINES.angry);
      if (next.actionCombos && typeof next.actionCombos === 'object') {
        merged.actionCombos = normalizeCombos(Object.assign({}, merged.actionCombos, next.actionCombos));
      }
    }
    const tmp = statePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2));
    fs.renameSync(tmp, statePath);
    return merged;
  }

  function builtInPatrickPack() {
    return {
      id: 'patrick',
      name: '派大星（官方默认）',
      author: 'WordPaper',
      builtIn: true,
      sheetPath: builtInAssets.sheet,
      flipSheetPath: builtInAssets.sheetFlip,
      masksPath: builtInAssets.masks,
      cell: { w: 192, h: 208, cols: 6, rows: 4 },
      frameMap: Object.assign({}, DEFAULT_FRAME_MAP),
    };
  }

  function listPacks() {
    const packs = [builtInPatrickPack()];
    let entries;
    try { entries = fs.readdirSync(packsDir, { withFileTypes: true }); } catch { return packs; }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const metaFile = path.join(packsDir, ent.name, 'pack.json');
      const sheetFile = path.join(packsDir, ent.name, 'sheet.png');
      if (!fs.existsSync(metaFile) || !fs.existsSync(sheetFile)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
        const cols = clampInt(meta.cols, 1, 16, 1);
        const rows = clampInt(meta.rows, 1, 16, 1);
        const cellW = clampInt(meta.cellW, 16, 2048, 192);
        const cellH = clampInt(meta.cellH, 16, 2048, 192);
        packs.push({
          id: ent.name,
          name: String(meta.name || ent.name).slice(0, 40),
          author: String(meta.author || '用户自定义').slice(0, 32),
          builtIn: false,
          sheetPath: sheetFile,
          flipSheetPath: sheetFile,
          masksPath: '',
          cell: { w: cellW, h: cellH, cols, rows },
          frameMap: buildFrameMap(meta.frameMap, cols * rows),
          createdAt: Number(meta.createdAt) || 0,
        });
      } catch {}
    }
    return packs;
  }

  function getPack(id) {
    const list = listPacks();
    return list.find(p => p.id === id) || list[0];
  }

  function importPack({ name, author, sheetBase64, cols = 1, rows = 1, frameMap, actionCombos, sadLines, angryLines }) {
    const rawB64 = String(sheetBase64 || '').replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
    if (!rawB64) throw Object.assign(new Error('请上传桌宠形象图片（PNG/JPG/WebP）或完整宠物包'), { status: 400 });
    const buf = Buffer.from(rawB64, 'base64');
    if (!buf.length || buf.length > 12 * 1024 * 1024) {
      throw Object.assign(new Error('图片大小需在 12MB 以内'), { status: 400 });
    }
    const c = clampInt(cols, 1, 16, 1);
    const r = clampInt(rows, 1, 16, 1);
    const dims = readImageDimensions(buf);
    const cellW = Math.max(16, Math.floor(dims.w / c));
    const cellH = Math.max(16, Math.floor(dims.h / r));
    const id = 'pet_' + crypto.randomBytes(5).toString('hex');
    const dir = path.join(packsDir, id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'sheet.png'), buf);

    const meta = {
      id,
      name: String(name || '自定义桌宠').trim().slice(0, 40) || '自定义桌宠',
      author: String(author || '用户自定义').trim().slice(0, 32),
      cols: c,
      rows: r,
      cellW,
      cellH,
      frameMap: buildFrameMap(frameMap, c * r),
      createdAt: Date.now(),
    };
    fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify(meta, null, 2));

    const patch = { activePackId: id };
    if (actionCombos && typeof actionCombos === 'object') patch.actionCombos = actionCombos;
    if (Array.isArray(sadLines) && sadLines.length) patch.sadLines = sadLines;
    if (Array.isArray(angryLines) && angryLines.length) patch.angryLines = angryLines;
    const studioState = saveStudioState(patch);
    return { pack: getPack(id), studioState };
  }

  function deletePack(id) {
    if (!id || id === 'patrick') return false;
    const safe = String(id).replace(/[^a-zA-Z0-9_-]/g, '');
    const dir = path.join(packsDir, safe);
    if (!dir.startsWith(packsDir + path.sep) || !fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    const st = loadStudioState();
    if (st.activePackId === safe) saveStudioState({ activePackId: 'patrick' });
    return true;
  }

  function exportPackJson(id) {
    const pack = getPack(id);
    const st = loadStudioState();
    const b64 = fs.existsSync(pack.sheetPath) ? fs.readFileSync(pack.sheetPath).toString('base64') : '';
    return {
      format: 'wordpaper-pet-pack-v1',
      name: pack.name,
      author: pack.author,
      cols: pack.cell.cols,
      rows: pack.cell.rows,
      frameMap: pack.frameMap,
      actionCombos: st.actionCombos,
      sadLines: st.sadLines,
      angryLines: st.angryLines,
      sheetBase64: b64 ? `data:image/png;base64,${b64}` : '',
    };
  }

  return {
    loadStudioState,
    saveStudioState,
    listPacks,
    getPack,
    importPack,
    deletePack,
    exportPackJson,
    defaultState,
    DEFAULT_ACTION_COMBOS,
    DEFAULT_FRAME_MAP,
    DEFAULT_LINES,
  };
}

module.exports = {
  createPetStudio,
  readImageDimensions,
  DEFAULT_FRAME_MAP,
  DEFAULT_ACTION_COMBOS,
  DEFAULT_LINES,
};
