/* render.js — canvas wallpaper renderer. Shared by the browser app AND the
 * Node desktop companion (loaded there verbatim). No DOM access at module
 * scope; every drawing takes an explicit 2D context. Exposes `Render`.
 *
 * v3:
 *  - date/clock header REMOVED (cleaner, calmer wallpaper).
 *  - anchors (靠上/居中/靠下) now move the block across the FULL free height.
 *  - custom title/footer are free-floating blocks (positionable), not pinned.
 *  - fontStyle (system font families) + inkOverride (text color) support.
 *  - background can be a custom photo (bgImage) with a soft legibility scrim.
 */
(function (global) {
  'use strict';

  var _sharedPresets = (global && global.SharedPresets)
    || (typeof require === 'function' ? (function () { try { return require('./shared-presets.js'); } catch (_) { return null; } })() : null);
  var FONT_STACKS = (_sharedPresets && _sharedPresets.FONT_STACKS) || {
    hei:    '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",-apple-system,Segoe UI,Arial,sans-serif',
    song:   '"Songti SC","STSong","SimSun","Noto Serif CJK SC","Source Han Serif SC",serif',
    kai:    '"Kaiti SC","STKaiti","KaiTi","楷体",cursive',
    yuan:   '"Yuanti SC","YouYuan","幼圆","PingFang SC","Microsoft YaHei",sans-serif',
    heiti:  '"Heiti SC","STHeiti","SimHei","黑体","PingFang SC",sans-serif',
  };
  function fontStack(settings) {
    var key = (settings && settings.fontStyle) || 'hei';
    return FONT_STACKS[key] || FONT_STACKS.hei;
  }

  /* ---------- text helpers ---------- */
  function wrap(ctx, text, maxWidth) {
    var words = String(text || '').split(/\s+/).filter(Boolean);
    var lines = [], line = '';
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      var test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; }
      else line = test;
    }
    if (line) lines.push(line);
    return lines;
  }
  function wrapMixed(ctx, text, maxWidth) {
    var s = String(text || '');
    if (!/\s/.test(s) && /[一-鿿]/.test(s)) {
      var lines = [], line = '';
      for (var i = 0; i < s.length; i++) {
        var test = line + s[i];
        if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = s[i]; }
        else line = test;
      }
      if (line) lines.push(line);
      return lines;
    }
    return wrap(ctx, s, maxWidth);
  }

  /* ---------- colors ---------- */
  // Resolve the main text ink. settings.inkOverride wins over theme.ink.
  function isVeryLightHex(c) {
    if (!c || typeof c !== 'string') return false;
    var m = c.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) return false;
    var h = m[1].length === 3 ? m[1].split('').map(function(x){return x+x;}).join('') : m[1];
    var r = parseInt(h.slice(0,2),16), g = parseInt(h.slice(2,4),16), b = parseInt(h.slice(4,6),16);
    return (0.299*r + 0.587*g + 0.114*b) > 224;
  }
  function ink(theme, settings) {
    var ov = settings && settings.inkOverride;
    if (ov) {
      if (!theme.dark && !(settings && settings.bgImage) && isVeryLightHex(ov)) return theme.ink;
      return ov;
    }
    return theme.ink;
  }
  function subInk(theme, settings) {
    // secondary text stays a softened version of the ink
    if (settings && settings.inkOverride) {
      if (!theme.dark && !(settings && settings.bgImage) && isVeryLightHex(settings.inkOverride)) return theme.sub;
      return settings.inkOverride;
    }
    return theme.sub;
  }

  /* ---------- background: photo OR gradient+pattern ---------- */
  function drawBackground(ctx, W, H, theme, settings) {
    if (settings && settings.bgImage) {
      var img = settings.bgImage;
      // A selected file can still be decoding (or be an unsupported image). Do
      // not paint the light scrim until there is a drawable bitmap, otherwise a
      // failed drawImage leaves the wallpaper looking like a blank white page.
      var iw = Number(img.naturalWidth || img.width) || 0;
      var ih = Number(img.naturalHeight || img.height) || 0;
      if (iw > 0 && ih > 0) {
      // cover-fit
      var ir = iw / ih, cr = W / H;
      var dw, dh, dx, dy;
      if (ir > cr) { dh = H; dw = Math.round(H * ir); dx = Math.round((W - dw) / 2); dy = 0; }
      else { dw = W; dh = Math.round(W / ir); dx = 0; dy = Math.round((H - dh) / 2); }
      // Add a restrained safety zoom after cover-fit. Without it, a photo whose
      // aspect ratio matches the wallpaper has zero crop overflow on one axis,
      // which makes horizontal or vertical dragging appear to be broken.
      var zoom = Math.max(1, Math.min(1.45, Number(settings.bgImageZoom) || 1.14));
      dw = Math.round(dw * zoom); dh = Math.round(dh * zoom);
      dx = Math.round((W - dw) / 2); dy = Math.round((H - dh) / 2);
      // Move only inside the covered/cropped overflow. x/y remain stable across
      // different wallpaper sizes because they are stored as normalized offsets.
      var pos = settings.bgImagePos || {};
      var extraX = Math.max(0, dw - W), extraY = Math.max(0, dh - H);
      dx += Math.round(Math.max(-1, Math.min(1, Number(pos.x) || 0)) * extraX / 2);
      dy += Math.round(Math.max(-1, Math.min(1, Number(pos.y) || 0)) * extraY / 2);
      var drawn = true;
      try { ctx.drawImage(img, dx, dy, dw, dh); } catch (e) { drawn = false; }
      if (drawn) {
        // Keep the image visible; older saved settings used a much whiter 0.42
        // overlay, so cap it to a light wash on every render.
        var scrim = Math.max(0, Math.min(0.24, settings.bgScrim == null ? 0.22 : settings.bgScrim));
        ctx.fillStyle = 'rgba(255,252,247,' + scrim + ')';
        ctx.fillRect(0, 0, W, H);
        return;
      }
      }
    }
    if (theme && theme.liquid) {
      drawLiquidBackground(ctx, W, H, theme, settings);
      return;
    }

    var g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, theme.bg);
    g.addColorStop(1, theme.bg2 || theme.bg);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    var pattern = (settings && settings.bgPattern) || 'soft';
    if (pattern === 'none') { drawCartoon(ctx, W, H, theme); return; }
    ctx.save();
    if (pattern === 'soft' || pattern === 'blobs') drawBlobs(ctx, W, H, theme, pattern === 'blobs' ? 3 : 1);
    if (pattern === 'dots') drawDots(ctx, W, H, theme);
    if (pattern === 'grid') drawGrid(ctx, W, H, theme);
    if (pattern === 'diag') drawDiag(ctx, W, H, theme);
    if (pattern === 'waves') drawWaves(ctx, W, H, theme);
    ctx.restore();
    drawCartoon(ctx, W, H, theme);
  }

  /* Liquid Glass wallpaper material. This is not a flat blue gradient: several
   * broad light fields are composited beneath a pair of soft caustic bands so
   * the exported PNG keeps the same refractive, pearl-like depth as the UI.
   * Dark Liquid (theme.dark) keeps the same architecture but flips the sheet
   * to a deep night slate: luminous fields screen over near-black, caustic
   * bands turn into faint blue glints, and the rim reads as moonlit glass. */
  function drawLiquidBackground(ctx, W, H, theme, settings) {
    var dark = !!theme.dark;
    // 尊重 theme 的 bg/bg2：珍珠白等中性配色渲染纯白，蓝色「玻璃」保持原浅蓝灰，
    // 墨璃（dark）则自 theme.bg/bg2 的深夜底起步。
    var neutral = !dark && (theme.bg === '#ffffff' || theme.name === '珍珠');
    var base = ctx.createLinearGradient(0, 0, W, H);
    if (dark) {
      base.addColorStop(0, theme.bg || '#0b0e17');
      base.addColorStop(.52, theme.bg2 || '#131a2c');
      base.addColorStop(1, '#0a0d15');
    } else if (neutral) {
      base.addColorStop(0, theme.bg || '#ffffff');
      base.addColorStop(.55, '#fbfbfd');
      base.addColorStop(1, theme.bg2 || '#f1f1f4');
    } else {
      base.addColorStop(0, '#fbfdff');
      base.addColorStop(.34, '#eef5fa');
      base.addColorStop(.72, '#dfeaf2');
      base.addColorStop(1, '#d5e1ea');
    }
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, W, H);

    var fields = dark ? [
      [W * .12, H * .05, Math.max(W, H) * .58, 'rgba(122,162,247,.30)'],
      [W * .91, H * .12, Math.max(W, H) * .44, 'rgba(96,120,200,.20)'],
      [W * .18, H * .94, Math.max(W, H) * .46, 'rgba(70,92,160,.18)'],
      [W * .82, H * .86, Math.max(W, H) * .38, 'rgba(54,72,130,.14)'],
    ] : neutral ? [
      [W * .12, H * .05, Math.max(W, H) * .58, 'rgba(255,255,255,.96)'],
      [W * .91, H * .12, Math.max(W, H) * .44, 'rgba(228,228,234,.42)'],
      [W * .18, H * .94, Math.max(W, H) * .46, 'rgba(232,232,238,.34)'],
      [W * .82, H * .86, Math.max(W, H) * .38, 'rgba(224,224,230,.30)'],
    ] : [
      [W * .12, H * .05, Math.max(W, H) * .58, 'rgba(255,255,255,.96)'],
      [W * .91, H * .12, Math.max(W, H) * .44, 'rgba(183,219,239,.42)'],
      [W * .18, H * .94, Math.max(W, H) * .46, 'rgba(218,226,245,.34)'],
      [W * .82, H * .86, Math.max(W, H) * .38, 'rgba(211,233,237,.30)'],
    ];
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    fields.forEach(function (field) {
      var glow = ctx.createRadialGradient(field[0], field[1], 0, field[0], field[1], field[2]);
      glow.addColorStop(0, field[3]);
      glow.addColorStop(.48, field[3].replace(/\.[0-9]+\)$/, '.16)'));
      glow.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);
    });

    // Wide specular bands mimic light bending through a continuous sheet.
    var band = ctx.createLinearGradient(0, 0, W, H);
    band.addColorStop(0, 'rgba(255,255,255,0)');
    band.addColorStop(.38, dark ? 'rgba(150,185,250,.20)' : 'rgba(255,255,255,.44)');
    band.addColorStop(.55, dark ? 'rgba(96,124,200,.14)' : neutral ? 'rgba(232,232,238,.24)' : 'rgba(190,223,240,.24)');
    band.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.strokeStyle = band;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(18, Math.min(W, H) * .045);
    ctx.shadowColor = dark ? 'rgba(110,150,240,.30)' : 'rgba(255,255,255,.52)';
    ctx.shadowBlur = px(ctx, Math.max(16, Math.min(W, H) * .025));
    ctx.beginPath();
    ctx.moveTo(-W * .08, H * .22);
    ctx.bezierCurveTo(W * .24, H * .06, W * .61, H * .34, W * 1.08, H * .12);
    ctx.stroke();
    ctx.globalAlpha = .62;
    ctx.lineWidth *= .62;
    ctx.beginPath();
    ctx.moveTo(-W * .06, H * .88);
    ctx.bezierCurveTo(W * .30, H * .70, W * .72, H * 1.02, W * 1.06, H * .76);
    ctx.stroke();
    ctx.restore();

    // A translucent inner rim gives the whole wallpaper a sheet-of-glass edge.
    ctx.save();
    var edge = Math.max(3, Math.round(Math.min(W, H) * .003));
    var inset = edge * 2;
    var rim = ctx.createLinearGradient(0, 0, W, H);
    if (dark) {
      rim.addColorStop(0, 'rgba(170,195,245,.55)');
      rim.addColorStop(.34, 'rgba(140,165,230,.14)');
      rim.addColorStop(.72, 'rgba(96,120,200,.10)');
      rim.addColorStop(1, 'rgba(160,185,240,.40)');
    } else {
      rim.addColorStop(0, 'rgba(255,255,255,.88)');
      rim.addColorStop(.34, 'rgba(255,255,255,.20)');
      rim.addColorStop(.72, neutral ? 'rgba(150,150,160,.16)' : 'rgba(135,174,202,.16)');
      rim.addColorStop(1, 'rgba(255,255,255,.62)');
    }
    ctx.strokeStyle = rim;
    ctx.lineWidth = edge;
    rr(ctx, inset, inset, W - inset * 2, H - inset * 2, Math.max(18, Math.min(W, H) * .024));
    ctx.stroke();
    ctx.restore();

    // Explicit pattern choices remain available, but Liquid starts on `none`.
    var pattern = (settings && settings.bgPattern) || 'none';
    if (pattern === 'soft' || pattern === 'blobs') drawBlobs(ctx, W, H, theme, pattern === 'blobs' ? 3 : 1);
    if (pattern === 'dots') drawDots(ctx, W, H, theme);
    if (pattern === 'grid') drawGrid(ctx, W, H, theme);
    if (pattern === 'diag') drawDiag(ctx, W, H, theme);
    if (pattern === 'waves') drawWaves(ctx, W, H, theme);
  }
  function drawBlobs(ctx, W, H, theme, count) {
    var spots = [[0.85, 0.12, 0.6], [0.1, 0.85, 0.5], [0.5, 0.5, 0.7]];
    for (var i = 0; i < count && i < spots.length; i++) {
      var s = spots[i];
      ctx.globalAlpha = 0.5;
      var rg = ctx.createRadialGradient(W * s[0], H * s[1], 0, W * s[0], H * s[1], W * s[2]);
      rg.addColorStop(0, theme.accentSoft || theme.accent);
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.globalAlpha = 1;
  }
  function drawDots(ctx, W, H, theme) {
    ctx.fillStyle = theme.patternInk || theme.sub;
    ctx.globalAlpha = 0.10;
    var step = Math.round(W * 0.05);
    var r = Math.max(1.5, W * 0.0035);
    for (var y = step; y < H; y += step)
      for (var x = step; x < W; x += step) {
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      }
    ctx.globalAlpha = 1;
  }
  function drawGrid(ctx, W, H, theme) {
    ctx.strokeStyle = theme.patternInk || theme.sub;
    ctx.globalAlpha = 0.08;
    ctx.lineWidth = 1;
    var step = Math.round(W * 0.055);
    for (var x = step; x < W; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    for (var y = step; y < H; y += step) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    ctx.globalAlpha = 1;
  }
  function drawDiag(ctx, W, H, theme) {
    ctx.strokeStyle = theme.patternInk || theme.sub;
    ctx.globalAlpha = 0.06;
    ctx.lineWidth = Math.max(1, W * 0.0012);
    var step = Math.round(W * 0.045);
    for (var o = -H; o < W; o += step) {
      ctx.beginPath(); ctx.moveTo(o, 0); ctx.lineTo(o + H, H); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  function drawWaves(ctx, W, H, theme) {
    ctx.strokeStyle = theme.patternInk || theme.sub;
    ctx.globalAlpha = 0.10;
    ctx.lineWidth = Math.max(1.5, W * 0.0015);
    var rows = 5, amp = W * 0.02, wl = W * 0.35;
    for (var r = 0; r < rows; r++) {
      var baseY = H * (0.18 + r * 0.16);
      ctx.beginPath();
      for (var x = 0; x <= W; x += 8) {
        var y = baseY + Math.sin((x / wl) * Math.PI * 2 + r) * amp;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  /* ---------- cartoon helpers ---------- */
  function rr(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function star(ctx, cx, cy, spikes, outer, inner) {
    var rot = -Math.PI / 2, step = Math.PI / spikes;
    ctx.beginPath();
    ctx.moveTo(cx, cy - outer);
    for (var i = 0; i < spikes; i++) {
      ctx.lineTo(cx + Math.cos(rot) * outer, cy + Math.sin(rot) * outer); rot += step;
      ctx.lineTo(cx + Math.cos(rot) * inner, cy + Math.sin(rot) * inner); rot += step;
    }
    ctx.closePath();
  }
  /* 卡通点缀：角落/边缘的小星星 + 圆点，克制不抢单词。仅作用于主题背景（无照片时）。 */
  function drawCartoon(ctx, W, H, theme) {
    // Refined palettes (Liquid Glass) deliberately have no automatic stars or
    // edge dots. Explicit texture choices are still handled above.
    if (!theme || theme.blob === false) return;
    var A = theme.accentSoft || theme.accent || '#ffd9b8';
    var B = theme.patternInk || theme.sub || '#d9b48f';
    var u = Math.min(W, H);                       // scale unit
    var sr = Math.max(6, u * 0.011);              // star outer radius
    var dr = Math.max(3, u * 0.005);              // dot radius
    ctx.save();
    // stars (filled, soft accent)
    var stars = [[0.12, 0.10, 1.0], [0.88, 0.16, 0.8], [0.16, 0.86, 0.85], [0.86, 0.80, 1.05], [0.50, 0.06, 0.7]];
    ctx.fillStyle = A; ctx.globalAlpha = 0.55;
    for (var i = 0; i < stars.length; i++) {
      var s = stars[i]; star(ctx, W * s[0], H * s[1], 4, sr * s[2], sr * s[2] * 0.42); ctx.fill();
    }
    // dots (pattern ink, sparser, along edges)
    var dots = [[0.30, 0.13], [0.68, 0.09], [0.10, 0.50], [0.92, 0.46], [0.30, 0.90], [0.64, 0.88], [0.46, 0.93], [0.90, 0.66]];
    ctx.fillStyle = B; ctx.globalAlpha = 0.35;
    for (var j = 0; j < dots.length; j++) {
      ctx.beginPath(); ctx.arc(W * dots[j][0], H * dots[j][1], dr * (0.8 + (j % 3) * 0.35), 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  /* ---------- reminders block ---------- */
  function remindersHeight(ctx, W, reminders, settings) {
    if (!settings.showReminders || !reminders || !reminders.length) return 0;
    var fs = Math.round(W * 0.020);
    var lh = Math.round(fs * 1.8);
    return Math.round(lh * 1.15) + Math.min(reminders.length, 6) * lh;
  }
  function drawReminders(ctx, W, H, theme, reminders, settings, margin, startY, minutesUntilFn) {
    if (!settings.showReminders || !reminders || !reminders.length) return startY;
    var F = fontStack(settings);
    var fs = Math.round(W * 0.020);
    var lh = Math.round(fs * 1.8);
    var y = startY;
    ctx.textBaseline = 'top';
    ctx.font = '600 ' + fs + 'px ' + F;
    ctx.fillStyle = theme.accent;
    ctx.fillText('今日提醒', margin, y);
    y += Math.round(lh * 1.15);
    var shown = reminders.filter(r => !r.done).concat(reminders.filter(r => r.done)).slice(0, 6);
    ctx.font = '400 ' + fs + 'px ' + F;
    for (var i = 0; i < shown.length; i++) {
      var r = shown[i];
      var box = Math.round(fs * 0.92);
      ctx.strokeStyle = subInk(theme, settings); ctx.lineWidth = Math.max(1, W * 0.0012);
      ctx.strokeRect(margin, y + Math.round(fs * 0.18), box, box);
      if (r.done) {
        ctx.strokeStyle = theme.accent;
        ctx.beginPath();
        ctx.moveTo(margin + box * 0.15, y + fs * 0.18 + box * 0.5);
        ctx.lineTo(margin + box * 0.42, y + fs * 0.18 + box * 0.78);
        ctx.lineTo(margin + box * 0.88, y + fs * 0.18 + box * 0.18);
        ctx.stroke();
      }
      ctx.fillStyle = r.done ? subInk(theme, settings) : ink(theme, settings);
      var label = r.text + (r.time ? ' · ' + r.time : '');
      var tx = margin + box + Math.round(fs * 0.65);
      ctx.fillText(label, tx, y, W - tx - margin);
      y += lh;
    }
    return y;
  }

  /* vertical start position from an anchor, across the FULL free band. */
  function anchorY(anchor, availTop, availBottom, blockH, bias) {
    var span = Math.max(0, availBottom - availTop - blockH);
    if (anchor === 'top') return availTop;
    if (anchor === 'bottom') return availBottom - blockH;
    return availTop + Math.round(span * (bias == null ? 0.5 : bias)); // center
  }

  /* Resolve a block's top Y given anchor + fractional offset, over a band.
   * The anchor baseline comes from the band, but an explicit drag offset may
   * take the block anywhere on the canvas (even over the other block) — so we
   * only clamp to keep it at least partly visible. */
  function blockTopFor(anchor, offY, availTop, availBottom, blockH, H) {
    var base = anchorY(anchor, availTop, availBottom, blockH, 0.5);
    var y = base + Math.round((offY || 0) * H);
    var pad = Math.round(H * 0.03);
    return Math.max(pad - blockH, Math.min(H - pad, y));
  }

  /* Dashed outline around the block currently being dragged — live feedback
   * so dragging visibly "grabs" something. Drawn from settings.hl. */
  function drawHlRect(ctx, theme, x, y, w, h) {
    if (!w || !h) return;
    ctx.save();
    ctx.strokeStyle = theme.accent;
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = Math.max(2, Math.round(w * 0.003));
    ctx.setLineDash([Math.max(8, Math.round(w * 0.009)), Math.max(6, Math.round(w * 0.005))]);
    var pad = Math.round(w * 0.008);
    ctx.strokeRect(x - pad, y - pad, w + pad * 2, h + pad * 2);
    ctx.restore();
  }
  function drawBackgroundDragCue(ctx, W, H, theme) {
    var p = Math.max(16, Math.round(W * 0.025));
    ctx.save();
    ctx.strokeStyle = theme.accent;
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = Math.max(2, Math.round(W * 0.003));
    ctx.setLineDash([Math.max(10, Math.round(W * 0.012)), Math.max(6, Math.round(W * 0.007))]);
    ctx.strokeRect(p, p, W - p * 2, H - p * 2);
    ctx.setLineDash([]);
    ctx.fillStyle = theme.accent;
    ctx.font = '700 ' + Math.max(13, Math.round(W * 0.018)) + 'px sans-serif';
    ctx.fillText('↔ 拖动调整背景取景', p * 1.6, p * 2.2);
    ctx.restore();
  }

  /* ---------- free custom text blocks (title / footer) ---------- */
  function drawCustomBlocks(ctx, W, H, theme, settings, margin) {
    if (!(settings.custom && settings.custom.enabled)) return;
    var F = fontStack(settings);
    var blocks = [];
    if (settings.custom.title) blocks.push({ text: settings.custom.title, key: 'title', defY: 0.06 });
    if (settings.custom.footer) blocks.push({ text: settings.custom.footer, key: 'footer', defY: 0.9 });
    blocks.forEach(function (b) {
      var pos = (settings.custom.pos && settings.custom.pos[b.key]) || {};
      var fs = Math.round(W * 0.02 * (pos.scale || 1));
      ctx.font = '500 ' + fs + 'px ' + F;
      ctx.fillStyle = b.key === 'title' ? ink(theme, settings) : subInk(theme, settings);
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      var cx = Math.round(W * (pos.x != null ? pos.x : 0.5));
      var cy = Math.round(H * (pos.y != null ? pos.y : b.defY));
      ctx.fillText(b.text, cx, cy);
      ctx.textAlign = 'left';
      if (settings.hl && settings.hl.kind === 'custom' && settings.hl.key === b.key) {
        var tw = ctx.measureText(b.text).width;
        drawHlRect(ctx, theme, cx - tw / 2 - fs * 0.5, cy - fs * 0.85, tw + fs * 1.0, fs * 1.7);
      }
    });
    ctx.textBaseline = 'alphabetic';
  }

  /* ---------- GROUP layout ---------- */
  function renderGroup(ctx, W, H, theme, words, reminders, settings, dateStr, minutesUntilFn) {
    var margin = Math.round(W * 0.06);
    var n = Math.max(1, words.length);
    // 6 词起字号由版面自动适配，避免用户调大后挤压释义或产生断行；
    // 只有 1–5 个词才提供自由缩放。
    var scale = n < 6 ? (settings.fontScale || 1) : 1;
    var weight = settings.fontWeight || 700;
    var spacing = settings.letterSpacing || 0;
    var lineHMul = settings.lineHeight || 1;
    var F = fontStack(settings);
    drawBackground(ctx, W, H, theme, settings);
    drawCustomBlocks(ctx, W, H, theme, settings, margin);
    var topBand = Math.round(margin * 1.1);
    var bottomBand = H - Math.round(margin * 1.1);

    var remH = remindersHeight(ctx, W, reminders, settings);
    var remAnchor = settings.anchorReminders || 'bottom';
    var remTop = blockTopFor(remAnchor, settings.offReminders.y, topBand, bottomBand, remH, H);

    var wordsTop = topBand, wordsBottom = bottomBand;
    // keep words out of the reminders zone unless the user dragged them there
    if (remH && remAnchor === 'top') wordsTop = Math.max(wordsTop, remTop + remH + Math.round(H * 0.02));
    if (remH && remAnchor === 'bottom') wordsBottom = Math.min(wordsBottom, remTop - Math.round(H * 0.02));

    // Row height is sized to the CONTENT (word font), not forced to fill the
    // band — so the block is smaller than the free space and the anchor
    // (靠上/居中/靠下) can actually move it. Cap the fill so very few words on
    // a tall canvas don't become absurdly sparse.
    // 字号 slider drives the font DIRECTLY; 行距 slider drives the gap. The block
    // is still centered by the anchor, but we never shrink the font back down just
    // because there's extra room — that's what made the sliders feel dead.
    // ---- 列数与排版模式 -----------------------------------------------------
    // 8 词起固定为两列、从左到右逐行填充。配合 UI 中的偶数校正，
    // 每一行都会完整成对，避免出现第一列比第二列多一行的凌乱视觉。
    var autoCols = n >= 8 ? 2 : 1;
    var cols = (settings.wordCols | 0) || autoCols;
    cols = Math.max(1, Math.min(n, cols, 2));

    var avail = Math.max(1, wordsBottom - wordsTop);
    var wordFs = Math.round(W * 0.052 * scale);
    wordFs = Math.max(Math.round(W * 0.016), wordFs);
    var gap = Math.round(W * 0.045);                       // 列间距
    var colW = Math.round((W - 2 * margin - gap * (cols - 1)) / cols);
    var rows = Math.ceil(n / cols);

    var single = cols === 1;
    // 行高：单列按内容（大字 + 词性释义横排），多列用「单词在上、释义在下」的紧凑卡片，
    // 窄列里才不会挤成一团。字号/行距滑块直接驱动，仅在整块溢出时才收缩。
    var rowH = single
      ? Math.round(wordFs * 3.0 * lineHMul)
      : Math.round(wordFs * 2.35 * lineHMul);
    var maxFillRowH = Math.floor(avail / rows);
    if (rowH > maxFillRowH && maxFillRowH > 0) {
      rowH = maxFillRowH;
      // 多词时优先保住“英文主词”的字号；释义会自然保持更小。
      // 旧的 0.34 上限几乎抹平了 100% 与 170% 的视觉差异。
      wordFs = Math.max(Math.round(W * 0.016), Math.min(wordFs, Math.round(rowH * 0.48)));
    }
    var blockH = rowH * rows;
    var blockTop = blockTopFor(settings.anchorWords || 'center', settings.offWords.y, wordsTop, wordsBottom, blockH, H);
    var xNudge = Math.round((settings.offWords.x || 0) * W);

    // 从左到右逐行填充：16 词始终是 8 行 × 2 列，而不是 9 左 / 7 右。
    function cellPos(i) {
      var c = i % cols;
      var r = Math.floor(i / cols);
      return { col: c, row: r, x: margin + xNudge + c * (colW + gap), y: blockTop + r * rowH };
    }
    // 把真实单词格回传给 UI：点击预览时不靠猜坐标，能精准选中对应单词。
    settings.wordCells = words.map(function (_, i) {
      var p = cellPos(i);
      return { index: i, x: p.x / W, y: p.y / H, w: (single ? W - 2 * margin : colW) / W, h: rowH / H };
    });

    // 卡通贴纸底卡：每个单词一格极淡圆角底色，像贴纸卡，不遮字。
    if (settings.wordCards !== false && !settings.bgImage) {
      ctx.save();
      var liquidCards = !!theme.liquid;
      var darkCards = !!theme.dark;
      if (darkCards) {
        // 深色玻璃卡：半透明黑蓝底 + 月光描边，压暗背后光场保证浅色文字可读。
        ctx.fillStyle = 'rgba(10,14,26,.38)';
        ctx.strokeStyle = 'rgba(170,195,245,.34)';
        ctx.lineWidth = Math.max(1.5, W * .0012);
        ctx.shadowColor = 'rgba(0,0,0,.46)';
      } else if (liquidCards) {
        var isPearl = theme.name === '珍珠' || theme.bg === '#ffffff';
        ctx.fillStyle = isPearl ? 'rgba(246,249,255,.76)' : 'rgba(255,255,255,.32)';
        ctx.strokeStyle = isPearl ? 'rgba(24,40,72,.13)' : 'rgba(42,74,112,.18)';
        ctx.lineWidth = Math.max(1.5, W * .0012);
        ctx.shadowColor = isPearl ? 'rgba(20,35,68,.09)' : 'rgba(54,83,105,.14)';
      } else {
        ctx.fillStyle = theme.accentSoft || theme.accent || '#ffd9b8';
        ctx.globalAlpha = single ? 0.16 : 0.30;
      }
      var padX = Math.round(W * 0.012);
      var cardR = Math.min(Math.round(rowH * 0.30), Math.round(W * 0.02));
      for (var ci = 0; ci < n; ci++) {
        var cp = cellPos(ci);
        var cwid = single ? (W - 2 * margin + padX * 2) : (colW - Math.round(W * 0.006));
        var cx0 = single ? (margin + xNudge - padX) : cp.x;
        rr(ctx, cx0, cp.y + Math.round(rowH * 0.05), cwid, rowH - Math.round(rowH * 0.12), cardR);
        ctx.fill();
        if (liquidCards || darkCards) ctx.stroke();
        if (settings.selectedWordIndex === ci) {
          ctx.save();
          ctx.strokeStyle = theme.accent || '#ff8f4d';
          ctx.lineWidth = Math.max(2, W * 0.003);
          ctx.setLineDash([Math.max(5, W * 0.008), Math.max(4, W * 0.006)]);
          rr(ctx, cx0 + ctx.lineWidth, cp.y + Math.round(rowH * 0.05) + ctx.lineWidth, cwid - ctx.lineWidth * 2, rowH - Math.round(rowH * 0.12) - ctx.lineWidth * 2, cardR);
          ctx.stroke(); ctx.restore();
        }
      }
      ctx.restore();
    }

    words.forEach(function (w, i) {
      var cp = cellPos(i);
      ctx.textBaseline = 'middle';
      var midY = cp.y + rowH / 2;
      // 点击任意一个词出现的是“整组”编辑器：字号、字体、粗细和颜色始终同步到全部单词。
      var itemWeight = weight;
      var itemFont = F;
      var itemInk = ink(theme, settings);
      var itemWordFs = wordFs;
      var meaning = (w.pos ? w.pos + ' ' : '') + (w.meaning || '');

      if (single) {
        // 原单列排版：只突出单词本身；行高够时释义换行堆叠，否则单行横排
        var m = cp.x;
        var ix = m;
        var stacked = rowH >= wordFs * 2.4;
        if (stacked) {
          ctx.fillStyle = ink(theme, settings);
          ctx.fillStyle = itemInk;
          ctx.font = itemWeight + ' ' + itemWordFs + 'px ' + itemFont;
          drawSpaced(ctx, w.word, ix, midY - rowH * 0.16, spacing);
          var ww = measureSpaced(ctx, w.word, spacing);
          if (settings.showPhonetic && w.phonetic) {
            ctx.fillStyle = subInk(theme, settings);
            ctx.font = '400 ' + Math.round(itemWordFs * 0.48) + 'px ' + itemFont;
            ctx.fillText(w.phonetic, ix + ww + Math.round(W * 0.015), midY - rowH * 0.16, cp.x + colW + gap - ix - ww - Math.round(W * 0.015));
          }
          ctx.fillStyle = subInk(theme, settings);
          ctx.font = '400 ' + Math.round(wordFs * 0.54) + 'px ' + F;
          ctx.fillText(meaning, ix, midY + rowH * 0.22, cp.x + colW - ix);
        } else {
          ctx.fillStyle = ink(theme, settings);
          ctx.fillStyle = itemInk;
          ctx.font = itemWeight + ' ' + itemWordFs + 'px ' + itemFont;
          drawSpaced(ctx, w.word, ix, midY, spacing);
          var tx = ix + measureSpaced(ctx, w.word, spacing) + Math.round(W * 0.014);
          if (settings.showPhonetic && w.phonetic) {
            ctx.fillStyle = subInk(theme, settings);
            ctx.font = '400 ' + Math.round(itemWordFs * 0.48) + 'px ' + itemFont;
            ctx.fillText(w.phonetic, tx, midY, W * 0.2);
            tx += ctx.measureText(w.phonetic).width + Math.round(W * 0.014);
          }
          ctx.fillStyle = subInk(theme, settings);
          ctx.font = '400 ' + Math.round(wordFs * 0.5) + 'px ' + F;
          ctx.fillText(meaning, tx, midY, cp.x + colW + gap - tx);
        }
        if (i < n - 1) {
          ctx.strokeStyle = theme.line || 'rgba(128,128,128,0.18)';
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(cp.x, cp.y + rowH); ctx.lineTo(W - margin + xNudge, cp.y + rowH); ctx.stroke();
        }
      } else {
        // 多列紧凑卡片：单词（大字、字间距生效）在上，音标 + 释义（缩小、截断）在下。
        var inset = Math.round(W * 0.014);
        var x0 = cp.x + inset;
        var maxTextW = colW - inset * 2;
        var wfs = Math.min(Math.round(itemWordFs), Math.round(colW * 0.48));
        var wx = x0;
        var wy = midY - rowH * 0.10;
        ctx.fillStyle = itemInk;
        ctx.font = itemWeight + ' ' + wfs + 'px ' + itemFont;
        drawSpaced(ctx, w.word, wx, wy, spacing);
        var wordW = measureSpaced(ctx, w.word, spacing);
        if (settings.showPhonetic && w.phonetic) {
          ctx.fillStyle = subInk(theme, settings);
          ctx.font = '400 ' + Math.round(wfs * 0.42) + 'px ' + itemFont;
          var phW = maxTextW - wordW - Math.round(W * 0.012);
          if (phW > wfs) ctx.fillText(w.phonetic, wx + wordW + Math.round(W * 0.012), wy, phW);
        }
        ctx.fillStyle = subInk(theme, settings);
        ctx.font = '400 ' + Math.round(wfs * 0.46) + 'px ' + itemFont;
        ctx.fillText(meaning, x0, cp.y + rowH * 0.72, maxTextW);
      }
    });

    if (remH) drawReminders(ctx, W, H, theme, reminders, settings, margin + Math.round((settings.offReminders.x || 0) * W), remTop, minutesUntilFn);

    if (settings.hl) {
      if (settings.hl.kind === 'background') drawBackgroundDragCue(ctx, W, H, theme);
      else if (settings.hl.kind === 'reminders' && remH) drawHlRect(ctx, theme, margin + Math.round((settings.offReminders.x || 0) * W), remTop, W - 2 * margin, remH);
      else if (settings.hl.kind === 'words') drawHlRect(ctx, theme, margin + xNudge, blockTop, W - 2 * margin, blockH);
    }
  }

  /* letter-spacing helpers (canvas has no tracking, so draw per-char). */
  function measureSpaced(ctx, text, spacing) {
    if (!spacing) return ctx.measureText(text).width;
    var w = 0;
    for (var i = 0; i < text.length; i++) w += ctx.measureText(text[i]).width + spacing;
    return w - spacing;
  }
  function drawSpaced(ctx, text, x, y, spacing) {
    if (!spacing) { ctx.fillText(text, x, y); return; }
    var cx = x;
    for (var i = 0; i < text.length; i++) {
      ctx.fillText(text[i], cx, y);
      cx += ctx.measureText(text[i]).width + spacing;
    }
  }

  /* ---------- REMINDER PAGE (for whole-page cycling) ---------- */
  function renderReminderPage(ctx, W, H, theme, reminders, settings, dateStr, minutesUntilFn) {
    var margin = Math.round(W * 0.08);
    var F = fontStack(settings);
    drawBackground(ctx, W, H, theme, settings);
    drawCustomBlocks(ctx, W, H, theme, settings, margin);
    ctx.textBaseline = 'top';
    var titleFs = Math.round(W * 0.055);
    var y = Math.round(H * 0.14);
    ctx.fillStyle = theme.accent;
    ctx.fillRect(margin, y, Math.round(W * 0.06), Math.max(4, Math.round(W * 0.008)));
    y += Math.round(W * 0.06);
    ctx.fillStyle = ink(theme, settings);
    ctx.font = '800 ' + titleFs + 'px ' + F;
    ctx.fillText('今日提醒', margin, y);
    y += Math.round(titleFs * 1.6);

    var list = (reminders || []).filter(r => !r.done).concat((reminders || []).filter(r => r.done));
    if (!list.length) {
      ctx.fillStyle = subInk(theme, settings);
      ctx.font = '400 ' + Math.round(W * 0.028) + 'px ' + F;
      ctx.fillText('今天还没有提醒事项', margin, y);
      return;
    }
    var fs = Math.round(W * 0.032);
    var lh = Math.round(fs * 1.9);
    var max = Math.min(list.length, Math.floor((H - y - margin * 2) / lh));
    for (var i = 0; i < max; i++) {
      var r = list[i];
      var box = Math.round(fs * 0.95);
      ctx.strokeStyle = subInk(theme, settings); ctx.lineWidth = Math.max(1.5, W * 0.0015);
      ctx.strokeRect(margin, y + Math.round(fs * 0.15), box, box);
      if (r.done) {
        ctx.strokeStyle = theme.accent;
        ctx.beginPath();
        ctx.moveTo(margin + box * 0.15, y + fs * 0.15 + box * 0.5);
        ctx.lineTo(margin + box * 0.42, y + fs * 0.15 + box * 0.78);
        ctx.lineTo(margin + box * 0.88, y + fs * 0.15 + box * 0.18);
        ctx.stroke();
      }
      ctx.fillStyle = r.done ? subInk(theme, settings) : ink(theme, settings);
      var label = r.text + (r.time ? ' · ' + r.time : '');
      ctx.font = '500 ' + fs + 'px ' + F;
      ctx.fillText(label, margin + box + Math.round(fs * 0.7), y, W - margin * 2 - box);
      y += lh;
    }
  }

  /* ---------- NOVEL MICRO-READING PAGE (单语 / 双语 + 词书命中高亮) ---------- */
  function buildVocabLookupSet(list) {
    var set = Object.create(null);
    (list || []).forEach(function (item) {
      if (!item) return;
      var w = typeof item === 'string' ? item : item.word;
      if (w) set[String(w).toLowerCase()] = item;
      if (item.forms && Array.isArray(item.forms)) {
        item.forms.forEach(function (f) { if (f) set[String(f).toLowerCase()] = item; });
      }
    });
    return set;
  }

  function wrapStyledText(ctx, text, maxW) {
    var str = String(text || '').trim();
    if (!str) return [];
    // Tokenize keeping English words intact and CJK characters breakable
    var tokens = str.match(/[A-Za-zÀ-ÿ0-9'-]+|[\u3000-\u9fff\uf900-\ufaff]|[^\sA-Za-zÀ-ÿ0-9\u3000-\u9fff\uf900-\ufaff]+|\s+/g) || [str];
    var lines = [];
    var cur = '';
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (!cur && /^\s+$/.test(tok)) continue;
      var cand = cur + tok;
      if (cur && ctx.measureText(cand).width > maxW) {
        lines.push(cur.trimEnd());
        cur = /^\s+$/.test(tok) ? '' : tok;
      } else {
        cur = cand;
      }
    }
    if (cur.trim()) lines.push(cur.trimEnd());
    return lines;
  }

  var NOTE_HIGHLIGHT_COLORS = {
    amber: { color: '#f59e0b', soft: 'rgba(245, 158, 11, 0.22)' },
    blue:  { color: '#3b82f6', soft: 'rgba(59, 130, 246, 0.20)' },
    green: { color: '#10b981', soft: 'rgba(16, 185, 129, 0.20)' },
    pink:  { color: '#ec4899', soft: 'rgba(236, 72, 153, 0.20)' },
  };

  function buildNoteHighlightSpec(pageNotes, vocabSet) {
    if (!Array.isArray(pageNotes) || !pageNotes.length) return null;
    var wordMap = Object.create(null);
    var phraseMap = Object.create(null);
    var phrases = [];
    for (var i = 0; i < pageNotes.length; i++) {
      var nt = pageNotes[i];
      if (!nt) continue;
      var rawWord = String(nt.word || nt.wordKey || '').trim();
      if (!rawWord) continue;
      var key = rawWord.toLowerCase();
      var col = NOTE_HIGHLIGHT_COLORS[nt.color] ? nt.color : 'amber';
      if (/^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]*$/.test(rawWord)) {
        if (!wordMap[key]) wordMap[key] = col;
        var hit = vocabSet ? vocabSet[key] : null;
        if (hit) {
          if (hit.word) {
            var wk = String(hit.word).toLowerCase();
            if (!wordMap[wk]) wordMap[wk] = col;
          }
          if (Array.isArray(hit.forms)) {
            for (var fi = 0; fi < hit.forms.length; fi++) {
              var fk = String(hit.forms[fi] || '').toLowerCase();
              if (fk && !wordMap[fk]) wordMap[fk] = col;
            }
          }
        }
      } else if (!phraseMap[key]) {
        phraseMap[key] = true;
        phrases.push({ lower: key, color: col });
      }
    }
    phrases.sort(function (a, b) { return b.lower.length - a.lower.length; });
    return { wordMap: wordMap, phrases: phrases };
  }

  function splitLineByNotePhrases(str, phrases) {
    if (!phrases || !phrases.length || !str) return [{ text: str, noteStyle: null }];
    var lower = str.toLowerCase();
    var out = [];
    var pos = 0;
    while (pos < str.length) {
      var bestIdx = -1;
      var bestPhrase = null;
      for (var pi = 0; pi < phrases.length; pi++) {
        var ph = phrases[pi];
        var found = lower.indexOf(ph.lower, pos);
        if (found !== -1 && (bestIdx === -1 || found < bestIdx || (found === bestIdx && ph.lower.length > bestPhrase.lower.length))) {
          bestIdx = found;
          bestPhrase = ph;
        }
      }
      if (bestIdx === -1 || !bestPhrase) {
        out.push({ text: str.slice(pos), noteStyle: null });
        break;
      }
      if (bestIdx > pos) out.push({ text: str.slice(pos, bestIdx), noteStyle: null });
      out.push({
        text: str.slice(bestIdx, bestIdx + bestPhrase.lower.length),
        noteStyle: NOTE_HIGHLIGHT_COLORS[bestPhrase.color] || NOTE_HIGHLIGHT_COLORS.amber,
      });
      pos = bestIdx + bestPhrase.lower.length;
    }
    return out;
  }

  function drawHighlightedSpan(ctx, text, cx, y, fs, tw, col, softBg) {
    ctx.save();
    ctx.fillStyle = softBg;
    rr(ctx, cx - Math.round(fs * 0.14), y - Math.round(fs * 0.06), tw + Math.round(fs * 0.28), Math.round(fs * 1.24), Math.round(fs * 0.22));
    ctx.fill();
    ctx.fillStyle = col;
    ctx.fillRect(cx, y + Math.round(fs * 1.12), tw, Math.max(2, Math.round(fs * 0.08)));
    ctx.fillText(text, cx, y);
    ctx.restore();
  }

  function drawHighlightedLine(ctx, line, x, y, fs, fontWeight, fontFamily, baseColor, accentColor, accentSoft, vocabSet, pageHits, noteColorMap) {
    var wordMap = null;
    var phrases = null;
    if (noteColorMap && typeof noteColorMap === 'object') {
      if (noteColorMap.wordMap || noteColorMap.phrases) {
        wordMap = noteColorMap.wordMap || null;
        phrases = Array.isArray(noteColorMap.phrases) && noteColorMap.phrases.length ? noteColorMap.phrases : null;
      } else {
        wordMap = noteColorMap;
      }
    }
    var segments = phrases ? splitLineByNotePhrases(String(line || ''), phrases) : [{ text: String(line || ''), noteStyle: null }];
    var cx = x;
    ctx.textBaseline = 'top';
    for (var si = 0; si < segments.length; si++) {
      var seg = segments[si];
      if (!seg.text) continue;
      if (seg.noteStyle) {
        if (vocabSet && pageHits) {
          var subHits = extractVocabMatchesInText(seg.text, vocabSet);
          for (var hi = 0; hi < subHits.length; hi++) {
            if (subHits[hi] && subHits[hi].word && !pageHits[subHits[hi].word]) pageHits[subHits[hi].word] = subHits[hi];
          }
        }
        ctx.font = '700 ' + fs + 'px ' + fontFamily;
        var stw = ctx.measureText(seg.text).width;
        drawHighlightedSpan(ctx, seg.text, cx, y, fs, stw, seg.noteStyle.color, seg.noteStyle.soft);
        cx += stw;
        continue;
      }
      var tokens = seg.text.match(/[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]*|[^A-Za-zÀ-ÿ]+/g) || [seg.text];
      for (var i = 0; i < tokens.length; i++) {
        var tok = tokens[i];
        var isLatin = /^[A-Za-zÀ-ÿ]/.test(tok);
        var lower = isLatin ? tok.toLowerCase() : '';
        var hit = (isLatin && vocabSet) ? vocabSet[lower] : null;
        if (hit && pageHits && hit.word && !pageHits[hit.word]) pageHits[hit.word] = hit;
        var noteColKey = (isLatin && wordMap)
          ? (wordMap[lower] || (hit && hit.word ? wordMap[String(hit.word).toLowerCase()] : null))
          : null;
        var noteStyle = noteColKey ? NOTE_HIGHLIGHT_COLORS[noteColKey] : null;
        ctx.font = ((noteStyle || hit) ? '700 ' : fontWeight + ' ') + fs + 'px ' + fontFamily;
        var tw = ctx.measureText(tok).width;
        if (noteStyle) {
          drawHighlightedSpan(ctx, tok, cx, y, fs, tw, noteStyle.color, noteStyle.soft);
        } else if (hit) {
          drawHighlightedSpan(ctx, tok, cx, y, fs, tw, accentColor, accentSoft || 'rgba(0,122,255,0.16)');
        } else {
          ctx.fillStyle = baseColor;
          ctx.fillText(tok, cx, y);
        }
        cx += tw;
      }
    }
  }

  function pickNovelPanelVocab(blocks, vocabList, vocabSet, limit) {
    var maxItems = Math.max(1, limit | 0);
    var picked = [];
    var seen = Object.create(null);

    function pushItem(item, isNow) {
      if (!item || !item.word || picked.length >= maxItems) return;
      var k = String(item.word).toLowerCase();
      if (seen[k]) return;
      seen[k] = true;
      picked.push({
        word: item.word,
        phonetic: String(item.phonetic || '').trim(),
        meaning: String(item.meaning || '').trim(),
        isNow: Boolean(isNow),
        pinned: Boolean(item.pinned),
        state: item.state || '',
      });
    }

    function pushFromText(txt, isNow) {
      if (!txt || picked.length >= maxItems) return;
      var hits = extractVocabMatchesInText(txt, vocabSet);
      for (var i = 0; i < hits.length && picked.length < maxItems; i++) {
        pushItem(hits[i], isNow);
      }
    }

    // 1. Prioritize words appearing on the current page (marked isNow = true)
    if (Array.isArray(blocks)) {
      for (var bi = 0; bi < blocks.length && picked.length < maxItems; bi++) {
        if (blocks[bi].primary) pushFromText(blocks[bi].primary, true);
        if (blocks[bi].secondary) pushFromText(blocks[bi].secondary, true);
      }
    }

    // 2. Fill remaining slots from the book's filtered vocabMatches order
    for (var fi = 0; fi < vocabList.length && picked.length < maxItems; fi++) {
      pushItem(vocabList[fi], vocabList[fi].isNow);
    }
    return picked;
  }

  function renderNovelPage(ctx, W, H, theme, novel, settings) {
    W = Math.max(1, finiteNum(W, 1920));
    H = Math.max(1, finiteNum(H, 1080));
    var s = settings || {};
    var t = theme || {
      bg: '#f8fbff', bg2: '#dce7f0', ink: '#223242', sub: '#6a7f92',
      accent: '#3d7cf0', accentSoft: 'rgba(61,124,240,0.16)', line: 'rgba(30,45,61,0.11)',
    };
    var margin = Math.round(W * 0.065);
    var F = fontStack(s);
    drawBackground(ctx, W, H, t, s);
    drawCustomBlocks(ctx, W, H, t, s, margin);

    var dark = isThemeDark(t);
    var accent = t.accent || '#3d7cf0';
    var accentSoft = t.accentSoft || (dark ? 'rgba(122,162,247,0.18)' : 'rgba(61,124,240,0.15)');
    var primaryInk = ink(t, s) || (dark ? '#f2f5fc' : '#223242');
    var secondaryInk = subInk(t, s) || (dark ? '#93a0bd' : '#6a7f92');
    var lineCol = t.line || (dark ? 'rgba(242, 245, 252, 0.14)' : 'rgba(30, 45, 61, 0.11)');

    var glassPanelFill = dark ? 'rgba(20, 29, 48, 0.78)' : 'rgba(255, 255, 255, 0.74)';
    var glassStrongFill = dark ? 'rgba(14, 20, 36, 0.78)' : 'rgba(255, 255, 255, 0.80)';
    var glassWordFill = dark ? 'rgba(22, 32, 54, 0.90)' : 'rgba(255, 255, 255, 0.88)';
    var glassBorder = dark ? 'rgba(170, 198, 255, 0.22)' : 'rgba(18, 30, 52, 0.11)';
    var glassShadow = dark ? 'rgba(0, 0, 0, 0.42)' : 'rgba(15, 23, 42, 0.10)';

    var U = Math.min(W, H * (16 / 9));
    var n = novel || {};
    var title = n.title || '小说阅读';
    var chapter = n.chapterTitle || '';
    var pageNum = (Number(n.pageIndex) || 0) + 1;
    var totalPages = Math.max(1, Number(n.totalPages) || 1);
    var pct = Math.min(100, Math.round((pageNum / totalPages) * 100));
    var displayMode = n.displayMode || 'original';
    var origParas = Array.isArray(n.paragraphs) ? n.paragraphs : [];
    var transParas = Array.isArray(n.translatedParagraphs) ? n.translatedParagraphs : [];
    var pageNotes = Array.isArray(n.pageNotes) ? n.pageNotes.filter(Boolean) : [];

    var prefs = (s.podcastPrefs && typeof s.podcastPrefs === 'object') ? s.podcastPrefs : {};
    var bilingualOrder = (n.bilingualOrder === 'target-top' || n.bilingualOrder === 'original-top')
      ? n.bilingualOrder
      : (prefs.bilingualOrder === 'target-top' ? 'target-top' : 'original-top');

    // Build visible paragraph pairs based on displayMode
    var blocks = [];
    for (var pi = 0; pi < origParas.length; pi++) {
      var orig = origParas[pi] || '';
      var trans = transParas[pi] || '';
      if (displayMode === 'target') {
        blocks.push({ primary: trans || orig, secondary: '' });
      } else if (displayMode === 'bilingual') {
        if (bilingualOrder === 'target-top' && trans) {
          blocks.push({ primary: trans, secondary: orig });
        } else {
          blocks.push({ primary: orig, secondary: trans });
        }
      } else {
        blocks.push({ primary: orig, secondary: '' });
      }
    }

    var showVocabPanel = typeof n.showVocabPanel === 'boolean'
      ? n.showVocabPanel
      : (prefs.showVocabPanel !== false);
    var rawPos = (typeof n.vocabPanelPosition === 'string' && n.vocabPanelPosition)
      ? n.vocabPanelPosition
      : prefs.vocabPanelPosition;
    var vocabPos = (rawPos === 'left' || rawPos === 'bottom' || rawPos === 'right') ? rawPos : 'right';

    var vocabList = normalizeVocabList(n.vocabMatches || []);
    var vocabSet = buildVocabLookupSet(vocabList);
    var noteHighlight = buildNoteHighlightSpec(pageNotes, vocabSet);
    var hasVocabPanel = Boolean(showVocabPanel && vocabList.length > 0);
    var isSideLayout = Boolean(hasVocabPanel && (vocabPos === 'right' || vocabPos === 'left'));
    var isBottomLayout = Boolean(hasVocabPanel && vocabPos === 'bottom');

    var offX = Math.round(finiteNum(s.offWords && s.offWords.x, 0) * W);
    var offY = Math.round(finiteNum(s.offWords && s.offWords.y, 0) * H);

    var cardX, cardY, cardW, cardH;
    var panelX = 0, panelY = 0, panelW = 0, panelH = 0;
    var sideCards = null;
    var panelPadX = 0, panelPadY = 0, panelHeadH = 0, panelHeadGap = 0, panelCardGap = 0;
    var sideCardStyle = null;

    if (!hasVocabPanel) {
      cardW = Math.round(W - margin * 2);
      cardH = Math.round(H * 0.82);
      cardX = margin + offX;
      cardY = Math.round(H * 0.09) + offY;
    } else if (isSideLayout) {
      var safeTop = Math.round(H * 0.09);
      var safeBottom = Math.round(H * 0.09);
      var safeBandH = Math.max(160, H - safeTop - safeBottom);
      var gap = Math.round(W * 0.020);
      cardW = Math.round(W * 0.61);
      panelW = Math.round(W * 0.29);
      var nearMargin = Math.round(W * 0.032);
      var farSafeMargin = Math.max(nearMargin, W - nearMargin - cardW - gap - panelW);
      if (vocabPos === 'right') {
        cardX = nearMargin + offX;
        panelX = cardX + cardW + gap;
      } else {
        panelX = farSafeMargin + offX;
        cardX = panelX + panelW + gap;
      }
      cardH = safeBandH;
      cardY = safeTop + offY;

      // Pre-measure side vocab panel cards (up to 6, prioritizing current page words)
      panelPadX = Math.round(panelW * 0.052);
      panelPadY = Math.round(H * 0.021);
      var sideHeadFs = Math.max(14, Math.round(U * 0.0122));
      panelHeadH = Math.round(sideHeadFs * 1.65);
      panelHeadGap = Math.round(H * 0.014);
      panelCardGap = Math.round(H * 0.010);
      var cardPadX = Math.round(panelW * 0.042);
      var cardPadY = Math.max(8, Math.round(H * 0.0105));
      var wordFs = Math.max(15, Math.round(U * 0.0138));
      var phonFs = Math.max(11, Math.round(U * 0.0094));
      var meanFs = Math.max(12, Math.round(U * 0.0102));
      var meanLh = Math.round(meanFs * 1.34);
      var wordRowH = Math.round(wordFs * 1.24);
      var meanGap = Math.round(wordFs * 0.22);
      var panelInnerW = Math.max(40, panelW - panelPadX * 2);
      var cardInnerW = Math.max(30, panelInnerW - cardPadX * 2);
      var availListH = Math.max(80, safeBandH - panelPadY * 2 - panelHeadH - panelHeadGap);

      var pickedSide = pickNovelPanelVocab(blocks, vocabList, vocabSet, 6);
      ctx.font = '400 ' + meanFs + 'px ' + F;
      sideCards = pickedSide.map(function (item) {
        var mLines = wrapClampedLines(ctx, item.meaning || '目标词书核心词', cardInnerW, 2);
        var ch = cardPadY * 2 + wordRowH + meanGap + mLines.length * meanLh;
        return { item: item, meaningLines: mLines, h: ch };
      });
      function sumSideHeight(list) {
        var total = 0;
        for (var i = 0; i < list.length; i++) {
          total += list[i].h + (i > 0 ? panelCardGap : 0);
        }
        return total;
      }
      while (sideCards.length > 1 && sumSideHeight(sideCards) > availListH) {
        sideCards.pop();
      }
      if (sideCards.length === 1 && sideCards[0].h > availListH) {
        ctx.font = '400 ' + meanFs + 'px ' + F;
        sideCards[0].meaningLines = wrapClampedLines(ctx, sideCards[0].item.meaning || '目标词书核心词', cardInnerW, 1);
        sideCards[0].h = Math.min(availListH, cardPadY * 2 + wordRowH + meanGap + meanLh);
      }
      panelH = Math.min(safeBandH, panelPadY * 2 + panelHeadH + panelHeadGap + sumSideHeight(sideCards));
      panelY = Math.round(safeTop + (safeBandH - panelH) / 2) + offY;
      sideCardStyle = {
        headFs: sideHeadFs, cardPadX: cardPadX, cardPadY: cardPadY,
        wordFs: wordFs, phonFs: phonFs, meanFs: meanFs, meanLh: meanLh,
        cardR: Math.round(U * 0.0095),
      };
    } else {
      // bottom: reading card in upper ~60% height, horizontal vocab strip (~23.5%) below
      var sideM = Math.round(W * 0.055);
      cardW = Math.round(W - sideM * 2);
      panelW = cardW;
      var topM = Math.round(H * 0.068);
      cardH = Math.round(H * 0.60);
      var vGap = Math.round(H * 0.020);
      panelH = Math.round(H * 0.235);
      cardX = sideM + offX;
      cardY = topM + offY;
      panelX = sideM + offX;
      panelY = cardY + cardH + vGap;
    }

    // Translucent reading card surface so prose stays crisp over photos & textures
    drawGlassSurface(ctx, cardX, cardY, cardW, cardH, Math.round(U * 0.016), {
      fill: glassStrongFill,
      stroke: glassBorder,
      lineWidth: Math.max(1.5, U * 0.0011),
      shadowColor: glassShadow,
      shadowBlur: U * 0.022,
      shadowOffsetY: U * 0.008,
    });

    var padX = Math.round(cardW * (isSideLayout ? 0.048 : 0.052));
    var padY = Math.round(cardH * (isBottomLayout ? 0.055 : 0.055));
    var innerX = cardX + padX;
    var innerW = Math.max(80, cardW - padX * 2);
    var y = cardY + padY;

    // Header eyebrow + progress bar
    var metaFs = Math.max(15, Math.round(U * (isSideLayout ? 0.0132 : 0.0140)));
    ctx.textBaseline = 'top';
    ctx.font = '600 ' + metaFs + 'px ' + F;
    var headerRight = '第 ' + pageNum + ' / ' + totalPages + ' 页 · ' + pct + '%';
    var rw = ctx.measureText(headerRight).width;
    var headerLeftMaxW = Math.max(60, innerW - rw - Math.round(metaFs * 1.1));
    ctx.fillStyle = accent;
    var headerLeft = truncateText(ctx, title + (chapter ? ' · ' + chapter : ''), headerLeftMaxW);
    ctx.fillText(headerLeft, innerX, y);

    ctx.fillStyle = secondaryInk;
    ctx.fillText(headerRight, innerX + innerW - rw, y);
    y += Math.round(metaFs * 1.50);

    var barH = Math.max(3, Math.round(H * 0.0038));
    ctx.fillStyle = lineCol;
    rr(ctx, innerX, y, innerW, barH, barH / 2); ctx.fill();
    ctx.fillStyle = accent;
    rr(ctx, innerX, y, Math.max(barH * 2, Math.round(innerW * pct / 100)), barH, barH / 2); ctx.fill();
    y += Math.round(metaFs * 1.25);

    var hasNotesRow = pageNotes.length > 0;
    var footFs = Math.max(13, Math.round(metaFs * 0.92));
    var notesRowGap = Math.round(footFs * 1.48);
    var footerContentH = hasNotesRow ? (notesRowGap + Math.round(footFs * 1.30)) : Math.round(footFs * 1.30);
    var footerReserve = Math.max(
      Math.round(cardH * (hasNotesRow ? 0.135 : 0.09)),
      footerContentH + Math.round(footFs * 0.95)
    );
    var maxY = cardY + cardH - padY - footerReserve;
    var scale = Math.max(0.75, Math.min(1.4, finiteNum(s.fontScale, 1)));
    var baseRatio = displayMode === 'bilingual'
      ? (isSideLayout ? 0.0172 : (isBottomLayout ? 0.0168 : 0.0195))
      : (isSideLayout ? 0.0205 : (isBottomLayout ? 0.0195 : 0.0235));
    var startFs = Math.round(U * baseRatio * scale);
    var minFs = Math.max(10, Math.round(U * 0.0068));
    var stepFs = Math.max(1, Math.round(U * 0.0009));
    var primaryWeight = Math.min(700, Math.max(400, finiteNum(s.fontWeight, 500)));
    var pageHits = Object.create(null);

    // Unified wrap + exact vertical measurement (shared 1:1 with the draw loop, zero double-wrapping)
    function layoutBlocks(fsMain, fsSub, lhMainR, lhSubR, subGapR, paraGapR) {
      var lh1 = Math.max(fsMain + 2, Math.round(fsMain * lhMainR));
      var lh2 = Math.max(fsSub + 2, Math.round(fsSub * lhSubR));
      var subGap = Math.round(fsMain * subGapR);
      var paraGap = Math.round(fsMain * paraGapR);
      var items = [];
      var totalH = 0;
      for (var bi = 0; bi < blocks.length; bi++) {
        var blk = blocks[bi];
        ctx.font = primaryWeight + ' ' + fsMain + 'px ' + F;
        var lines1 = wrapStyledText(ctx, blk.primary, innerW);
        var lines2 = [];
        if (blk.secondary) {
          ctx.font = '400 ' + fsSub + 'px ' + F;
          lines2 = wrapStyledText(ctx, blk.secondary, innerW);
        }
        var gapAfterSub = lines2.length > 0 ? subGap : 0;
        var gapAfterBlock = (bi < blocks.length - 1) ? paraGap : 0;
        totalH += lines1.length * lh1;
        if (lines2.length > 0) {
          totalH += gapAfterSub + lines2.length * lh2;
        }
        totalH += gapAfterBlock;
        items.push({
          lines1: lines1,
          lines2: lines2,
          lh1: lh1,
          lh2: lh2,
          subGap: gapAfterSub,
          paraGap: gapAfterBlock,
        });
      }
      return { totalH: totalH, items: items };
    }

    var availTextH = Math.max(1, maxY - y);
    var spanFs = Math.max(1, startFs - minFs);
    function measureForFont(fsMain) {
      var fsSub = Math.max(9, Math.round(fsMain * 0.80));
      var tShrink = Math.max(0, Math.min(1, (startFs - fsMain) / spanFs));
      var lhMainR = 1.54 - 0.26 * tShrink;   // 1.54 -> 1.28
      var lhSubR = 1.48 - 0.22 * tShrink;    // 1.48 -> 1.26
      var subGapR = 0.20 - 0.08 * tShrink;   // 0.20 -> 0.12
      var paraGapR = 0.62 - 0.32 * tShrink;  // 0.62 -> 0.30
      var res = layoutBlocks(fsMain, fsSub, lhMainR, lhSubR, subGapR, paraGapR);
      res.fsMain = fsMain;
      res.fsSub = fsSub;
      return res;
    }

    var baseFs = startFs;
    var layout = measureForFont(baseFs);
    while (layout.totalH > availTextH && baseFs > minFs) {
      baseFs = Math.max(minFs, baseFs - stepFs);
      layout = measureForFont(baseFs);
    }
    baseFs = layout.fsMain;
    var subFs = layout.fsSub;

    for (var bIdx = 0; bIdx < layout.items.length; bIdx++) {
      var it = layout.items[bIdx];
      for (var li = 0; li < it.lines1.length; li++) {
        if (y + it.lh1 > maxY) break;
        drawHighlightedLine(ctx, it.lines1[li], innerX, y, baseFs, primaryWeight, F, primaryInk, accent, accentSoft, vocabSet, pageHits, noteHighlight);
        y += it.lh1;
      }
      if (it.lines2.length > 0) {
        y += it.subGap;
        for (var lj = 0; lj < it.lines2.length; lj++) {
          if (y + it.lh2 > maxY) break;
          drawHighlightedLine(ctx, it.lines2[lj], innerX, y, subFs, 400, F, secondaryInk, accent, accentSoft, vocabSet, pageHits, noteHighlight);
          y += it.lh2;
        }
      }
      y += it.paraGap;
      if (y > maxY) break;
    }

    // Footer inside reading card: optional page notes bar + matched-vocabulary glossary bar
    var footBottomY = cardY + cardH - padY - Math.round(footFs * 1.20);
    var footTopY = hasNotesRow ? (footBottomY - notesRowGap) : footBottomY;
    ctx.save();
    ctx.strokeStyle = lineCol;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(innerX, footTopY - Math.round(footFs * 0.55));
    ctx.lineTo(innerX + innerW, footTopY - Math.round(footFs * 0.55));
    ctx.stroke();
    ctx.restore();

    ctx.textBaseline = 'top';
    if (hasNotesRow) {
      var firstNote = pageNotes[0];
      var firstCol = (firstNote && NOTE_HIGHLIGHT_COLORS[firstNote.color]) ? NOTE_HIGHLIGHT_COLORS[firstNote.color] : NOTE_HIGHLIGHT_COLORS.amber;
      var firstWord = String((firstNote && firstNote.word) || '').trim();
      var firstBody = String((firstNote && (firstNote.note || firstNote.quote)) || '').replace(/\s+/g, ' ').trim();
      var firstSnippet = firstWord && firstBody
        ? (firstWord + '：' + firstBody)
        : (firstWord || firstBody);
      var noteSummary = '本页标注 ' + pageNotes.length + ' 条' + (firstSnippet ? ' · ' + firstSnippet : '');
      var dotR = Math.max(3, Math.round(footFs * 0.24));
      ctx.save();
      ctx.fillStyle = firstCol.color;
      ctx.beginPath();
      ctx.arc(innerX + dotR, footTopY + Math.round(footFs * 0.58), dotR, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      var noteTextX = innerX + dotR * 2 + Math.round(footFs * 0.45);
      var noteTextW = Math.max(40, innerW - (noteTextX - innerX));
      ctx.font = '600 ' + footFs + 'px ' + F;
      ctx.fillStyle = firstCol.color;
      ctx.fillText(truncateText(ctx, noteSummary, noteTextW), noteTextX, footTopY);
    }

    var hitList = Object.values(pageHits).slice(0, 4);
    ctx.font = '500 ' + footFs + 'px ' + F;
    if (hitList.length) {
      var summary = '★ 本页命中词书：' + hitList.map(function (h) {
        return h.word + (h.meaning ? ' ' + String(h.meaning).slice(0, 14) : '');
      }).join('   ·   ');
      ctx.fillStyle = accent;
      ctx.fillText(truncateText(ctx, summary, innerW), innerX, footBottomY);
    } else {
      ctx.fillStyle = secondaryInk;
      var fallbackHint = displayMode === 'bilingual' && !transParas.length
        ? '提示：点击「翻译本页」即可生成双语对照壁纸'
        : 'WordPaper · 沉浸式小说壁纸';
      ctx.fillText(truncateText(ctx, fallbackHint, innerW), innerX, footBottomY);
    }

    // ---- Draw 1:1 Real-Time Vocab Capture Glass Panel ----
    if (hasVocabPanel) {
      var panelR = Math.round(U * 0.0145);
      drawGlassSurface(ctx, panelX, panelY, panelW, panelH, panelR, {
        fill: glassPanelFill,
        stroke: glassBorder,
        lineWidth: Math.max(1.2, U * 0.0010),
        shadowColor: glassShadow,
        shadowBlur: U * 0.020,
        shadowOffsetY: U * 0.007,
      });

      if (isSideLayout && sideCards && sideCardStyle) {
        var pInnerX = panelX + panelPadX;
        var pInnerW = Math.max(40, panelW - panelPadX * 2);
        var headMidY = panelY + panelPadY + panelHeadH / 2;
        drawVocabPanelHeader(ctx, pInnerX, headMidY, pInnerW, sideCardStyle.headFs, U, F, n, dark, accent, accentSoft, secondaryInk);

        var cy = panelY + panelPadY + panelHeadH + panelHeadGap;
        for (var sci = 0; sci < sideCards.length; sci++) {
          var sc = sideCards[sci];
          drawVocabWordCard(ctx, pInnerX, cy, pInnerW, sc.h, sc.item, {
            U: U, F: F, accent: accent, accentSoft: accentSoft,
            primaryInk: primaryInk, secondaryInk: secondaryInk,
            cardFill: glassWordFill, cardBorder: lineCol,
            cardR: sideCardStyle.cardR,
            cardPadX: sideCardStyle.cardPadX, cardPadY: sideCardStyle.cardPadY,
            wordFs: sideCardStyle.wordFs, phonFs: sideCardStyle.phonFs, meanFs: sideCardStyle.meanFs,
            meanLh: sideCardStyle.meanLh,
            meaningLines: sc.meaningLines,
            allowStackedPhonetic: false,
          });
          cy += sc.h + panelCardGap;
        }
      } else if (isBottomLayout) {
        var bPadX = Math.round(panelW * 0.022);
        var bPadY = Math.round(panelH * 0.08);
        var bHeadFs = Math.max(14, Math.round(U * 0.0122));
        var bHeadH = Math.round(bHeadFs * 1.65);
        var bHeadGap = Math.round(panelH * 0.05);
        var bInnerX = panelX + bPadX;
        var bInnerW = Math.max(60, panelW - bPadX * 2);
        var bHeadMidY = panelY + bPadY + bHeadH / 2;
        drawVocabPanelHeader(ctx, bInnerX, bHeadMidY, bInnerW, bHeadFs, U, F, n, dark, accent, accentSoft, secondaryInk);

        var maxStrip = (W / H) >= 1.45 ? 5 : 4;
        var pickedBottom = pickNovelPanelVocab(blocks, vocabList, vocabSet, maxStrip);
        var slotCount = Math.max(Math.min(pickedBottom.length, maxStrip), Math.min(3, maxStrip));
        var hGap = Math.max(10, Math.round(U * 0.0085));
        var stripCardW = Math.floor((bInnerW - hGap * (slotCount - 1)) / slotCount);
        var stripCardY = panelY + bPadY + bHeadH + bHeadGap;
        var stripCardH = Math.max(56, (panelY + panelH - bPadY) - stripCardY);
        var stripCardPadX = Math.max(10, Math.round(stripCardW * 0.068));
        var stripCardPadY = Math.max(8, Math.round(stripCardH * 0.09));
        var stripWordFs = Math.max(14, Math.round(U * 0.0130));
        var stripPhonFs = Math.max(11, Math.round(U * 0.0088));
        var stripMeanFs = Math.max(12, Math.round(U * 0.0098));

        for (var bi = 0; bi < pickedBottom.length; bi++) {
          var bcx = bInnerX + bi * (stripCardW + hGap);
          drawVocabWordCard(ctx, bcx, stripCardY, stripCardW, stripCardH, pickedBottom[bi], {
            U: U, F: F, accent: accent, accentSoft: accentSoft,
            primaryInk: primaryInk, secondaryInk: secondaryInk,
            cardFill: glassWordFill, cardBorder: lineCol,
            cardR: Math.round(U * 0.0095),
            cardPadX: stripCardPadX, cardPadY: stripCardPadY,
            wordFs: stripWordFs, phonFs: stripPhonFs, meanFs: stripMeanFs,
            maxMeanLines: 3,
            allowStackedPhonetic: true,
          });
        }
      }
    }

    // Live drag feedback highlight when dragging in preview
    if (s.hl) {
      if (s.hl.kind === 'background') {
        drawBackgroundDragCue(ctx, W, H, t);
      } else if (s.hl.kind === 'words') {
        var bx0 = hasVocabPanel ? Math.min(cardX, panelX) : cardX;
        var by0 = hasVocabPanel ? Math.min(cardY, panelY) : cardY;
        var bx1 = hasVocabPanel ? Math.max(cardX + cardW, panelX + panelW) : (cardX + cardW);
        var by1 = hasVocabPanel ? Math.max(cardY + cardH, panelY + panelH) : (cardY + cardH);
        drawHlRect(ctx, t, bx0, by0, bx1 - bx0, by1 - by0);
      }
    }
  }

  /* ---------- PODCAST QUOTE / SUBTITLE CARD PAGE ---------- */
  function isThemeDark(theme) {
    if (!theme) return false;
    if (theme.dark) return true;
    var bg = String(theme.bg || '').trim();
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(bg);
    if (!m) return false;
    var hex = m[1];
    if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    var r = parseInt(hex.slice(0, 2), 16);
    var g = parseInt(hex.slice(2, 4), 16);
    var b = parseInt(hex.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) < 110;
  }

  function finiteNum(v, fallback) {
    var n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function truncateText(ctx, text, maxWidth) {
    var str = String(text || '').trim();
    if (!str || !(maxWidth > 0)) return '';
    if (ctx.measureText(str).width <= maxWidth) return str;
    var ell = '…';
    var ellW = ctx.measureText(ell).width;
    if (ellW >= maxWidth) return ell;
    var lo = 0, hi = str.length;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(str.slice(0, mid)).width + ellW <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    return (lo > 0 ? str.slice(0, lo).trimEnd() : str.slice(0, 1)) + ell;
  }

  function wrapClampedLines(ctx, text, maxWidth, maxLines) {
    var limit = Math.max(1, maxLines | 0);
    var raw = wrapStyledText(ctx, text, maxWidth);
    if (raw.length <= limit) return raw;
    var out = raw.slice(0, limit);
    var tail = raw[limit] || '';
    var sep = /^[\u3000-\u9fff\uf900-\ufaff]/.test(tail) ? '' : ' ';
    out[limit - 1] = truncateText(ctx, out[limit - 1] + sep + tail, maxWidth);
    return out;
  }

  function drawGlassSurface(ctx, x, y, w, h, r, opts) {
    if (!(w > 0 && h > 0)) return;
    var o = opts || {};
    ctx.save();
    if (o.shadowColor && o.shadowBlur > 0) {
      ctx.shadowColor = o.shadowColor;
      ctx.shadowBlur = px(ctx, o.shadowBlur);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = px(ctx, o.shadowOffsetY || 0);
    }
    ctx.fillStyle = o.fill || 'rgba(255,255,255,0.82)';
    rr(ctx, x, y, w, h, r);
    ctx.fill();
    ctx.restore();

    if (o.outerRingColor && o.outerRingWidth > 0) {
      var pad = Math.max(1, o.outerRingWidth * 0.5);
      ctx.save();
      ctx.strokeStyle = o.outerRingColor;
      ctx.lineWidth = o.outerRingWidth;
      rr(ctx, x - pad, y - pad, w + pad * 2, h + pad * 2, r + pad);
      ctx.stroke();
      ctx.restore();
    }

    if (o.stroke && o.lineWidth > 0) {
      ctx.save();
      ctx.strokeStyle = o.stroke;
      ctx.lineWidth = o.lineWidth;
      rr(ctx, x, y, w, h, r);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawPill(ctx, text, x, y, fs, weight, F, bgColor, textColor, borderColor, maxW) {
    var label = String(text || '').trim();
    if (!label) return { x: x, y: y, w: 0, h: 0 };
    var padX = Math.max(8, Math.round(fs * 0.62));
    var ph = Math.max(18, Math.round(fs * 1.62));
    ctx.font = (weight || 600) + ' ' + fs + 'px ' + F;
    var capW = (maxW && maxW > padX * 2) ? maxW : 0;
    if (capW) label = truncateText(ctx, label, capW - padX * 2);
    var tw = ctx.measureText(label).width;
    var pw = Math.ceil(tw + padX * 2);
    if (capW && pw > capW) pw = Math.floor(capW);
    ctx.save();
    ctx.fillStyle = bgColor;
    rr(ctx, x, y, pw, ph, ph / 2);
    ctx.fill();
    if (borderColor) {
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = Math.max(1, fs * 0.06);
      ctx.stroke();
    }
    ctx.fillStyle = textColor;
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + padX, y + ph / 2 + 0.5, Math.max(8, pw - padX * 2));
    ctx.restore();
    return { x: x, y: y, w: pw, h: ph };
  }

  function normalizeVocabList(rawList) {
    var out = [];
    var seen = Object.create(null);
    if (!Array.isArray(rawList)) return out;
    for (var i = 0; i < rawList.length; i++) {
      var it = rawList[i];
      if (!it) continue;
      var word = typeof it === 'string' ? it.trim() : String(it.word || '').trim();
      if (!word) continue;
      var key = word.toLowerCase();
      if (seen[key]) continue;
      seen[key] = true;
      if (typeof it === 'string') {
        out.push({ word: word, phonetic: '', meaning: '', forms: [word], isNow: false });
      } else {
        out.push({
          word: word,
          phonetic: String(it.phonetic || '').trim(),
          meaning: String(it.meaning || '').trim(),
          forms: Array.isArray(it.forms) ? it.forms : null,
          isNow: Boolean(it.isNow),
          pinned: Boolean(it.pinned),
          state: it.state || '',
        });
      }
    }
    return out;
  }

  function extractVocabMatchesInText(text, vocabSet) {
    var found = [];
    var seen = Object.create(null);
    var str = String(text || '');
    if (!str || !vocabSet) return found;
    var re = /[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'-]*/g;
    var m;
    while ((m = re.exec(str)) !== null) {
      var hit = vocabSet[m[0].toLowerCase()];
      if (!hit || !hit.word) continue;
      var k = String(hit.word).toLowerCase();
      if (seen[k]) continue;
      seen[k] = true;
      found.push(hit);
    }
    return found;
  }

  function pickPodcastPanelVocab(p, vocabList, vocabSet, limit) {
    var maxItems = Math.max(1, limit | 0);
    var picked = [];
    var seen = Object.create(null);

    function pushItem(item, isNow) {
      if (!item || !item.word || picked.length >= maxItems) return;
      var k = String(item.word).toLowerCase();
      if (seen[k]) return;
      seen[k] = true;
      picked.push({
        word: item.word,
        phonetic: String(item.phonetic || '').trim(),
        meaning: String(item.meaning || '').trim(),
        isNow: Boolean(isNow),
        pinned: Boolean(item.pinned),
        state: item.state || '',
      });
    }

    function pushFromText(txt, isNow) {
      if (!txt || picked.length >= maxItems) return;
      var hits = extractVocabMatchesInText(txt, vocabSet);
      for (var i = 0; i < hits.length && picked.length < maxItems; i++) {
        pushItem(hits[i], isNow);
      }
    }

    // 1. Prefer words appearing in the current cue first (marked isNow = true)
    if (!p.adBreak && !p.adSkipping) {
      var curTexts = [];
      if (p.currentText) curTexts.push(p.currentText);
      if (p.primary && p.primary !== p.currentText) curTexts.push(p.primary);
      if (p.secondary) curTexts.push(p.secondary);
      for (var ci = 0; ci < curTexts.length && picked.length < maxItems; ci++) {
        pushFromText(curTexts[ci], true);
      }
      if (picked.length < maxItems && curTexts.length) {
        var joinedCur = curTexts.join(' ');
        for (var vi = 0; vi < vocabList.length && picked.length < maxItems; vi++) {
          var vw = vocabList[vi].word;
          if (/[^\x00-\x7f]/.test(vw) && joinedCur.indexOf(vw) !== -1) {
            pushItem(vocabList[vi], true);
          }
        }
      }
    }

    // 2. Then nearby cues if provided (mirroring desktop-live-wallpaper.html)
    if (picked.length < maxItems && Array.isArray(p.nearbyTexts)) {
      for (var ni = 0; ni < p.nearbyTexts.length && picked.length < maxItems; ni++) {
        pushFromText(p.nearbyTexts[ni], false);
      }
    }
    if (picked.length < maxItems && Array.isArray(p.cues) && p.cues.length) {
      var cIdx = Number.isFinite(Number(p.cueIndex)) ? (Number(p.cueIndex) | 0) : 0;
      for (var d = 1; d <= 12 && picked.length < maxItems; d++) {
        if (p.cues[cIdx + d] && p.cues[cIdx + d].text) pushFromText(p.cues[cIdx + d].text, false);
        if (picked.length < maxItems && p.cues[cIdx - d] && p.cues[cIdx - d].text) pushFromText(p.cues[cIdx - d].text, false);
      }
    }

    // 3. Fill remaining slots from filtered vocabMatches order
    for (var fi = 0; fi < vocabList.length && picked.length < maxItems; fi++) {
      pushItem(vocabList[fi], vocabList[fi].isNow);
    }
    return picked;
  }

  function drawVocabPanelHeader(ctx, innerX, headMidY, innerW, headFs, U, F, p, dark, accent, accentSoft, secondaryInk) {
    ctx.textBaseline = 'middle';
    ctx.font = '700 ' + headFs + 'px ' + F;
    ctx.fillStyle = accent;
    var panelTitle = '词书实时捕捉';
    ctx.fillText(panelTitle, innerX, headMidY);
    var titleW = ctx.measureText(panelTitle).width;

    var badgeFs = Math.max(12, Math.round(U * 0.0098));
    var badgePadX = Math.max(8, Math.round(badgeFs * 0.62));
    var badgeH = Math.max(18, Math.round(badgeFs * 1.62));
    var badgeY = Math.round(headMidY - badgeH / 2);
    var minGap = Math.round(headFs * 0.55);
    var availBadgeW = Math.max(0, innerW - titleW - minGap);
    var libLabel = String(p.vocabLibraryLabel || '词书').trim() || '词书';
    var filterLabel = String(p.vocabFilterLabel || '').trim();
    var rightCursor = innerX + innerW;

    if (availBadgeW >= badgeFs * 2.2) {
      ctx.font = '700 ' + badgeFs + 'px ' + F;
      var libMaxW = filterLabel ? Math.max(Math.round(availBadgeW * 0.42), badgeFs * 3.5) : availBadgeW;
      libMaxW = Math.min(availBadgeW, libMaxW);
      var libText = truncateText(ctx, libLabel, Math.max(16, libMaxW - badgePadX * 2));
      var libW = Math.min(availBadgeW, Math.ceil(ctx.measureText(libText).width + badgePadX * 2));
      var libX = rightCursor - libW;
      drawPill(ctx, libText, libX, badgeY, badgeFs, 700, F, accentSoft, accent, null, libW);
      rightCursor = libX - Math.round(badgeFs * 0.42);

      var remBadgeW = rightCursor - (innerX + titleW + minGap);
      if (filterLabel && remBadgeW >= badgeFs * 2.8) {
        ctx.font = '600 ' + badgeFs + 'px ' + F;
        var flText = truncateText(ctx, filterLabel, Math.max(16, remBadgeW - badgePadX * 2));
        var flW = Math.min(remBadgeW, Math.ceil(ctx.measureText(flText).width + badgePadX * 2));
        var flX = rightCursor - flW;
        var flBg = dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(18, 30, 52, 0.06)';
        var flBorder = dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(18, 30, 52, 0.10)';
        drawPill(ctx, flText, flX, badgeY, badgeFs, 600, F, flBg, secondaryInk, flBorder, flW);
      }
    }
    ctx.textBaseline = 'top';
  }

  function drawVocabWordCard(ctx, cx, cy, cw, ch, item, opts) {
    var r = opts.cardR;
    var isNow = Boolean(item.isNow);
    drawGlassSurface(ctx, cx, cy, cw, ch, r, {
      fill: opts.cardFill,
      stroke: isNow ? opts.accent : opts.cardBorder,
      lineWidth: isNow ? Math.max(1.5, opts.U * 0.0012) : Math.max(1, opts.U * 0.0008),
      outerRingColor: isNow ? opts.accentSoft : null,
      outerRingWidth: isNow ? Math.max(2.5, opts.U * 0.0022) : 0,
    });

    var ix = cx + opts.cardPadX;
    var iy = cy + opts.cardPadY;
    var iw = Math.max(24, cw - opts.cardPadX * 2);
    var wordFs = opts.wordFs;
    var phonFs = opts.phonFs;
    var meanFs = opts.meanFs;
    var monoF = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';

    ctx.textBaseline = 'top';
    ctx.font = '700 ' + wordFs + 'px ' + opts.F;
    var wordText = item.word || '';
    var phonText = item.phonetic || '';
    var phonW = 0;
    if (phonText) {
      ctx.font = '400 ' + phonFs + 'px ' + monoF;
      phonW = ctx.measureText(phonText).width;
    }

    ctx.font = '700 ' + wordFs + 'px ' + opts.F;
    var rawWordW = ctx.measureText(wordText).width;
    var rowGap = Math.round(wordFs * 0.45);
    var phonInline = Boolean(phonText && rawWordW + rowGap + Math.min(phonW, iw * 0.48) <= iw);
    var wordMaxW = phonInline ? Math.max(Math.round(iw * 0.45), iw - Math.min(phonW, Math.round(iw * 0.48)) - rowGap) : iw;
    var drawnWord = truncateText(ctx, wordText, wordMaxW);
    var drawnWordW = ctx.measureText(drawnWord).width;
    ctx.fillStyle = isNow ? opts.accent : opts.primaryInk;
    ctx.fillText(drawnWord, ix, iy);

    var curY = iy + Math.round(wordFs * 1.24);
    if (phonText && phonInline) {
      var availPhonW = iw - drawnWordW - rowGap;
      if (availPhonW >= phonFs * 2.2) {
        ctx.font = '400 ' + phonFs + 'px ' + monoF;
        var pStr = truncateText(ctx, phonText, availPhonW);
        var pTw = ctx.measureText(pStr).width;
        ctx.fillStyle = opts.secondaryInk;
        ctx.fillText(pStr, ix + iw - pTw, iy + Math.round((wordFs - phonFs) * 0.72));
      }
    } else if (phonText && opts.allowStackedPhonetic) {
      ctx.font = '400 ' + phonFs + 'px ' + monoF;
      var pStack = truncateText(ctx, phonText, iw);
      ctx.fillStyle = opts.secondaryInk;
      ctx.fillText(pStack, ix, curY);
      curY += Math.round(phonFs * 1.32);
    }

    curY += Math.round(wordFs * 0.22);
    var meanLh = opts.meanLh || Math.round(meanFs * 1.34);
    var availMeanH = Math.max(meanLh, (cy + ch - opts.cardPadY) - curY);
    var maxLines = opts.meaningLines ? opts.meaningLines.length : Math.max(1, Math.min(opts.maxMeanLines || 2, Math.floor(availMeanH / meanLh)));
    ctx.font = '400 ' + meanFs + 'px ' + opts.F;
    var lines = opts.meaningLines || wrapClampedLines(ctx, item.meaning || '目标词书核心词', iw, maxLines);
    ctx.fillStyle = opts.secondaryInk;
    for (var li = 0; li < lines.length; li++) {
      if (curY + meanFs > cy + ch - Math.round(opts.cardPadY * 0.5)) break;
      ctx.fillText(lines[li], ix, curY);
      curY += meanLh;
    }
  }

  function renderPodcastPage(ctx, W, H, theme, podcast, settings) {
    W = Math.max(1, finiteNum(W, 1920));
    H = Math.max(1, finiteNum(H, 1080));
    var s = settings || {};
    var t = theme || {
      bg: '#f8fbff', bg2: '#dce7f0', ink: '#223242', sub: '#6a7f92',
      accent: '#3d7cf0', accentSoft: 'rgba(61,124,240,0.16)', line: 'rgba(30,45,61,0.11)',
    };
    var p = podcast || {};
    var margin = Math.round(W * 0.08);
    var F = fontStack(s);
    drawBackground(ctx, W, H, t, s);
    drawCustomBlocks(ctx, W, H, t, s, margin);

    var dark = isThemeDark(t);
    var accent = t.accent || '#3d7cf0';
    var accentSoft = t.accentSoft || (dark ? 'rgba(122,162,247,0.18)' : 'rgba(61,124,240,0.15)');
    var primaryInk = ink(t, s) || (dark ? '#f2f5fc' : '#223242');
    var secondaryInk = subInk(t, s) || (dark ? '#93a0bd' : '#6a7f92');
    var lineCol = t.line || (dark ? 'rgba(242, 245, 252, 0.14)' : 'rgba(30, 45, 61, 0.11)');

    var glassPanelFill = dark ? 'rgba(20, 29, 48, 0.78)' : 'rgba(255, 255, 255, 0.74)';
    var glassStrongFill = dark ? 'rgba(22, 32, 54, 0.90)' : 'rgba(255, 255, 255, 0.88)';
    var glassBorder = dark ? 'rgba(170, 198, 255, 0.22)' : 'rgba(18, 30, 52, 0.11)';
    var glassShadow = dark ? 'rgba(0, 0, 0, 0.42)' : 'rgba(15, 23, 42, 0.10)';

    var U = Math.min(W, H * (16 / 9));
    var offX = Math.round(finiteNum(s.offWords && s.offWords.x, 0) * W);
    var offY = Math.round(finiteNum(s.offWords && s.offWords.y, 0) * H);

    var prefs = (s.podcastPrefs && typeof s.podcastPrefs === 'object') ? s.podcastPrefs : {};
    var showVocabPanel = typeof p.showVocabPanel === 'boolean'
      ? p.showVocabPanel
      : (prefs.showVocabPanel !== false);
    var rawPos = (typeof p.vocabPanelPosition === 'string' && p.vocabPanelPosition)
      ? p.vocabPanelPosition
      : prefs.vocabPanelPosition;
    var vocabPos = (rawPos === 'left' || rawPos === 'bottom' || rawPos === 'right') ? rawPos : 'right';

    var vocabList = normalizeVocabList(p.vocabMatches);
    var vocabSet = buildVocabLookupSet(vocabList);
    var hasVocabPanel = Boolean(showVocabPanel && vocabList.length > 0);
    var isSideLayout = Boolean(hasVocabPanel && (vocabPos === 'right' || vocabPos === 'left'));
    var isBottomLayout = Boolean(hasVocabPanel && vocabPos === 'bottom');

    // Compute stage geometry (main subtitle card + optional vocab panel)
    var cardX, cardY, cardW, cardH;
    var panelX = 0, panelY = 0, panelW = 0, panelH = 0;
    var sideCards = null;
    var panelPadX = 0, panelPadY = 0, panelHeadH = 0, panelHeadGap = 0, panelCardGap = 0;
    var sideCardStyle = null;

    if (!hasVocabPanel) {
      cardW = Math.round(W - margin * 2);
      cardH = Math.round(H * 0.56);
      cardX = margin + offX;
      cardY = Math.round((H - cardH) / 2) + offY;
    } else if (isSideLayout) {
      var safeTop = Math.round(H * 0.13);
      var safeBottom = Math.round(H * 0.11);
      var safeBandH = Math.max(120, H - safeTop - safeBottom);
      var gap = Math.round(W * 0.020);
      cardW = Math.round(W * 0.605);
      panelW = Math.round(W * 0.295);
      var nearMargin = Math.round(W * 0.032);
      var farSafeMargin = Math.max(nearMargin, W - nearMargin - cardW - gap - panelW);
      if (vocabPos === 'right') {
        cardX = nearMargin + offX;
        panelX = cardX + cardW + gap;
      } else {
        panelX = farSafeMargin + offX;
        cardX = panelX + panelW + gap;
      }
      cardH = Math.round(H * 0.56);
      cardY = Math.round(safeTop + (safeBandH - cardH) / 2) + offY;

      // Pre-measure vertical vocab panel cards so 5-6 cards fit cleanly inside safeBandH
      panelPadX = Math.round(panelW * 0.052);
      panelPadY = Math.round(H * 0.021);
      var sideHeadFs = Math.max(14, Math.round(U * 0.0122));
      panelHeadH = Math.round(sideHeadFs * 1.65);
      panelHeadGap = Math.round(H * 0.014);
      panelCardGap = Math.round(H * 0.010);
      var cardPadX = Math.round(panelW * 0.042);
      var cardPadY = Math.max(8, Math.round(H * 0.0105));
      var wordFs = Math.max(15, Math.round(U * 0.0138));
      var phonFs = Math.max(11, Math.round(U * 0.0094));
      var meanFs = Math.max(12, Math.round(U * 0.0102));
      var meanLh = Math.round(meanFs * 1.34);
      var wordRowH = Math.round(wordFs * 1.24);
      var meanGap = Math.round(wordFs * 0.22);
      var panelInnerW = Math.max(40, panelW - panelPadX * 2);
      var cardInnerW = Math.max(30, panelInnerW - cardPadX * 2);
      var availListH = Math.max(80, safeBandH - panelPadY * 2 - panelHeadH - panelHeadGap);

      var pickedSide = pickPodcastPanelVocab(p, vocabList, vocabSet, 6);
      ctx.font = '400 ' + meanFs + 'px ' + F;
      sideCards = pickedSide.map(function (item) {
        var mLines = wrapClampedLines(ctx, item.meaning || '目标词书核心词', cardInnerW, 2);
        var ch = cardPadY * 2 + wordRowH + meanGap + mLines.length * meanLh;
        return { item: item, meaningLines: mLines, h: ch };
      });
      function sumSideHeight(list) {
        var total = 0;
        for (var i = 0; i < list.length; i++) {
          total += list[i].h + (i > 0 ? panelCardGap : 0);
        }
        return total;
      }
      while (sideCards.length > 1 && sumSideHeight(sideCards) > availListH) {
        sideCards.pop();
      }
      if (sideCards.length === 1 && sideCards[0].h > availListH) {
        ctx.font = '400 ' + meanFs + 'px ' + F;
        sideCards[0].meaningLines = wrapClampedLines(ctx, sideCards[0].item.meaning || '目标词书核心词', cardInnerW, 1);
        sideCards[0].h = Math.min(availListH, cardPadY * 2 + wordRowH + meanGap + meanLh);
      }
      panelH = Math.min(safeBandH, panelPadY * 2 + panelHeadH + panelHeadGap + sumSideHeight(sideCards));
      panelY = Math.round(safeTop + (safeBandH - panelH) / 2) + offY;
      sideCardStyle = {
        headFs: sideHeadFs, cardPadX: cardPadX, cardPadY: cardPadY,
        wordFs: wordFs, phonFs: phonFs, meanFs: meanFs, meanLh: meanLh,
        cardR: Math.round(U * 0.0095),
      };
    } else {
      // bottom: subtitle card centered in upper ~56% height, horizontal vocab strip below
      var sideM = Math.round(W * 0.068);
      cardW = Math.round(W - sideM * 2);
      panelW = cardW;
      var topM = Math.round(H * 0.085);
      cardH = Math.round(H * 0.475);
      var vGap = Math.round(H * 0.026);
      panelH = Math.round(H * 0.285);
      cardX = sideM + offX;
      cardY = topM + offY;
      panelX = sideM + offX;
      panelY = cardY + cardH + vGap;
    }

    // ---- Draw Main Subtitle Card ----
    var cardR = Math.round(U * 0.016);
    drawGlassSurface(ctx, cardX, cardY, cardW, cardH, cardR, {
      fill: glassStrongFill,
      stroke: glassBorder,
      lineWidth: Math.max(1.5, U * 0.0011),
      shadowColor: glassShadow,
      shadowBlur: U * 0.022,
      shadowOffsetY: U * 0.008,
    });

    // Left accent bar (mirrors desktop-live-wallpaper.html .active-card::before)
    var isAdSkipping = Boolean(p.adSkipping);
    var isAdBreak = Boolean(p.adBreak);
    var adAmber = '#f59e0b';
    var adAmberSoft = dark ? 'rgba(245, 158, 11, 0.20)' : 'rgba(245, 158, 11, 0.14)';
    var barW = Math.max(4, Math.round(U * 0.0032));
    var barInset = Math.max(14, Math.round(cardR * 0.85));
    ctx.save();
    ctx.fillStyle = (isAdSkipping || isAdBreak) ? adAmber : accent;
    rr(ctx, cardX + Math.max(1, Math.round(barW * 0.25)), cardY + barInset, barW, Math.max(16, cardH - barInset * 2), barW / 2);
    ctx.fill();
    ctx.restore();

    var padX = Math.round(cardW * (isSideLayout ? 0.056 : 0.058));
    var padY = Math.round(cardH * (isBottomLayout ? 0.092 : 0.105));
    var innerX = cardX + padX;
    var innerW = Math.max(40, cardW - padX * 2);
    var y = cardY + padY;
    var metaFs = Math.max(15, Math.round(U * (isSideLayout ? 0.0138 : 0.015)));
    ctx.textBaseline = 'top';

    // Header right: timeLabel + optional transient adSkipNotice pill
    var headerRightUsed = 0;
    if (p.timeLabel) {
      ctx.font = '600 ' + metaFs + 'px ' + F;
      var timeStr = String(p.timeLabel);
      var tw = ctx.measureText(timeStr).width;
      ctx.fillStyle = secondaryInk;
      ctx.fillText(timeStr, innerX + innerW - tw, y);
      headerRightUsed = tw + Math.round(metaFs * 0.8);
    }
    if (!isAdSkipping && !isAdBreak && p.adSkipNotice) {
      var nFs = Math.max(12, Math.round(metaFs * 0.78));
      var nPadX = Math.max(8, Math.round(nFs * 0.62));
      var nMaxW = Math.round(innerW * 0.42);
      ctx.font = '600 ' + nFs + 'px ' + F;
      var nLabel = truncateText(ctx, String(p.adSkipNotice), Math.max(20, nMaxW - nPadX * 2));
      var nW = Math.min(nMaxW, Math.ceil(ctx.measureText(nLabel).width + nPadX * 2));
      var nH = Math.max(18, Math.round(nFs * 1.62));
      var nX = innerX + innerW - headerRightUsed - nW;
      if (nX > innerX + innerW * 0.36) {
        drawPill(ctx, nLabel, nX, Math.round(y + (metaFs - nH) / 2), nFs, 600, F, accentSoft, accent, null, nW);
        headerRightUsed += nW + Math.round(metaFs * 0.7);
      }
    }

    // Header left: showTitle · title
    ctx.font = '600 ' + metaFs + 'px ' + F;
    ctx.fillStyle = accent;
    var headerTitle = (p.showTitle || '播客') + (p.title ? ' · ' + p.title : '');
    var maxHeaderLeftW = Math.max(40, innerW - headerRightUsed);
    ctx.fillText(truncateText(ctx, headerTitle, maxHeaderLeftW), innerX, y);
    y += Math.round(metaFs * 2.05);

    var footerReserve = Math.round(metaFs * 1.9);
    var bodyBottom = cardY + cardH - padY - footerReserve;
    var availBodyH = Math.max(40, bodyBottom - y);
    var fontScale = Math.max(0.75, Math.min(1.35, finiteNum(s.fontScale, 1)));
    var pageHits = Object.create(null);

    if (isAdSkipping || isAdBreak) {
      var noticePillFs = Math.max(13, Math.round(U * 0.0112));
      var pillLabel = isAdSkipping ? '自动跳过动态广告' : '动态插播广告';
      var pillRes = drawPill(ctx, pillLabel, innerX, y, noticePillFs, 700, F, adAmberSoft, adAmber, dark ? 'rgba(245,158,11,0.34)' : 'rgba(245,158,11,0.28)', innerW);
      y += pillRes.h + Math.round(metaFs * 0.85);

      var adHeadFs = Math.max(18, Math.round(U * (isSideLayout ? 0.023 : 0.026)));
      var adSubFs = Math.max(14, Math.round(U * (isSideLayout ? 0.0155 : 0.0175)));
      var adHeadline = isAdSkipping ? '正在无缝跳过动态广告…' : '动态插播广告中';
      var adSub = isAdSkipping
        ? '正在精准定位广告终点并无缝衔接下一句官方字幕'
        : '检测到动态广告片段，广告结束后将自动精准同步官方字幕';

      ctx.textBaseline = 'top';
      ctx.font = '700 ' + adHeadFs + 'px ' + F;
      ctx.fillStyle = primaryInk;
      var adLines = wrapStyledText(ctx, adHeadline, innerW).slice(0, 2);
      for (var ai = 0; ai < adLines.length; ai++) {
        ctx.fillText(adLines[ai], innerX, y);
        y += Math.round(adHeadFs * 1.44);
      }
      y += Math.round(adHeadFs * 0.25);
      ctx.font = '400 ' + adSubFs + 'px ' + F;
      ctx.fillStyle = secondaryInk;
      var adSubLines = wrapStyledText(ctx, adSub, innerW).slice(0, 3);
      for (var asi = 0; asi < adSubLines.length; asi++) {
        if (y + adSubFs > cardY + cardH - padY) break;
        ctx.fillText(adSubLines[asi], innerX, y);
        y += Math.round(adSubFs * 1.48);
      }
    } else {
      var primaryText = String(p.primary || '正在播放播客…');
      var secondaryText = String(p.secondary || '');
      var baseMainRatio = !hasVocabPanel ? 0.027 : (isBottomLayout ? 0.0245 : 0.0235);
      var baseSubRatio = !hasVocabPanel ? 0.020 : (isBottomLayout ? 0.018 : 0.0175);
      var mainFs = Math.max(16, Math.round(U * baseMainRatio * fontScale));
      var subFs = Math.max(13, Math.round(U * baseSubRatio * fontScale));
      var minMainFs = Math.max(14, Math.round(U * 0.0145));
      var mainLines = [], subLines = [], totalTextH = 0;

      for (var tries = 0; tries < 18; tries++) {
        ctx.font = '700 ' + mainFs + 'px ' + F;
        mainLines = wrapStyledText(ctx, primaryText, innerW).slice(0, 4);
        totalTextH = mainLines.length * Math.round(mainFs * 1.48);
        if (secondaryText) {
          ctx.font = '400 ' + subFs + 'px ' + F;
          subLines = wrapStyledText(ctx, secondaryText, innerW).slice(0, 4);
          totalTextH += Math.round(mainFs * 0.40) + subLines.length * Math.round(subFs * 1.44);
        } else {
          subLines = [];
        }
        if (totalTextH <= availBodyH || mainFs <= minMainFs) break;
        mainFs = Math.max(minMainFs, mainFs - Math.max(1, Math.round(U * 0.0014)));
        subFs = Math.max(12, Math.round(mainFs * 0.74));
      }

      if (totalTextH < availBodyH) {
        y += Math.round((availBodyH - totalTextH) * 0.34);
      }
      var mainLh = Math.round(mainFs * 1.48);
      for (var mi = 0; mi < mainLines.length; mi++) {
        drawHighlightedLine(ctx, mainLines[mi], innerX, y, mainFs, 700, F, primaryInk, accent, accentSoft, vocabSet, pageHits);
        y += mainLh;
      }
      if (subLines.length) {
        y += Math.round(mainFs * 0.40);
        var subLh = Math.round(subFs * 1.44);
        for (var si = 0; si < subLines.length; si++) {
          if (y + subFs > bodyBottom + Math.round(metaFs * 0.6)) break;
          drawHighlightedLine(ctx, subLines[si], innerX, y, subFs, 400, F, secondaryInk, accent, accentSoft, vocabSet, pageHits);
          y += subLh;
        }
      }

      var hits = Object.values(pageHits).slice(0, 4);
      if (hits.length) {
        var footFs = Math.max(13, Math.round(metaFs * 0.92));
        var fy = cardY + cardH - padY - Math.round(footFs * 1.15);
        ctx.save();
        ctx.strokeStyle = lineCol;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(innerX, fy - Math.round(footFs * 0.55));
        ctx.lineTo(innerX + innerW, fy - Math.round(footFs * 0.55));
        ctx.stroke();
        ctx.restore();
        ctx.textBaseline = 'top';
        ctx.font = '600 ' + footFs + 'px ' + F;
        ctx.fillStyle = accent;
        var hitText = '★ 词书命中：' + hits.map(function (h) {
          return h.word + (h.meaning ? ' ' + String(h.meaning).slice(0, 12) : '');
        }).join(' · ');
        ctx.fillText(truncateText(ctx, hitText, innerW), innerX, fy);
      }
    }

    // ---- Draw Real-Time Vocab Capture Glass Panel ----
    if (hasVocabPanel) {
      var panelR = Math.round(U * 0.0145);
      drawGlassSurface(ctx, panelX, panelY, panelW, panelH, panelR, {
        fill: glassPanelFill,
        stroke: glassBorder,
        lineWidth: Math.max(1.2, U * 0.0010),
        shadowColor: glassShadow,
        shadowBlur: U * 0.020,
        shadowOffsetY: U * 0.007,
      });

      if (isSideLayout && sideCards && sideCardStyle) {
        var pInnerX = panelX + panelPadX;
        var pInnerW = Math.max(40, panelW - panelPadX * 2);
        var headMidY = panelY + panelPadY + panelHeadH / 2;
        drawVocabPanelHeader(ctx, pInnerX, headMidY, pInnerW, sideCardStyle.headFs, U, F, p, dark, accent, accentSoft, secondaryInk);

        var cy = panelY + panelPadY + panelHeadH + panelHeadGap;
        for (var sci = 0; sci < sideCards.length; sci++) {
          var sc = sideCards[sci];
          drawVocabWordCard(ctx, pInnerX, cy, pInnerW, sc.h, sc.item, {
            U: U, F: F, accent: accent, accentSoft: accentSoft,
            primaryInk: primaryInk, secondaryInk: secondaryInk,
            cardFill: glassStrongFill, cardBorder: lineCol,
            cardR: sideCardStyle.cardR,
            cardPadX: sideCardStyle.cardPadX, cardPadY: sideCardStyle.cardPadY,
            wordFs: sideCardStyle.wordFs, phonFs: sideCardStyle.phonFs, meanFs: sideCardStyle.meanFs,
            meanLh: sideCardStyle.meanLh,
            meaningLines: sc.meaningLines,
            allowStackedPhonetic: false,
          });
          cy += sc.h + panelCardGap;
        }
      } else if (isBottomLayout) {
        var bPadX = Math.round(panelW * 0.022);
        var bPadY = Math.round(panelH * 0.075);
        var bHeadFs = Math.max(14, Math.round(U * 0.0122));
        var bHeadH = Math.round(bHeadFs * 1.65);
        var bHeadGap = Math.round(panelH * 0.048);
        var bInnerX = panelX + bPadX;
        var bInnerW = Math.max(60, panelW - bPadX * 2);
        var bHeadMidY = panelY + bPadY + bHeadH / 2;
        drawVocabPanelHeader(ctx, bInnerX, bHeadMidY, bInnerW, bHeadFs, U, F, p, dark, accent, accentSoft, secondaryInk);

        var maxStrip = (W / H) >= 1.45 ? 5 : 4;
        var pickedBottom = pickPodcastPanelVocab(p, vocabList, vocabSet, maxStrip);
        var slotCount = Math.max(Math.min(pickedBottom.length, maxStrip), Math.min(3, maxStrip));
        var hGap = Math.max(10, Math.round(U * 0.0085));
        var stripCardW = Math.floor((bInnerW - hGap * (slotCount - 1)) / slotCount);
        var stripCardY = panelY + bPadY + bHeadH + bHeadGap;
        var stripCardH = Math.max(60, (panelY + panelH - bPadY) - stripCardY);
        var stripCardPadX = Math.max(10, Math.round(stripCardW * 0.068));
        var stripCardPadY = Math.max(10, Math.round(stripCardH * 0.095));
        var stripWordFs = Math.max(15, Math.round(U * 0.0132));
        var stripPhonFs = Math.max(11, Math.round(U * 0.0090));
        var stripMeanFs = Math.max(12, Math.round(U * 0.0100));

        for (var bi = 0; bi < pickedBottom.length; bi++) {
          var bcx = bInnerX + bi * (stripCardW + hGap);
          drawVocabWordCard(ctx, bcx, stripCardY, stripCardW, stripCardH, pickedBottom[bi], {
            U: U, F: F, accent: accent, accentSoft: accentSoft,
            primaryInk: primaryInk, secondaryInk: secondaryInk,
            cardFill: glassStrongFill, cardBorder: lineCol,
            cardR: Math.round(U * 0.0095),
            cardPadX: stripCardPadX, cardPadY: stripCardPadY,
            wordFs: stripWordFs, phonFs: stripPhonFs, meanFs: stripMeanFs,
            maxMeanLines: 3,
            allowStackedPhonetic: true,
          });
        }
      }
    }

    // Live drag feedback highlight when dragging in preview
    if (s.hl) {
      if (s.hl.kind === 'background') {
        drawBackgroundDragCue(ctx, W, H, t);
      } else if (s.hl.kind === 'words') {
        var bx0 = hasVocabPanel ? Math.min(cardX, panelX) : cardX;
        var by0 = hasVocabPanel ? Math.min(cardY, panelY) : cardY;
        var bx1 = hasVocabPanel ? Math.max(cardX + cardW, panelX + panelW) : (cardX + cardW);
        var by1 = hasVocabPanel ? Math.max(cardY + cardH, panelY + panelH) : (cardY + cardH);
        drawHlRect(ctx, t, bx0, by0, bx1 - bx0, by1 - by0);
      }
    }
  }

  /* Main dispatcher. page: 'words' | 'reminders' | 'novel' | 'podcast'.
   * opts.scale < 1 draws the same W×H layout into a smaller bitmap (the live
   * preview); all layout math stays in wallpaper coordinates. */
  function draw(ctx, opts) {
    var page = opts.page || 'words';
    var s = opts.scale > 0 ? opts.scale : 1;
    ctx.save();
    if (s !== 1) ctx.setTransform(s, 0, 0, s, 0, 0);
    ctx.__wpScale = s;
    if (page === 'reminders') {
      renderReminderPage(ctx, opts.width, opts.height, opts.theme, opts.reminders, opts.settings, opts.dateStr, opts.minutesUntil);
    } else if (page === 'novel') {
      renderNovelPage(ctx, opts.width, opts.height, opts.theme, opts.novel, opts.settings);
    } else if (page === 'podcast') {
      renderPodcastPage(ctx, opts.width, opts.height, opts.theme, opts.podcast, opts.settings);
    } else {
      renderGroup(ctx, opts.width, opts.height, opts.theme, opts.words, opts.reminders, opts.settings, opts.dateStr, opts.minutesUntil);
    }
    ctx.__wpScale = 1;
    ctx.restore();
  }
  /* shadowBlur / shadowOffset ignore the canvas transform, so scale them by hand. */
  function px(ctx, v) { return v * (ctx.__wpScale || 1); }

  /* Browser convenience: render to a canvas element. */
  function render(opts) {
    var s = opts.scale > 0 ? opts.scale : 1;
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(opts.width * s));
    canvas.height = Math.max(1, Math.round(opts.height * s));
    draw(canvas.getContext('2d'), opts);
    return canvas;
  }
  function toPNG(canvas) { return canvas.toDataURL('image/png'); }

  var api = { draw: draw, render: render, toPNG: toPNG, FONT_STACK: FONT_STACKS.hei, FONT_STACKS: FONT_STACKS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; // Node companion
  global.Render = api;
})(typeof window !== 'undefined' ? window : globalThis);
