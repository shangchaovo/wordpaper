'use strict';

const fs = require('fs');
const path = require('path');
const patrickIdle = require('../patrick-idle');
const patrickShortcuts = require('../../js/patrick-shortcuts');
const mouthModule = require('../patrick-mouth');
const speechModule = require('../speech');
const { speakCardPosition } = require('./svg-render');

const DEFAULT_ROOT = path.resolve(__dirname, '..', '..');

function buildPatrickJXA(meta, deps = {}) {
  const ROOT = deps.root || DEFAULT_ROOT;
    return `ObjC.import('Cocoa');
ObjC.import('AVFoundation');
ObjC.import('stdlib');
ObjC.bindFunction('getppid', ['int', []]);
function run(argv){
  var M = ${JSON.stringify(meta)};
  var CELL = M.cell, FR = M.frameNames;
  var W = M.W, H = M.H;
  var OWNER_PPID = String($.getppid());   // 启动时取一次(2s 心跳里不再走 bridge)
  var sheet = $.NSImage.alloc.initWithContentsOfFile(M.sheetPath);
  if (!sheet || sheet.isNil()) { return; }
  // 睡眠唤醒的瞬间 NSScreen.mainScreen 可能是 nil(实测:凌晨 2:45-6:30 崩溃循环,
  // 报 undefined is not an object evaluating screen.origin),这里给兜底屏。
  var mainScreen = $.NSScreen.mainScreen;
  var screen = (mainScreen && mainScreen.frame) ? mainScreen.frame : $.NSMakeRect(0, 0, 1512, 982);
  var x = screen.origin.x + screen.size.width - W - 42, y = screen.origin.y + screen.size.height * 0.30;
  try {
    var savedTxt = $.NSString.stringWithContentsOfFileEncodingError(M.posFile, $.NSUTF8StringEncoding, $());
    var saved = JSON.parse((savedTxt && savedTxt.js) || '{}');
    if (typeof saved.x === 'number') { x = saved.x; y = saved.y; }
  } catch (e) {}
  x = Math.max(screen.origin.x + 4, Math.min(x, screen.origin.x + screen.size.width - W - 4));
  y = Math.max(screen.origin.y + 4, Math.min(y, screen.origin.y + screen.size.height - H - 4));
  ObjC.registerSubclass({ name: 'DWPatrickWindow', superclass: 'NSPanel', methods: {
    canBecomeKeyWindow: { types: ['bool', []], implementation: function(){ return true; } },
    'keyDown:': function(e){ patrickKeyEvent(e, true); wakeMainLoop(); },
    'keyUp:': function(e){ patrickKeyEvent(e, false); wakeMainLoop(); },
    'flagsChanged:': function(e){ patrickFlagsChanged(e); wakeMainLoop(); },
  }});
  var win = $.DWPatrickWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(x, y, W, H), $.NSWindowStyleMaskNonactivatingPanel, $.NSBackingStoreBuffered, false);
  win.hidesOnDeactivate = false;
  win.becomesKeyOnlyIfNeeded = false;
  win.opaque = false; win.backgroundColor = $.NSColor.clearColor;
  win.level = $.NSFloatingWindowLevel;
  win.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorIgnoresCycle;
  win.hasShadow = false;

  // 状态机: idle / walk(走向目标) / hover(挥手) / jump / drag / quiz。
  // 动画统一走 animSeq 帧序列;50ms tick 驱动全部逻辑。
  var st = {
    mode: 'idle', frame: FR.idle0, facing: 1,
    target: null, targetY: null,
    animSeq: null, animSeqIdx: 0, animSeqFrame: 0, animSeqOnce: false, animLast: 0, animTickMs: 140, animThen: null,
    blinkAt: Date.now() + 1500 + Math.random() * 3000,
    lookAt: Date.now() + 2500 + Math.random() * 5500,
    idleHoldUntil: 0, walkSpeed: 1.2,
    hover: false, quiz: false,
    speakIndex: -1,     // 点击轮换朗读 6 个词;-1 表示还没读过(首次点读第 0 个)
    fx: null,           // 答题特效: {kind:'correct'|'wrong', start, dur}
    fxParticles: [],    // 答对时的小星星
    shakeUntil: 0,      // 答错时的抖动结束时间
  };
  var bubble = null;      // {lines:[{text,size,color}], until}
  var quizWin = null;     // 抽查卡子窗(点选项作答)
  var quizGripView = null;   // 子窗的绘图视图(mtime 轮询重绘目标)
  var quizScrollView = null;
  var cardKind = '';         // 'quiz' | 'answer' —— 朗读气泡有自己的窗口
  var lastQuizGeom = null;   // 伴侣按内容算的命中区 {w,h,optTop,optH,optCount,btnTop,btnBottom}
  var downState = null;
  var darkSkin = M.dark === true;
  var _reduceMotionVal = false, _reduceMotionAt = 0;
  function reduceMotion(){
    var now = Date.now();
    if (now - _reduceMotionAt < 10000) return _reduceMotionVal;
    _reduceMotionAt = now;
    try { _reduceMotionVal = !!$.NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion; } catch (e) { _reduceMotionVal = false; }
    return _reduceMotionVal;
  }

  var createIdleClock = ${patrickIdle.createIdleClock.toString()};
  ${fs.readFileSync(path.join(ROOT, 'lib', 'patrick-idle-native.js'), 'utf8')}

  function setFrame(){ win.setFrameDisplay($.NSMakeRect(x, y, W, H), true); }
  setFrame();
  // 镜像 sheet 的列序是反的:slot c 的画面在镜像图上的 (cols-1-c) 列。
  // 帧序号 → 图上的 (col,row)。左右朝向各有自己的帧组,不再靠整图镜像。
  function drawSprite(idx, R){
    var srcW = CELL.w, srcH = CELL.h, cols = CELL.cols;
    var col = idx % cols, row = Math.floor(idx / cols);
    var sy = sheet.size.height - (row + 1) * srcH;   // 源图上而下 → Cocoa 下而上
    sheet.drawInRectFromRectOperationFraction(R, $.NSMakeRect(col * srcW, sy, srcW, srcH), $.NSCompositeSourceOver, 1);
  }
  // Prepare small masks from the original ink pixels once. This preserves the
  // cheek texture and avoids painting a rectangular pink patch over the face.
  var mouthFaces=${JSON.stringify(mouthModule.FRAMES)}, mouthMasks={};
  function prepareMouthMasks(){
    try {
      var bitmap=$.NSBitmapImageRep.imageRepWithData(sheet.TIFFRepresentation);
      Object.keys(mouthFaces).forEach(function(key){
        var face=mouthFaces[key],idx=Number(key),ox=(idx%CELL.cols)*CELL.w,oy=Math.floor(idx/CELL.cols)*CELL.h;
        var mask=$.NSBezierPath.bezierPath;
        for(var py=face.y;py<face.y+face.h;py++){
          var run=-1;
          for(var px=face.x;px<=face.x+face.w;px++){
            var ink=false;
            if(px<face.x+face.w){
              var color=bitmap.colorAtXY(ox+px,oy+py);
              ink=color.redComponent<.97 && color.greenComponent<.64 && color.blueComponent<.61;
            }
            if(ink && run<0)run=px;
            if(!ink && run>=0){mask.appendBezierPathWithRect($.NSMakeRect(run-.12,CELL.h-py-1.12,px-run+.24,1.24));run=-1;}
          }
        }
        mouthMasks[key]=mask;
      });
    }catch(e){mouthMasks={};}
  }
  prepareMouthMasks();
  function pixelMouthOval(x,y,w,h){
    var shape=$.NSBezierPath.bezierPath;
    for(var row=0;row<h;row+=2){
      var ny=(row+1-h/2)/(h/2),span=Math.max(2,Math.round(w*Math.sqrt(Math.max(0,1-ny*ny))/4)*2);
      shape.appendBezierPathWithRect($.NSMakeRect(x+w/2-span,y+row,span*2,Math.min(2,h-row)));
    }
    return shape;
  }
  function drawSpeechMouth(idx,R){
    if(!speakMouth || speakMouth.open<.025 || reduceMotion())return;
    var face=mouthFaces[idx],mask=mouthMasks[idx];
    if(!face || !mask)return;
    $.NSGraphicsContext.saveGraphicsState;
    var tr=$.NSAffineTransform.transform;
    tr.translateXByYBy(R.origin.x,R.origin.y);tr.scaleXByYBy(R.size.width/CELL.w,R.size.height/CELL.h);tr.concat;
    rgba(248/255,151/255,140/255,1).setFill;mask.fill;
    var open=speakMouth.open,round=speakMouth.round;
    var w=Math.round((40-22*round+open*4)/2)*2,h=Math.max(4,Math.round((3+open*(15+5*round))/2)*2);
    var left=Math.round(face.cx-w/2),bottom=CELL.h-Math.round(face.cy+open*2+h/2);
    // A stepped oval keeps the original pixel linework, with a soft inner tongue.
    var lip=pixelMouthOval(left,bottom,w,h);
    rgba(.055,.025,.035,1).setFill;lip.fill;
    if(h>=8){
      rgba(.29,.105,.15,1).setFill;
      pixelMouthOval(left+3,bottom+2,w-6,h-4).fill;
      rgba(.89,.43,.49,1).setFill;
      var tw=Math.max(6,Math.round(w*.52/2)*2);
      pixelMouthOval(Math.round(face.cx-tw/2),bottom+2,tw,Math.min(6,h-4)).fill;
    }
    $.NSGraphicsContext.restoreGraphicsState;
  }
  /* 答题特效:
   * correct → 一圈扩散的绿色光环 + 8 颗向上飘的小星星(0.9s)
   * wrong   → 红色圆环闪一下(配合 shakeUntil 的窗口抖动) */
  function drawFx(R){
    if (!st.fx) return;
    var age = (Date.now() - st.fx.start) / st.fx.dur;
    if (age >= 1) { st.fx = null; st.fxParticles = []; return; }
    var cx = R.origin.x + R.size.width / 2;
    var cy = R.origin.y + R.size.height / 2;
    var ease = 1 - Math.pow(1 - age, 3);
    if (st.fx.kind === 'correct') {
      var ringR = 24 + ease * 70;
      var alpha = (1 - age) * 0.85;
      $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.30, 0.78, 0.49, alpha).setStroke;
      var ring = $.NSBezierPath.bezierPathWithOvalInRect($.NSMakeRect(cx - ringR, cy - ringR, ringR * 2, ringR * 2));
      ring.lineWidth = 3.5 * (1 - age) + 1;
      ring.stroke;
      // 小星星:8 颗,从中心向外+向上飘
      for (var i = 0; i < st.fxParticles.length; i++) {
        var p = st.fxParticles[i];
        var px = cx + p.dx * ease * 1.6;
        var py = cy + p.dy * ease * 1.6 + ease * ease * 18;   // 越飘越向上
        var a2 = (1 - age) * p.alpha;
        var sz = p.size * (1 - age * 0.45);
        $.NSColor.colorWithSRGBRedGreenBlueAlpha(p.r, p.g, p.b, a2).setFill;
        var star = $.NSBezierPath.bezierPath;
        for (var k = 0; k < 5; k++) {
          var outer = k * 2 * Math.PI / 5 - Math.PI / 2;
          var inner = outer + Math.PI / 5;
          var ox = px + Math.cos(outer) * sz, oy = py + Math.sin(outer) * sz;
          var ix = px + Math.cos(inner) * sz * 0.45, iy = py + Math.sin(inner) * sz * 0.45;
          if (k === 0) star.moveToPoint($.NSMakePoint(ox, oy)); else star.lineToPoint($.NSMakePoint(ox, oy));
          star.lineToPoint($.NSMakePoint(ix, iy));
        }
        star.closePath;
        star.fill;
      }
    } else {
      var rr = 30 + ease * 46;
      var a3 = (1 - age) * 0.75;
      $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.89, 0.34, 0.30, a3).setStroke;
      var bad = $.NSBezierPath.bezierPathWithOvalInRect($.NSMakeRect(cx - rr, cy - rr, rr * 2, rr * 2));
      bad.lineWidth = 4 * (1 - age) + 1.5;
      bad.stroke;
    }
  }
  function rgba(r, g, b, a){ return $.NSColor.colorWithSRGBRedGreenBlueAlpha(r, g, b, a); }
  var INK = darkSkin ? rgba(0.91, 0.93, 0.97, 1) : rgba(0.16, 0.20, 0.25, 1);
  var SUB = darkSkin ? rgba(0.58, 0.63, 0.74, 1) : rgba(0.36, 0.42, 0.49, 1);
  var BG  = darkSkin ? rgba(0.06, 0.09, 0.15, 0.95) : rgba(0.99, 0.98, 0.95, 0.96);
  function applyDarkSkin(nextDark){
    darkSkin = nextDark === true;
    M.dark = darkSkin;
    INK = darkSkin ? rgba(0.91, 0.93, 0.97, 1) : rgba(0.16, 0.20, 0.25, 1);
    SUB = darkSkin ? rgba(0.58, 0.63, 0.74, 1) : rgba(0.36, 0.42, 0.49, 1);
    BG  = darkSkin ? rgba(0.06, 0.09, 0.15, 0.95) : rgba(0.99, 0.98, 0.95, 0.96);
    if (podSubGlass) podSubGlass.style = darkSkin ? 3 : 0;
    if (novelDockGlass) novelDockGlass.style = darkSkin ? 3 : 0;
    if (podSubView) podSubView.setNeedsDisplay(true);
    if (novelDockView) novelDockView.setNeedsDisplay(true);
    if (speakView) speakView.setNeedsDisplay(true);
    lastDrawnSig = '';
    if (grip) grip.setNeedsDisplay(true);
  }
  function fontAt(size, bold){
    var f = $.NSFont.fontWithNameSize(bold ? 'PingFangSC-Semibold' : 'PingFangSC-Regular', size);
    if (f && !f.isNil()) return f;
    return $.NSFont.systemFontOfSizeWeight(size, bold ? 0.5 : 0);
  }
  /* ── 气泡:独立悬浮窗,不画在派大星窗口里 ──────────────────────
   * 旧实现画在 win 的 drawRect 里,但派大星窗口只有 W×H(默认 190×206),
   * 气泡宽可达 340、锚在窗口顶往上延伸 → **几乎全部落在窗口外被裁剪**,
   * 用户看到的"气泡不出现"就是这个。改为独立 borderless 子窗,跟随派大星。 */
  var bubbleWin = null, bubbleShown = false, lastBubbleX = NaN, lastBubbleY = NaN;
  function layoutBubbleWin(force){
    if (!bubbleWin || !bubble) return;
    var f = win.frame;
    var bw = bubbleW || 280, bh = bubbleH || 120;
    var bx = Math.round(f.origin.x + (f.size.width - bw) / 2);
    var by = Math.round(f.origin.y + f.size.height + 6);   // 派大星头顶上方(Cocoa y 向上)
    if (!force && bx === lastBubbleX && by === lastBubbleY) return;
    lastBubbleX = bx; lastBubbleY = by;
    bubbleWin.setFrameOrigin($.NSMakePoint(bx, by));
  }
  /* 气泡 = 伴侣渲染的 statusBubble.png(SVG 设计卡,与抽查卡同一套视觉)。
   * 窗口尺寸随 PNG 像素/2(2x 渲染);仅在气泡可见时按需检查 mtime，空闲/播客零磁盘 I/O。 */
  var bubblePng = M.statusBubblePng;
  var bubbleImg = null, bubbleMtime = 0, bubbleW = 0, bubbleH = 0;
  var bubblePollTimer = null;
  function pauseBubblePoll(){
    if (!bubblePollTimer) return;
    try { bubblePollTimer.fireDate = $.NSDate.distantFuture; } catch (e) {}
  }
  function wakeBubblePoll(){
    if (!bubblePollTimer || podMode.active) return;
    try {
      bubblePollTimer.tolerance = 0.4;
      bubblePollTimer.fireDate = $.NSDate.dateWithTimeIntervalSinceNow(2);
    } catch (e) {}
  }
  /* 气泡窗**在启动时就建好**(隐藏),绘制/悬停时只 orderFront + 贴图。
   * 之前是懒创建并在 drawRect 期间 orderFrontRegardless —— AppKit 在绘制期改窗口
   * 状态会直接 SIGTRAP(AppKit _crashOnException),派大星一启动就崩。 */
  var bubbleViewRef = null;
  (function buildBubbleWin(){
    var BName = 'DWBubbleView' + Date.now();
    ObjC.registerSubclass({ name: BName, superclass: 'NSView', methods: {
      'drawRect:': function(rect){
        try {
          if (bubbleImg && !bubbleImg.isNil() && bubbleW > 0 && bubbleH > 0) {
            bubbleImg.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, bubbleW, bubbleH), $.NSZeroRect, $.NSCompositeSourceOver, 1);
          }
        } catch (e) {}
      },
    }});
    bubbleWin = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
      $.NSMakeRect(0, 0, 280, 120),
      $.NSWindowStyleMaskBorderless, $.NSBackingStoreBuffered, false);
    bubbleWin.opaque = false; bubbleWin.backgroundColor = $.NSColor.clearColor;
    bubbleWin.level = $.NSFloatingWindowLevel + 1;
    bubbleWin.hasShadow = true;
    bubbleWin.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorIgnoresCycle;
    bubbleViewRef = $[BName].alloc.initWithFrame($.NSMakeRect(0, 0, 280, 120));
    bubbleWin.contentView.addSubview(bubbleViewRef);
  })();
  function hideBubbleWin(){
    if (bubbleShown && bubbleWin) {
      bubbleWin.orderOut($());
    }
    bubbleShown = false;
    lastBubbleX = NaN; lastBubbleY = NaN;
    pauseBubblePoll();
  }
  function drawBubble(){
    if (!bubble) { hideBubbleWin(); return; }
    if (!bubbleWin) return;
    if (!bubbleShown) {
      bubbleWin.orderFrontRegardless;
      bubbleShown = true;
      lastBubbleX = NaN; lastBubbleY = NaN;
      wakeBubblePoll();
    }
    layoutBubbleWin(false);
  }
  function reloadBubblePng(){
    var img = $.NSImage.alloc.initWithContentsOfFile(bubblePng);
    if (!img || img.isNil()) return;
    bubbleImg = img;
    try {
      var at0 = $.NSFileManager.defaultManager.attributesOfItemAtPathError(bubblePng, $());
      var d0 = at0 && at0.objectForKey($.NSFileModificationDate);
      if (d0) bubbleMtime = d0.timeIntervalSince1970 || bubbleMtime;
    } catch (e) {}
    var w2 = img.size.width / 2, h2 = img.size.height / 2;
    var resized = Math.abs(w2 - bubbleW) > 0.5 || Math.abs(h2 - bubbleH) > 0.5;
    bubbleW = w2; bubbleH = h2;
    if (!bubbleWin || !bubbleViewRef) return;
    if (resized) {
      var wasVisible = bubbleWin.isVisible;
      if (wasVisible) bubbleWin.orderOut($());   // 改尺寸前先撤,避免绘制期改 frame
      bubbleViewRef.setFrame($.NSMakeRect(0, 0, bubbleW, bubbleH));
      bubbleWin.setFrameDisplay($.NSMakeRect(0, 0, bubbleW, bubbleH), false);
      lastBubbleX = NaN; lastBubbleY = NaN;
      if (wasVisible) { bubbleWin.orderFrontRegardless; bubbleShown = true; layoutBubbleWin(true); }
      else bubbleShown = false;
    }
    bubbleViewRef.setNeedsDisplay(true);
  }
  function refreshBubblePngIfNeeded(){
    try {
      var at = $.NSFileManager.defaultManager.attributesOfItemAtPathError(bubblePng, $());
      if (!at) return;
      var d = at.objectForKey($.NSFileModificationDate);
      var mt = d ? d.timeIntervalSince1970 : 0;
      if (mt > bubbleMtime + 0.05) { bubbleMtime = mt; reloadBubblePng(); if (bubble) drawBubble(); }
    } catch (e) {}
  }
  function setBubbleState(lines, ms){
    if (!lines) { bubble = null; return; }
    refreshBubblePngIfNeeded();
    bubble = { lines: lines, until: Date.now() + (ms || 6500) };
    wakeBubblePoll();
  }
  reloadBubblePng();
  bubblePollTimer = $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(2, true, function(){
    if (podMode.active || !bubble || !bubbleWin || !bubbleWin.isVisible) {
      pauseBubblePoll();
      return;
    }
    refreshBubblePngIfNeeded();
  });
  pauseBubblePoll();

  /* ── 派大星「听播客专属形态」+ 跟随式可拖动双语字幕浮窗 ────────
   * 播客播放时派大星切换到定制的「头戴降噪耳机 + 静坐播客软垫」专属形态：
   *   1. 完全静止（不散步、不乱跳、不弹背词抽查/委屈气泡打扰）
   *   2. 拖动派大星或拖动字幕卡，两者作为一个整体在桌面任意位置流畅跟随
   *   3. 字幕卡原生 AppKit 实时绘制（<5ms，零磁盘写入），高亮词书目标词并带播控 */
  var podMode = {
    active: false, playing: false, seq: 0,
    podcastId: '', cardCollapsed: false,
    adBreak: false, adSkipping: false, adSkipNotice: '',
    title: '', showTitle: '', primary: '', secondary: '',
    highlights: [], timeLabel: '', progress: 0,
  };
  var podSubWin = null, podSubView = null, podSubGlass = null;
  var podSubW = 436, podSubH = 128;
  var podDrag = null;
  var podBtnPlayRect = null, podBtnCloseRect = null, podBtnSkipAdRect = null;

  function drawCenteredText(str, rect, attrs){
    var ns = $.NSString.stringWithString(String(str || ''));
    var sz = ns.sizeWithAttributes(attrs);
    var tx = rect.origin.x + (rect.size.width - sz.width) / 2;
    var ty = rect.origin.y + (rect.size.height - sz.height) / 2;
    ns.drawAtPointWithAttributes($.NSMakePoint(tx, ty), attrs);
  }

  function truncateTextToWidth(str, attrs, maxW){
    var s = String(str || '');
    var ns = $.NSString.stringWithString(s);
    if (ns.sizeWithAttributes(attrs).width <= maxW) return s;
    var lo = 0, hi = s.length;
    while (lo < hi) {
      var mid = Math.ceil((lo + hi) / 2);
      var cand = $.NSString.stringWithString(s.slice(0, mid) + '…');
      if (cand.sizeWithAttributes(attrs).width <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return s.slice(0, Math.max(1, lo)) + '…';
  }

  function drawPodcastPatrickScene(R){
    var isPatrickPack = (CELL.w === 192 && CELL.h === 208 && CELL.cols === 6 && CELL.rows >= 3 && String(M.sheetPath || '').indexOf('patrick') >= 0);
    var OUT        = rgba(0.055, 0.024, 0.04, 1);
    var CUSH       = rgba(0.16, 0.20, 0.28, 1);
    var CUSH_HI    = rgba(0.28, 0.34, 0.45, 1);
    var SHELL_BASE = rgba(0.93, 0.96, 1.00, 1);
    var SHELL_HI   = rgba(1.00, 1.00, 1.00, 1);
    var SHELL_SHAD = rgba(0.73, 0.80, 0.90, 1);
    var BAND_DARK  = rgba(0.20, 0.25, 0.35, 1);
    var BAND_MID   = rgba(0.35, 0.43, 0.56, 1);
    var BAND_HI    = rgba(0.56, 0.65, 0.79, 1);
    var ACCENT     = podMode.playing ? rgba(0.16, 0.54, 0.98, 1) : rgba(0.58, 0.65, 0.76, 1);
    var ACCENT_HI  = podMode.playing ? rgba(0.48, 0.80, 1.00, 1) : rgba(0.76, 0.81, 0.89, 1);
    var BLUSH      = rgba(0.95, 0.43, 0.46, 0.50);

    function withGrid(fn){
      $.NSGraphicsContext.saveGraphicsState;
      var tr = $.NSAffineTransform.transform;
      tr.translateXByYBy(R.origin.x, R.origin.y);
      tr.scaleXByYBy(R.size.width / 192, R.size.height / 208);
      tr.concat;
      fn(function(gx, gy, gw, gh, col){
        if (col) col.setFill;
        $.NSBezierPath.fillRect($.NSMakeRect(gx * 4, (52 - gy - (gh || 1)) * 4, (gw || 1) * 4, (gh || 1) * 4));
      });
      $.NSGraphicsContext.restoreGraphicsState;
    }
    function mxTop(x, w){ return 48 - x - (w || 1); }
    function mxEar(x, w){ return 47 - x - (w || 1); }

    // 1. 像素落地阴影 + 后置像素头梁（让派大星标志性的粉色尖头自然露在头梁前方）
    withGrid(function(px){
      px(10, 49, 28, 1, rgba(0.08, 0.13, 0.22, darkSkin ? 0.32 : 0.15));
      px(8,  50, 32, 1, rgba(0.08, 0.13, 0.22, darkSkin ? 0.24 : 0.11));
      if (isPatrickPack) {
        var archSteps = [
          [10, 12, 3], [11, 10, 2], [12, 8, 2], [13, 7, 2], [14, 6, 2], [15, 5, 2], [16, 5, 2]
        ];
        archSteps.forEach(function(s){
          var sx = s[0], sy = s[1], sh = s[2];
          px(sx - 1, sy, 1, sh, OUT);
          px(sx,     sy, 1, sh, BAND_HI);
          px(sx + 1, sy, 2, sh, BAND_DARK);
          px(sx + 3, sy, 1, sh, OUT);
          px(mxTop(sx - 1, 1), sy, 1, sh, OUT);
          px(mxTop(sx,     1), sy, 1, sh, BAND_MID);
          px(mxTop(sx + 1, 2), sy, 2, sh, BAND_DARK);
          px(mxTop(sx + 3, 1), sy, 1, sh, OUT);
        });
        px(16, 4, 16, 1, OUT);
        px(17, 5, 14, 2, BAND_DARK);
        px(17, 7, 14, 1, OUT);
      }
    });

    // 2. 绘制派大星原装像素坐姿（Slot 17）或自定义宠物精灵
    drawSprite(isPatrickPack ? 17 : FR.idle0, R);

    // 3. 前景同网格像素录音棚耳罩、红晕与律动像素音符（无客服麦杆、无底部冗余胶囊标）
    withGrid(function(px){
      if (!isPatrickPack) {
        var topSteps = [[11, 12, 3], [12, 9, 3], [14, 6, 3], [16, 4, 2]];
        topSteps.forEach(function(s){
          px(s[0] - 1, s[1], 1, s[2], OUT); px(s[0], s[1], 2, s[2], BAND_DARK); px(s[0] + 2, s[1], 1, s[2], OUT);
          px(mxTop(s[0] - 1, 1), s[1], 1, s[2], OUT); px(mxTop(s[0], 2), s[1], 2, s[2], BAND_DARK); px(mxTop(s[0] + 2, 1), s[1], 1, s[2], OUT);
        });
        px(17, 3, 14, 1, OUT); px(17, 4, 14, 1, BAND_HI); px(17, 5, 14, 1, OUT);
      }
      px(9, 14, 1, 1, OUT); px(10, 14, 3, 1, BAND_MID); px(13, 14, 1, 1, OUT);
      px(mxEar(9, 1), 14, 1, 1, OUT); px(mxEar(10, 3), 14, 3, 1, BAND_MID); px(mxEar(13, 1), 14, 1, 1, OUT);

      // 左侧像素耳罩
      px(9, 15, 5, 1, OUT);
      px(8, 16, 1, 1, OUT); px(14, 16, 1, 1, OUT);
      px(7, 17, 1, 7, OUT); px(15, 17, 1, 7, OUT);
      px(8, 24, 1, 1, OUT); px(14, 24, 1, 1, OUT);
      px(9, 25, 5, 1, OUT);
      px(13, 16, 1, 8, CUSH); px(14, 17, 1, 7, CUSH); px(13, 17, 1, 2, CUSH_HI);
      px(9, 16, 3, 8, SHELL_BASE); px(8, 17, 4, 7, SHELL_BASE);
      px(9, 24, 4, 1, SHELL_SHAD); px(8, 23, 1, 1, SHELL_SHAD); px(12, 16, 1, 8, SHELL_SHAD);
      px(9, 16, 2, 1, SHELL_HI); px(8, 17, 1, 3, SHELL_HI);
      px(10, 18, 1, 5, ACCENT); px(10, 18, 1, 2, ACCENT_HI);

      // 右侧像素耳罩（与右脸颊精确像素对称）
      px(mxEar(9, 5), 15, 5, 1, OUT);
      px(mxEar(8, 1), 16, 1, 1, OUT); px(mxEar(14, 1), 16, 1, 1, OUT);
      px(mxEar(7, 1), 17, 1, 7, OUT); px(mxEar(15, 1), 17, 1, 7, OUT);
      px(mxEar(8, 1), 24, 1, 1, OUT); px(mxEar(14, 1), 24, 1, 1, OUT);
      px(mxEar(9, 5), 25, 5, 1, OUT);
      px(mxEar(13, 1), 16, 1, 8, CUSH); px(mxEar(14, 1), 17, 1, 7, CUSH); px(mxEar(13, 1), 17, 1, 2, CUSH_HI);
      px(mxEar(9, 3), 16, 3, 8, SHELL_BASE); px(mxEar(8, 4), 17, 4, 7, SHELL_BASE);
      px(mxEar(9, 4), 24, 4, 1, SHELL_SHAD); px(mxEar(8, 1), 23, 1, 1, SHELL_SHAD); px(mxEar(12, 1), 16, 1, 8, SHELL_SHAD);
      px(mxEar(9, 2), 16, 2, 1, SHELL_HI); px(mxEar(8, 1), 17, 1, 3, SHELL_HI);
      px(mxEar(10, 1), 18, 1, 5, ACCENT); px(mxEar(10, 1), 18, 1, 2, ACCENT_HI);

      if (isPatrickPack) {
        px(14, 28, 2, 1, BLUSH);
        px(31, 28, 2, 1, BLUSH);
      }

      if (podMode.playing) {
        var nCol = rgba(0.18, 0.54, 0.98, 0.92);
        var nHi  = rgba(0.50, 0.80, 1.00, 0.96);
        // 左侧像素八分音符 ♪
        px(3, 9,  2, 1, nHi);
        px(5, 10, 1, 1, nCol);
        px(3, 10, 1, 3, nCol);
        px(1, 13, 3, 2, nCol);
        px(1, 13, 1, 1, nHi);
        // 右侧像素双联音符 ♫
        px(42, 6,  3, 1, nHi);
        px(44, 5,  3, 1, nHi);
        px(42, 7,  1, 4, nCol);
        px(46, 6,  1, 4, nCol);
        px(40, 10, 3, 2, nCol);
        px(40, 10, 1, 1, nHi);
        px(44, 9,  3, 2, nCol);
        px(44, 9,  1, 1, nHi);
      }
    });
  }

  function drawNovelPatrickScene(R){
    var isPatrickPack = (CELL.w === 192 && CELL.h === 208 && CELL.cols === 6 && CELL.rows >= 3 && String(M.sheetPath || '').indexOf('patrick') >= 0);
    var OUT         = rgba(0.055, 0.024, 0.04, 1);
    var GLASS_DARK  = rgba(0.32, 0.21, 0.08, 1);
    var GLASS_GOLD  = rgba(0.84, 0.62, 0.22, 1);
    var GLASS_HI    = rgba(0.99, 0.87, 0.54, 1);
    var LENS_TINT   = rgba(0.88, 0.96, 1.00, 0.16);
    var LENS_SHEEN  = rgba(1.00, 1.00, 1.00, 0.82);
    var BLUSH       = rgba(0.95, 0.43, 0.46, 0.48);
    var BOOK_COVER  = rgba(0.14, 0.44, 0.56, 1);
    var BOOK_HI     = rgba(0.26, 0.62, 0.74, 1);
    var BOOK_SHAD   = rgba(0.08, 0.29, 0.39, 1);
    var PAGE_CREAM  = rgba(0.99, 0.97, 0.91, 1);
    var PAGE_SHAD   = rgba(0.83, 0.78, 0.69, 1);
    var PAGE_INK    = rgba(0.36, 0.33, 0.30, 0.82);
    var RIBBON_RED  = rgba(0.87, 0.24, 0.26, 1);
    var RIBBON_GOLD = rgba(0.96, 0.78, 0.30, 1);
    var PAW_PINK    = rgba(0.97, 0.59, 0.55, 1);

    function withGrid(fn){
      $.NSGraphicsContext.saveGraphicsState;
      var tr = $.NSAffineTransform.transform;
      tr.translateXByYBy(R.origin.x, R.origin.y);
      tr.scaleXByYBy(R.size.width / 192, R.size.height / 208);
      tr.concat;
      fn(function(gx, gy, gw, gh, col){
        if (col) col.setFill;
        $.NSBezierPath.fillRect($.NSMakeRect(gx * 4, (52 - gy - (gh || 1)) * 4, (gw || 1) * 4, (gh || 1) * 4));
      });
      $.NSGraphicsContext.restoreGraphicsState;
    }

    // 1. 像素落地阴影
    withGrid(function(px){
      px(10, 49, 28, 1, rgba(0.08, 0.13, 0.22, darkSkin ? 0.32 : 0.15));
      px(8,  50, 32, 1, rgba(0.08, 0.13, 0.22, darkSkin ? 0.24 : 0.11));
    });

    // 2. 安静坐姿精灵（派大星 Slot 17 或自定义桌宠）
    drawSprite(isPatrickPack ? 17 : FR.idle0, R);

    // 3. 前景像素：金框圆眼镜 + 暖颊红晕 + 膝上摊开精装书 + 书签丝带 + AI 翻译星光
    withGrid(function(px){
      // 镜片微透高光层（先铺在眼睛上，再描金框）
      px(16, 22, 6, 5, LENS_TINT);
      px(26, 22, 6, 5, LENS_TINT);
      px(17, 22, 1, 1, LENS_SHEEN); px(16, 23, 1, 1, LENS_SHEEN);
      px(27, 22, 1, 1, LENS_SHEEN); px(26, 23, 1, 1, LENS_SHEEN);

      // 左圆框金边眼镜（gx=15..22, gy=21..27）
      px(17, 21, 4, 1, GLASS_GOLD); px(18, 21, 2, 1, GLASS_HI);
      px(17, 27, 4, 1, GLASS_DARK); px(18, 27, 2, 1, GLASS_GOLD);
      px(15, 23, 1, 3, GLASS_GOLD); px(22, 23, 1, 3, GLASS_GOLD);
      px(16, 22, 1, 1, GLASS_DARK); px(21, 22, 1, 1, GLASS_DARK);
      px(16, 26, 1, 1, GLASS_DARK); px(21, 26, 1, 1, GLASS_DARK);

      // 右圆框金边眼镜（gx=25..32, gy=21..27）
      px(27, 21, 4, 1, GLASS_GOLD); px(28, 21, 2, 1, GLASS_HI);
      px(27, 27, 4, 1, GLASS_DARK); px(28, 27, 2, 1, GLASS_GOLD);
      px(25, 23, 1, 3, GLASS_GOLD); px(32, 23, 1, 3, GLASS_GOLD);
      px(26, 22, 1, 1, GLASS_DARK); px(31, 22, 1, 1, GLASS_DARK);
      px(26, 26, 1, 1, GLASS_DARK); px(31, 26, 1, 1, GLASS_DARK);

      // 鼻梁与镜腿
      px(23, 23, 2, 1, GLASS_HI);
      px(23, 24, 2, 1, GLASS_DARK);
      px(13, 23, 2, 1, GLASS_DARK);
      px(33, 23, 2, 1, GLASS_DARK);

      if (isPatrickPack) {
        px(13, 28, 2, 1, BLUSH);
        px(32, 28, 2, 1, BLUSH);
      }

      // 膝上摊开的精装书（gx=10..37, gy=34..46，位于微笑下方）
      // 外圈深色像素描边
      px(11, 34, 11, 1, OUT); px(26, 34, 11, 1, OUT);
      px(22, 35, 4, 1, OUT);
      px(10, 35, 1, 10, OUT); px(37, 35, 1, 10, OUT);
      px(11, 45, 11, 1, OUT); px(26, 45, 11, 1, OUT);
      px(22, 46, 4, 1, OUT);

      // 精装书封壳（青蓝硬壳 + 底部书脊阴影）
      px(11, 35, 1, 10, BOOK_COVER); px(36, 35, 1, 10, BOOK_COVER);
      px(11, 44, 11, 1, BOOK_COVER); px(26, 44, 11, 1, BOOK_COVER);
      px(12, 44, 9, 1, BOOK_HI);     px(27, 44, 9, 1, BOOK_HI);
      px(22, 45, 4, 1, BOOK_SHAD);

      // 左右摊开的米白书页（向中缝微微下弯）
      px(12, 35, 10, 9, PAGE_CREAM);
      px(26, 35, 10, 9, PAGE_CREAM);
      px(22, 36, 4, 9, PAGE_SHAD);
      px(23, 36, 2, 9, rgba(0.71, 0.65, 0.56, 1));
      px(12, 43, 10, 1, PAGE_SHAD);
      px(26, 43, 10, 1, PAGE_SHAD);

      // 左右页微缩文字行
      px(14, 37, 6, 1, PAGE_INK);
      px(14, 39, 7, 1, PAGE_INK);
      px(14, 41, 5, 1, PAGE_INK);
      px(28, 37, 6, 1, PAGE_INK);
      px(27, 39, 7, 1, PAGE_INK);
      px(28, 41, 5, 1, PAGE_INK);

      // 中缝垂落的红金双色书签丝带
      px(23, 45, 1, 4, RIBBON_RED);
      px(24, 45, 1, 3, RIBBON_GOLD);
      px(23, 49, 1, 1, OUT);

      // 派大星捧住书两侧的小手掌
      if (isPatrickPack) {
        px(9,  38, 1, 3, OUT); px(10, 38, 2, 3, PAW_PINK); px(12, 39, 1, 1, OUT);
        px(38, 38, 1, 3, OUT); px(36, 38, 2, 3, PAW_PINK); px(35, 39, 1, 1, OUT);
      }

      // AI 翻译进行中：书页上方与两侧浮现金色像素星光 ✦
      if (novelMode.translating) {
        var spGold = rgba(0.98, 0.78, 0.24, 0.96);
        var spCore = rgba(1.00, 0.97, 0.80, 1);
        // 左侧星光 (6, 30)
        px(6, 29, 1, 3, spGold); px(5, 30, 3, 1, spGold); px(6, 30, 1, 1, spCore);
        // 右侧星光 (41, 31)
        px(41, 30, 1, 3, spGold); px(40, 31, 3, 1, spGold); px(41, 31, 1, 1, spCore);
        // 书页正上方小星点 (23, 32)
        px(23, 32, 2, 1, spGold); px(23, 31, 1, 3, spGold); px(23, 32, 1, 1, spCore);
      }
    });
  }

  function makeHighlightedAttrStr(text, highlights, size, bold, baseColor, accentColor){
    var str = String(text || '');
    var attr = $.NSMutableAttributedString.alloc.init;
    attr.mutableString.appendString(str);
    var fullRange = $.NSMakeRange(0, attr.length);
    var ps = $.NSMutableParagraphStyle.alloc.init;
    ps.setLineSpacing(3.2);
    ps.setLineBreakMode($.NSLineBreakByWordWrapping);
    if (fullRange.length > 0) {
      attr.addAttributeValueRange($.NSFontAttributeName, fontAt(size, bold), fullRange);
      attr.addAttributeValueRange($.NSForegroundColorAttributeName, baseColor, fullRange);
      attr.addAttributeValueRange($.NSParagraphStyleAttributeName, ps, fullRange);
    }
    if (highlights && highlights.length && str.length) {
      var lower = str.toLowerCase();
      for (var i = 0; i < highlights.length; i++) {
        var hw = String(highlights[i] || '').trim().toLowerCase();
        if (hw.length < 2) continue;
        var pos = 0;
        while (pos < lower.length) {
          var hit = lower.indexOf(hw, pos);
          if (hit < 0) break;
          var prevCh = hit > 0 ? lower.charAt(hit - 1) : ' ';
          var nextCh = hit + hw.length < lower.length ? lower.charAt(hit + hw.length) : ' ';
          if (!/[a-z]/.test(prevCh) && !/[a-z]/.test(nextCh)) {
            var r = $.NSMakeRange(hit, hw.length);
            attr.addAttributeValueRange($.NSForegroundColorAttributeName, accentColor, r);
            attr.addAttributeValueRange($.NSFontAttributeName, fontAt(size, true), r);
          }
          pos = hit + hw.length;
        }
      }
    }
    return attr;
  }

  function measureAttrHeight(attr, maxW){
    if (!attr || !attr.length) return 0;
    var rect = attr.boundingRectWithSizeOptions($.NSMakeSize(maxW, 400), $.NSStringDrawingUsesLineFragmentOrigin | $.NSStringDrawingUsesFontLeading);
    return Math.ceil(rect.size.height);
  }

  function syncPodSubWinPosition(){
    if (!podSubWin || !podMode.active) return;
    var sf = win.screen ? win.screen.visibleFrame : screen;
    var minX = sf.origin.x + 10, maxX = sf.origin.x + sf.size.width - podSubW - 10;
    var minY = sf.origin.y + 10, maxY = sf.origin.y + sf.size.height - podSubH - 10;
    // 默认优先停靠在派大星右侧，右侧放不下放左侧，两侧都不够放头顶，始终不越界
    var px = x + W + 12;
    var py = Math.round(y + (H - podSubH) / 2);
    if (px > maxX) px = x - podSubW - 12;
    if (px < minX) {
      px = Math.round(x + (W - podSubW) / 2);
      py = y + H + 10;
      if (py > maxY) py = y - podSubH - 10;
    }
    px = Math.max(minX, Math.min(maxX, Math.round(px)));
    py = Math.max(minY, Math.min(maxY, Math.round(py)));
    podSubWin.setFrameOrigin($.NSMakePoint(px, py));
  }

  function layoutPodSubWinSize(){
    if (!podSubWin || !podSubView) return;
    var textW = podSubW - 32;
    var accentCol = darkSkin ? rgba(0.48, 0.72, 1.0, 1) : rgba(0.16, 0.45, 0.90, 1);
    var priText = podMode.primary || '';
    var secText = (podMode.adBreak && podMode.adSkipping) ? '⚡ 正在精准定位广告终点并无缝衔接…' : (podMode.secondary || '');
    var lineHighlights = podMode.adBreak ? [] : podMode.highlights;
    var priH = priText ? measureAttrHeight(makeHighlightedAttrStr(priText, lineHighlights, 14.5, true, INK, accentCol), textW) : 20;
    var secH = secText ? measureAttrHeight(makeHighlightedAttrStr(secText, lineHighlights, 13, false, SUB, accentCol), textW) : 0;
    var adBtnH = podMode.adBreak ? 26 : 0;
    var noticeH = (!podMode.adBreak && podMode.adSkipNotice) ? 22 : 0;
    var hitH = (!podMode.adBreak && podMode.highlights && podMode.highlights.length) ? 20 : 0;
    var extraH = (adBtnH ? 8 + adBtnH : 0) + (noticeH ? 8 + noticeH : 0) + (hitH ? 6 + hitH : 0);
    var nextH = Math.max(108, Math.min(276, 36 + priH + (secH ? 8 + secH : 0) + extraH + 18));
    if (Math.abs(nextH - podSubH) > 2) {
      podSubH = nextH;
      var curOrigin = podSubWin.frame.origin;
      podSubWin.setFrameDisplay($.NSMakeRect(curOrigin.x, curOrigin.y, podSubW, podSubH), false);
      if (podSubGlass) podSubGlass.setFrame($.NSMakeRect(0, 0, podSubW, podSubH));
      podSubView.setFrame($.NSMakeRect(0, 0, podSubW, podSubH));
      syncPodSubWinPosition();
    }
  }

  (function buildPodSubWin(){
    var PName = 'DWPodSubView' + Date.now();
    function hitPadRect(r, pad){
      if (!r) return false;
      return $.NSMakeRect(r.origin.x - pad, r.origin.y - pad, r.size.width + pad * 2, r.size.height + pad * 2);
    }
    ObjC.registerSubclass({ name: PName, superclass: 'NSView', methods: {
      'acceptsFirstMouse:': { types: ['bool', ['id']], implementation: function(e){ return true; } },
      'mouseDownCanMoveWindow': { types: ['bool', []], implementation: function(){ return false; } },
      'mouseDown:': function(e){
        var pt = podSubView.convertPointFromView(e.locationInWindow, $());
        if (podBtnCloseRect && $.NSPointInRect(pt, hitPadRect(podBtnCloseRect, 4))) {
          // 点击 ✕：立即收起悬浮字幕卡（不打断正在听的播客音频；随时单击戴耳机的派大星即可重新展开字幕卡）
          podMode.cardCollapsed = true;
          if (podSubWin) podSubWin.orderOut($());
          return;
        }
        if (podBtnPlayRect && $.NSPointInRect(pt, hitPadRect(podBtnPlayRect, 4))) {
          podMode.playing = !podMode.playing;
          if (podSubView) podSubView.setNeedsDisplay(true);
          grip.setNeedsDisplay(true);
          postUrl('http://127.0.0.1:' + M.port + '/desktop-live-podcast-action.php', JSON.stringify({ action: 'toggle-play' }));
          wakeCmdPoll(0.15);
          return;
        }
        if (podMode.adBreak && podBtnSkipAdRect && $.NSPointInRect(pt, hitPadRect(podBtnSkipAdRect, 4))) {
          if (!podMode.adSkipping) {
            podMode.adSkipping = true;
            podMode.secondary = '⚡ 正在精准定位广告终点并无缝衔接…';
            try { layoutPodSubWinSize(); } catch (err) {}
            if (podSubView) podSubView.setNeedsDisplay(true);
            postUrl('http://127.0.0.1:' + M.port + '/desktop-live-podcast-action.php', JSON.stringify({ action: 'skip-ad' }));
            wakeCmdPoll(0.15);
          }
          return;
        }
        var m = $.NSEvent.mouseLocation;
        podDrag = { sx: m.x, sy: m.y, gx: x, gy: y, moved: false };
      },
      'mouseDragged:': function(e){
        if (!podDrag) return;
        var m = $.NSEvent.mouseLocation;
        var dx = m.x - podDrag.sx, dy = m.y - podDrag.sy;
        if (!podDrag.moved && Math.abs(dx) + Math.abs(dy) > 3) podDrag.moved = true;
        if (podDrag.moved) {
          x = Math.max(screen.origin.x, Math.min(podDrag.gx + dx, screen.origin.x + screen.size.width - W));
          y = Math.max(screen.origin.y, Math.min(podDrag.gy + dy, screen.origin.y + screen.size.height - H));
          win.setFrameOrigin($.NSMakePoint(x, y));
          syncPodSubWinPosition();
        }
      },
      'mouseUp:': function(e){
        if (podDrag && podDrag.moved) savePos();
        podDrag = null;
      },
      'drawRect:': function(rect){
        try {
          var Wc = podSubW, Hc = podSubH;
          var cardBg = darkSkin
            ? rgba(0.08, 0.11, 0.19, podSubGlass ? 0.76 : 0.88)
            : rgba(0.99, 0.995, 1.0, podSubGlass ? 0.76 : 0.92);
          var cardBorder = podSubGlass
            ? (darkSkin ? rgba(1, 1, 1, 0.10) : rgba(1, 1, 1, 0.55))
            : (darkSkin ? rgba(1, 1, 1, 0.14) : rgba(0.15, 0.24, 0.38, 0.12));
          var accentCol = darkSkin ? rgba(0.48, 0.72, 1.0, 1) : rgba(0.16, 0.45, 0.90, 1);
          var shape = $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(0.5, 0.5, Wc - 1, Hc - 1), 18, 18);
          cardBg.setFill; shape.fill;
          cardBorder.setStroke; shape.lineWidth = 1; shape.stroke;

          // 顶部信息栏（直播点 + 节目名 + 完整时间码 + 几何精确居中播控/退出按钮）
          var topY = Hc - 29;
          (podMode.playing ? rgba(0.20, 0.70, 0.49, 1) : rgba(0.62, 0.66, 0.74, 0.85)).setFill;
          $.NSBezierPath.bezierPathWithOvalInRect($.NSMakeRect(16, topY + 6.5, 7, 7)).fill;

          podBtnPlayRect = $.NSMakeRect(Wc - 58, topY - 0.5, 21, 21);
          podBtnCloseRect = $.NSMakeRect(Wc - 33, topY - 0.5, 21, 21);
          var pillBg = darkSkin ? rgba(1, 1, 1, 0.12) : rgba(0.12, 0.20, 0.34, 0.08);
          pillBg.setFill;
          $.NSBezierPath.bezierPathWithOvalInRect(podBtnPlayRect).fill;
          $.NSBezierPath.bezierPathWithOvalInRect(podBtnCloseRect).fill;

          INK.setFill;
          INK.setStroke;
          var pcx = podBtnPlayRect.origin.x + 10.5, pcy = podBtnPlayRect.origin.y + 10.5;
          if (podMode.playing) {
            $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(pcx - 4.0, pcy - 4.2, 2.5, 8.4), 0.9, 0.9).fill;
            $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(pcx + 1.5, pcy - 4.2, 2.5, 8.4), 0.9, 0.9).fill;
          } else {
            var tri = $.NSBezierPath.bezierPath;
            tri.moveToPoint($.NSMakePoint(pcx - 2.6, pcy - 4.4));
            tri.lineToPoint($.NSMakePoint(pcx - 2.6, pcy + 4.4));
            tri.lineToPoint($.NSMakePoint(pcx + 4.4, pcy));
            tri.closePath;
            tri.fill;
          }
          var ccx = podBtnCloseRect.origin.x + 10.5, ccy = podBtnCloseRect.origin.y + 10.5;
          var xPath = $.NSBezierPath.bezierPath;
          xPath.moveToPoint($.NSMakePoint(ccx - 3.3, ccy - 3.3));
          xPath.lineToPoint($.NSMakePoint(ccx + 3.3, ccy + 3.3));
          xPath.moveToPoint($.NSMakePoint(ccx - 3.3, ccy + 3.3));
          xPath.lineToPoint($.NSMakePoint(ccx + 3.3, ccy - 3.3));
          xPath.lineWidth = 1.6;
          xPath.lineCapStyle = $.NSLineCapStyleRound;
          xPath.stroke;

          // 动态测宽绘制时间码（兼容数小时长播客 1:16:46 / 2:45:10，绝不换行裁切）
          var timeLeftX = podBtnPlayRect.origin.x - 8;
          if (podMode.timeLabel) {
            var tAttrs = $.NSMutableDictionary.alloc.init;
            tAttrs.setObjectForKey($.NSFont.monospacedDigitSystemFontOfSizeWeight(10.5, 0.2), $.NSFontAttributeName);
            tAttrs.setObjectForKey(SUB, $.NSForegroundColorAttributeName);
            var tStr = $.NSString.stringWithString(String(podMode.timeLabel));
            var tSz = tStr.sizeWithAttributes(tAttrs);
            timeLeftX = podBtnPlayRect.origin.x - 10 - Math.ceil(tSz.width);
            tStr.drawAtPointWithAttributes($.NSMakePoint(timeLeftX, topY + (20 - tSz.height) / 2), tAttrs);
          }

          var rawHeader = (podMode.showTitle ? podMode.showTitle + ' · ' : '') + (podMode.title || '播客字幕同步');
          var hAttrs = $.NSMutableDictionary.alloc.init;
          hAttrs.setObjectForKey(fontAt(11, true), $.NSFontAttributeName);
          hAttrs.setObjectForKey(accentCol, $.NSForegroundColorAttributeName);
          var headerAvailW = Math.max(80, timeLeftX - 10 - 28);
          var cleanHeader = truncateTextToWidth(rawHeader, hAttrs, headerAvailW);
          var hNs = $.NSString.stringWithString(cleanHeader);
          var hSz = hNs.sizeWithAttributes(hAttrs);
          hNs.drawAtPointWithAttributes($.NSMakePoint(28, topY + (20 - hSz.height) / 2), hAttrs);

          // 字幕正文（顶部向下排布，Cocoa 坐标系从 y 递减）
          var curY = topY - 8;
          var textW = Wc - 32;
          var secText = (podMode.adBreak && podMode.adSkipping)
            ? '⚡ 正在精准定位广告终点并无缝衔接…'
            : (podMode.secondary || '');
          var secFloor = 18 + (podMode.adBreak ? 28 : 0)
            + ((!podMode.adBreak && podMode.highlights && podMode.highlights.length) ? 18 : 0)
            + ((!podMode.adBreak && podMode.adSkipNotice) ? 22 : 0);
          var drawHighlights = podMode.adBreak ? [] : podMode.highlights;
          if (podMode.primary) {
            var pAttr = makeHighlightedAttrStr(podMode.primary, drawHighlights, 14.5, true, INK, accentCol);
            var pH = measureAttrHeight(pAttr, textW);
            curY -= pH;
            pAttr.drawInRect($.NSMakeRect(16, Math.max(secFloor + 12, curY), textW, pH + 4));
          }
          if (secText) {
            var sAttr = makeHighlightedAttrStr(secText, drawHighlights, 13, false, SUB, accentCol);
            var sH = measureAttrHeight(sAttr, textW);
            curY -= (8 + sH);
            sAttr.drawInRect($.NSMakeRect(16, Math.max(secFloor, curY), textW, sH + 4));
          }
          if (podMode.adBreak) {
            var skipLabel = podMode.adSkipping ? '跳过中…' : '⚡ 跳过广告';
            var skipAttrs = $.NSMutableDictionary.alloc.init;
            skipAttrs.setObjectForKey(fontAt(11.5, true), $.NSFontAttributeName);
            skipAttrs.setObjectForKey(podMode.adSkipping ? accentCol : rgba(1, 1, 1, 0.98), $.NSForegroundColorAttributeName);
            var skipSz = $.NSString.stringWithString(skipLabel).sizeWithAttributes(skipAttrs);
            var skipW = Math.max(76, Math.ceil(skipSz.width) + 22);
            podBtnSkipAdRect = $.NSMakeRect(16, 13, skipW, 24);
            var skipPill = $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(podBtnSkipAdRect, 12, 12);
            if (podMode.adSkipping) {
              (darkSkin ? rgba(0.48, 0.72, 1.0, 0.22) : rgba(0.16, 0.45, 0.90, 0.14)).setFill;
              skipPill.fill;
              (darkSkin ? rgba(0.48, 0.72, 1.0, 0.55) : rgba(0.16, 0.45, 0.90, 0.45)).setStroke;
              skipPill.lineWidth = 1;
              skipPill.stroke;
            } else {
              accentCol.setFill;
              skipPill.fill;
            }
            drawCenteredText(skipLabel, podBtnSkipAdRect, skipAttrs);
          } else {
            podBtnSkipAdRect = null;
            var footY = 12;
            if (podMode.highlights && podMode.highlights.length) {
              var hlStr = '★ 词书命中：' + podMode.highlights.slice(0, 5).join(' · ');
              var hlAttrs = $.NSMutableDictionary.alloc.init;
              hlAttrs.setObjectForKey(fontAt(10.5, true), $.NSFontAttributeName);
              hlAttrs.setObjectForKey(accentCol, $.NSForegroundColorAttributeName);
              $.NSString.stringWithString(hlStr).drawInRectWithAttributes($.NSMakeRect(16, footY, textW, 16), hlAttrs);
              footY += 20;
            }
            if (podMode.adSkipNotice) {
              var nAttrs = $.NSMutableDictionary.alloc.init;
              nAttrs.setObjectForKey(fontAt(10.5, true), $.NSFontAttributeName);
              var nTextCol = darkSkin ? rgba(0.44, 0.90, 0.70, 1) : rgba(0.08, 0.54, 0.36, 1);
              nAttrs.setObjectForKey(nTextCol, $.NSForegroundColorAttributeName);
              var nText = truncateTextToWidth(String(podMode.adSkipNotice), nAttrs, textW - 18);
              var nSz = $.NSString.stringWithString(nText).sizeWithAttributes(nAttrs);
              var nRect = $.NSMakeRect(16, footY, Math.min(textW, Math.ceil(nSz.width) + 18), 19);
              (darkSkin ? rgba(0.14, 0.68, 0.46, 0.22) : rgba(0.14, 0.68, 0.46, 0.14)).setFill;
              $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(nRect, 9.5, 9.5).fill;
              drawCenteredText(nText, nRect, nAttrs);
            }
          }

          // 底部极细实时进度条
          var barY = 5, barW = Wc - 32;
          (darkSkin ? rgba(1, 1, 1, 0.12) : rgba(0.12, 0.20, 0.34, 0.10)).setFill;
          $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(16, barY, barW, 3.2), 1.6, 1.6).fill;
          var prog = Math.max(0, Math.min(1, Number(podMode.progress) || 0));
          if (prog > 0) {
            accentCol.setFill;
            $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(16, barY, Math.max(6, barW * prog), 3.2), 1.6, 1.6).fill;
          }
        } catch (e) {}
      },
    }});
    podSubWin = $.DWPatrickWindow.alloc.initWithContentRectStyleMaskBackingDefer(
      $.NSMakeRect(0, 0, podSubW, podSubH),
      $.NSWindowStyleMaskNonactivatingPanel, $.NSBackingStoreBuffered, false);
    podSubWin.hidesOnDeactivate = false;
    podSubWin.opaque = false; podSubWin.backgroundColor = $.NSColor.clearColor;
    podSubWin.level = $.NSFloatingWindowLevel + 1;
    podSubWin.hasShadow = true;
    podSubWin.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorIgnoresCycle;
    podSubView = $[PName].alloc.initWithFrame($.NSMakeRect(0, 0, podSubW, podSubH));
    var GlassCls = $.NSClassFromString('NSGlassEffectView');
    if (GlassCls) {
      // 注意：macOS 26 NSGlassEffectView 内部 _NSCoreHostingView 盖在 contentView 之上会吞掉 hitTest 与 acceptsFirstMouse，
      // 必须将交互绘制层 podSubView 作为兄弟视图叠在 podSubGlass 上方，才能让右上角 ❚❚ 与 ✕ 首次点击即响应。
      podSubGlass = GlassCls.alloc.initWithFrame($.NSMakeRect(0, 0, podSubW, podSubH));
      podSubGlass.cornerRadius = 18;
      podSubGlass.style = darkSkin ? 3 : 0;
      podSubWin.contentView.addSubview(podSubGlass);
      podSubWin.contentView.addSubview(podSubView);
    } else {
      podSubWin.contentView.addSubview(podSubView);
    }
  })();

  function applyPodcastLiveState(p){
    if (!p || !p.active) {
      if (podMode.active) {
        podMode.active = false;
        podMode.cardCollapsed = false;
        podMode.adBreak = false;
        podMode.adSkipping = false;
        podMode.adSkipNotice = '';
        podMode._highlightsSig = '';
        podBtnSkipAdRect = null;
        if (podSubWin && podSubWin.isVisible) podSubWin.orderOut($());
        if (st.mode === 'podcast') { st.mode = 'idle'; st.idleHoldUntil = Date.now() + 1800; }
        requestGripDisplay(true);
        wakeMainLoop();
      }
      return;
    }
    var wasActive = podMode.active;
    var nextPodId = String(p.podcastId || p.title || '');
    if (!wasActive || (nextPodId && podMode.podcastId && nextPodId !== podMode.podcastId)) {
      podMode.cardCollapsed = false;
    }
    podMode.podcastId = nextPodId;
    var nextPlaying = Boolean(p.playing);
    var nextAdBreak = Boolean(p.adBreak);
    var nextAdSkipping = Boolean(p.adSkipping);
    var nextAdSkipNotice = String(p.adSkipNotice || '');
    var nextTitle = p.title || '';
    var nextShowTitle = p.showTitle || '';
    var nextPrimary = p.primary || '';
    var nextSecondary = (nextAdBreak && nextAdSkipping)
      ? '⚡ 正在精准定位广告终点并无缝衔接…'
      : (p.secondary || '');
    var nextHighlights = Array.isArray(p.highlights) ? p.highlights : [];
    var nextHighlightsSig = nextHighlights.join('|');
    var nextTimeLabel = p.timeLabel || '';
    var nextProgress = Number(p.progress) || 0;

    var gripChanged = !wasActive || podMode.playing !== nextPlaying;
    var layoutChanged = !wasActive
      || podMode.adBreak !== nextAdBreak
      || podMode.adSkipping !== nextAdSkipping
      || podMode.adSkipNotice !== nextAdSkipNotice
      || podMode.primary !== nextPrimary
      || podMode.secondary !== nextSecondary
      || (podMode._highlightsSig || '') !== nextHighlightsSig;
    var subChanged = layoutChanged
      || podMode.playing !== nextPlaying
      || podMode.title !== nextTitle
      || podMode.showTitle !== nextShowTitle
      || podMode.timeLabel !== nextTimeLabel
      || Math.abs((podMode.progress || 0) - nextProgress) > 0.002;

    podMode.active = true;
    podMode.playing = nextPlaying;
    podMode.adBreak = nextAdBreak;
    podMode.adSkipping = nextAdSkipping;
    podMode.adSkipNotice = nextAdSkipNotice;
    if (!nextAdBreak) podBtnSkipAdRect = null;
    podMode.title = nextTitle;
    podMode.showTitle = nextShowTitle;
    podMode.primary = nextPrimary;
    podMode.secondary = nextSecondary;
    podMode.highlights = nextHighlights;
    podMode._highlightsSig = nextHighlightsSig;
    podMode.timeLabel = nextTimeLabel;
    podMode.progress = nextProgress;
    if (!wasActive) {
      // 刚切入播客形态：立刻静止、关闭背词抽查/气泡干扰，并将主循环降频至低功耗巡检
      bubble = null; st.target = null; st.animSeq = null; st.frame = FR.idle0;
      if (st.mode !== 'drag') st.mode = 'podcast';
      hideQuizCard(); hideSpeakCard();
      hideBubbleWin();
      if (typeof idleTimerWin !== 'undefined' && idleTimerWin && idleTimerWin.isVisible) idleTimerWin.orderOut($());
      if (typeof idleNudgeWin !== 'undefined' && idleNudgeWin && idleNudgeWin.isVisible) idleNudgeWin.orderOut($());
      if (!inMainTick) scheduleNextMainTick(Date.now());
    }
    if (subChanged) {
      if (!podMode.cardCollapsed) {
        if (layoutChanged) {
          try { layoutPodSubWinSize(); } catch (e) {}
        }
        if (podSubWin && !podSubWin.isVisible) {
          syncPodSubWinPosition();
          podSubWin.orderFrontRegardless;
        }
        if (podSubView) podSubView.setNeedsDisplay(true);
      } else if (podSubWin && podSubWin.isVisible) {
        podSubWin.orderOut($());
      }
    }
    if (gripChanged) {
      requestGripDisplay(true);
    }
  }

  /* ── 派大星「小说桌面翻页条」：用户在桌面即可直接点左右翻页或触发 AI 翻译 ── */
  var novelMode = { active: false, title: '', pageIndex: 0, totalPages: 1, translating: false, translateStatus: '' };
  var novelDockWin = null, novelDockView = null, novelDockGlass = null;
  var novelDockW = 342, novelDockH = 42;
  var novelPrevRect = null, novelNextRect = null, novelTransRect = null;
  var novelDrag = null;

  function syncNovelDockPosition(){
    if (!novelDockWin || !novelMode.active) return;
    var sf = win.screen ? win.screen.visibleFrame : screen;
    var minX = sf.origin.x + 8, maxX = sf.origin.x + sf.size.width - novelDockW - 8;
    var minY = sf.origin.y + 8, maxY = sf.origin.y + sf.size.height - novelDockH - 8;
    var nx = Math.round(x + (W - novelDockW) / 2);
    var ny = Math.round(y - novelDockH - 8);
    if (ny < minY) ny = Math.round(y + H + 8);
    // 若抽查卡同时可见，自动避让抽查卡，不互相遮挡按钮
    if (quizWin && quizWin.isVisible) {
      var qf = quizWin.frame;
      var overlaps = nx < qf.origin.x + qf.size.width + 6 && nx + novelDockW + 6 > qf.origin.x
        && ny < qf.origin.y + qf.size.height + 6 && ny + novelDockH + 6 > qf.origin.y;
      if (overlaps) {
        if (qf.origin.x >= x) nx = Math.round(qf.origin.x - novelDockW - 10);
        else nx = Math.round(qf.origin.x + qf.size.width + 10);
      }
    }
    nx = Math.max(minX, Math.min(maxX, nx));
    ny = Math.max(minY, Math.min(maxY, ny));
    novelDockWin.setFrameOrigin($.NSMakePoint(nx, ny));
  }

  function triggerNovelAction(action, dir){
    if (action === 'translate') {
      if (!novelMode.translating) {
        novelMode.translating = true;
        novelMode.translateStatus = '✨ AI 正在翻译本页…';
        if (novelDockView) novelDockView.setNeedsDisplay(true);
        if (!podMode.active) requestGripDisplay(true);
        postUrl('http://127.0.0.1:' + M.port + '/pet-novel-page.php?action=translate', '');
        wakeCmdPoll(0.15);
      }
      return true;
    }
    var curIdx = Number(novelMode.pageIndex) || 0;
    var totalP = Math.max(1, Number(novelMode.totalPages) || 1);
    if (Number(dir) < 0) {
      if (curIdx > 0) {
        novelMode.pageIndex = curIdx - 1;
        if (novelDockView) novelDockView.setNeedsDisplay(true);
        postUrl('http://127.0.0.1:' + M.port + '/pet-novel-page.php?dir=-1', '');
        wakeCmdPoll(0.12);
      }
      return true;
    }
    if (Number(dir) > 0) {
      if (curIdx < totalP - 1) {
        novelMode.pageIndex = curIdx + 1;
        if (novelDockView) novelDockView.setNeedsDisplay(true);
        postUrl('http://127.0.0.1:' + M.port + '/pet-novel-page.php?dir=1', '');
        wakeCmdPoll(0.12);
      }
      return true;
    }
    return false;
  }

  (function buildNovelDockWin(){
    var NName = 'DWNovelDockView' + Date.now();
    function hitPadRect(r, pad){
      if (!r) return false;
      return $.NSMakeRect(r.origin.x - pad, r.origin.y - pad, r.size.width + pad * 2, r.size.height + pad * 2);
    }
    ObjC.registerSubclass({ name: NName, superclass: 'NSView', methods: {
      'acceptsFirstResponder': function(){ return true; },
      'keyDown:': function(e){ patrickKeyEvent(e, true); wakeMainLoop(); },
      'keyUp:': function(e){ patrickKeyEvent(e, false); wakeMainLoop(); },
      'flagsChanged:': function(e){ patrickFlagsChanged(e); wakeMainLoop(); },
      'acceptsFirstMouse:': { types: ['bool', ['id']], implementation: function(e){ return true; } },
      'mouseDownCanMoveWindow': { types: ['bool', []], implementation: function(){ return false; } },
      'mouseDown:': function(e){
        focusPatrickWindow(novelDockWin);
        wakeMainLoop();
        var pt = novelDockView.convertPointFromView(e.locationInWindow, $());
        if (novelPrevRect && $.NSPointInRect(pt, hitPadRect(novelPrevRect, 4))) {
          triggerNovelAction('turn', -1);
          return;
        }
        if (novelNextRect && $.NSPointInRect(pt, hitPadRect(novelNextRect, 4))) {
          triggerNovelAction('turn', 1);
          return;
        }
        if (novelTransRect && $.NSPointInRect(pt, hitPadRect(novelTransRect, 4))) {
          triggerNovelAction('translate', 0);
          return;
        }
        var m = $.NSEvent.mouseLocation;
        novelDrag = { sx: m.x, sy: m.y, gx: x, gy: y, moved: false };
      },
      'mouseDragged:': function(e){
        if (!novelDrag) return;
        var m = $.NSEvent.mouseLocation;
        var dx = m.x - novelDrag.sx, dy = m.y - novelDrag.sy;
        if (!novelDrag.moved && Math.abs(dx) + Math.abs(dy) > 3) novelDrag.moved = true;
        if (novelDrag.moved) {
          x = Math.max(screen.origin.x, Math.min(novelDrag.gx + dx, screen.origin.x + screen.size.width - W));
          y = Math.max(screen.origin.y, Math.min(novelDrag.gy + dy, screen.origin.y + screen.size.height - H));
          win.setFrameOrigin($.NSMakePoint(x, y));
          syncNovelDockPosition();
        }
      },
      'mouseUp:': function(e){
        if (novelDrag && novelDrag.moved) savePos();
        novelDrag = null;
      },
      'drawRect:': function(rect){
        try {
          var Wc = novelDockW, Hc = novelDockH;
          var curIdx = Number(novelMode.pageIndex) || 0;
          var totalP = Math.max(1, Number(novelMode.totalPages) || 1);
          var atStart = curIdx <= 0;
          var atEnd = curIdx >= totalP - 1;
          var bg = darkSkin ? rgba(0.08, 0.11, 0.19, novelDockGlass ? 0.78 : 0.88) : rgba(0.99, 0.995, 1.0, novelDockGlass ? 0.78 : 0.90);
          var border = darkSkin ? rgba(1, 1, 1, 0.16) : rgba(0.18, 0.30, 0.46, 0.18);
          var accentCol = darkSkin ? rgba(0.48, 0.72, 1.0, 1) : rgba(0.16, 0.45, 0.90, 1);
          var pillBg = darkSkin ? rgba(1, 1, 1, 0.12) : rgba(0.14, 0.28, 0.48, 0.08);
          var dimPillBg = darkSkin ? rgba(1, 1, 1, 0.05) : rgba(0.14, 0.28, 0.48, 0.035);
          var dimInk = darkSkin ? rgba(0.91, 0.93, 0.97, 0.34) : rgba(0.16, 0.20, 0.25, 0.32);
          var card = $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(0.5, 0.5, Wc - 1, Hc - 1), 20, 20);
          bg.setFill; card.fill; border.setStroke; card.lineWidth = 1; card.stroke;

          novelPrevRect = $.NSMakeRect(7, 7, 72, 28);
          novelNextRect = $.NSMakeRect(Wc - 150, 7, 72, 28);
          novelTransRect = $.NSMakeRect(Wc - 73, 7, 66, 28);

          (atStart ? dimPillBg : pillBg).setFill;
          $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(novelPrevRect, 14, 14).fill;
          (atEnd ? dimPillBg : pillBg).setFill;
          $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(novelNextRect, 14, 14).fill;

          var transPill = $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(novelTransRect, 14, 14);
          if (novelMode.translating) {
            (darkSkin ? rgba(0.48, 0.72, 1.0, 0.22) : rgba(0.16, 0.45, 0.90, 0.14)).setFill;
            transPill.fill;
            (darkSkin ? rgba(0.48, 0.72, 1.0, 0.55) : rgba(0.16, 0.45, 0.90, 0.45)).setStroke;
            transPill.lineWidth = 1;
            transPill.stroke;
          } else {
            accentCol.setFill;
            transPill.fill;
          }

          var prevAttr = $.NSMutableDictionary.alloc.init;
          prevAttr.setObjectForKey(fontAt(11.5, true), $.NSFontAttributeName);
          prevAttr.setObjectForKey(atStart ? dimInk : INK, $.NSForegroundColorAttributeName);
          drawCenteredText('◀ 上一页', novelPrevRect, prevAttr);

          var nextAttr = $.NSMutableDictionary.alloc.init;
          nextAttr.setObjectForKey(fontAt(11.5, true), $.NSFontAttributeName);
          nextAttr.setObjectForKey(atEnd ? dimInk : INK, $.NSForegroundColorAttributeName);
          drawCenteredText('下一页 ▶', novelNextRect, nextAttr);

          var tAttr = $.NSMutableDictionary.alloc.init;
          tAttr.setObjectForKey(fontAt(11, true), $.NSFontAttributeName);
          tAttr.setObjectForKey(novelMode.translating ? accentCol : rgba(1, 1, 1, 0.98), $.NSForegroundColorAttributeName);
          drawCenteredText(novelMode.translating ? '✨ 译中…' : '✨ 译', novelTransRect, tAttr);

          var pageStr = (curIdx + 1) + ' / ' + totalP;
          var pAttr = $.NSMutableDictionary.alloc.init;
          pAttr.setObjectForKey($.NSFont.monospacedDigitSystemFontOfSizeWeight(11.5, 0.3), $.NSFontAttributeName);
          pAttr.setObjectForKey(accentCol, $.NSForegroundColorAttributeName);
          drawCenteredText(pageStr, $.NSMakeRect(82, 7, Wc - 235, 28), pAttr);
        } catch (e) {}
      },
    }});
    novelDockWin = $.DWPatrickWindow.alloc.initWithContentRectStyleMaskBackingDefer(
      $.NSMakeRect(0, 0, novelDockW, novelDockH),
      $.NSWindowStyleMaskNonactivatingPanel, $.NSBackingStoreBuffered, false);
    novelDockWin.hidesOnDeactivate = false;
    novelDockWin.becomesKeyOnlyIfNeeded = false;
    novelDockWin.opaque = false; novelDockWin.backgroundColor = $.NSColor.clearColor;
    novelDockWin.level = $.NSFloatingWindowLevel + 1;
    novelDockWin.hasShadow = true;
    novelDockWin.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorIgnoresCycle;
    novelDockView = $[NName].alloc.initWithFrame($.NSMakeRect(0, 0, novelDockW, novelDockH));
    novelDockView.toolTip = '点击翻页或选中后按 ← / → / 空格 翻页 · T 翻译本页';
    var GlassCls2 = $.NSClassFromString('NSGlassEffectView');
    if (GlassCls2) {
      novelDockGlass = GlassCls2.alloc.initWithFrame($.NSMakeRect(0, 0, novelDockW, novelDockH));
      novelDockGlass.cornerRadius = 20;
      novelDockGlass.style = darkSkin ? 3 : 0;
      novelDockWin.contentView.addSubview(novelDockGlass);
      novelDockWin.contentView.addSubview(novelDockView);
    } else {
      novelDockWin.contentView.addSubview(novelDockView);
    }
  })();

  function applyNovelLiveState(n){
    if (!n || !n.active) {
      if (novelMode.active) {
        novelMode.active = false;
        novelMode.translating = false;
        novelMode.translateStatus = '';
        if (novelDockWin) {
          returnPatrickFocus(novelDockWin);
          if (novelDockWin.isVisible) novelDockWin.orderOut($());
        }
        if (st.mode === 'novel') { st.mode = 'idle'; st.idleHoldUntil = Date.now() + 1800; }
        if (!podMode.active) {
          requestGripDisplay(true);
          wakeMainLoop();
        }
      }
      return;
    }
    var wasActive = novelMode.active;
    var nextPageIdx = Number(n.pageIndex) || 0;
    var nextTotal = Math.max(1, Number(n.totalPages) || 1);
    var nextTranslating = Boolean(n.translating);
    var nextTransStatus = String(n.translateStatus || '');
    var dockChanged = !wasActive
      || novelMode.pageIndex !== nextPageIdx
      || novelMode.totalPages !== nextTotal
      || novelMode.translating !== nextTranslating;
    var gripChanged = !wasActive || novelMode.translating !== nextTranslating;
    novelMode.active = true;
    novelMode.title = n.title || '';
    novelMode.pageIndex = nextPageIdx;
    novelMode.totalPages = nextTotal;
    novelMode.translating = nextTranslating;
    novelMode.translateStatus = nextTransStatus;
    if (!wasActive && !podMode.active) {
      // 刚切入小说阅读形态：立刻安静坐姿，取消散步/抽查/气泡，主循环降频巡检
      st.mode = 'novel'; st.target = null; st.animSeq = null; st.frame = FR.idle0;
      st.quiz = false; bubble = null;
      hideBubbleWin(); hideQuizCard(); pauseQuizPoll(); pauseBubblePoll();
      if (typeof idleTimerWin !== 'undefined' && idleTimerWin && idleTimerWin.isVisible) idleTimerWin.orderOut($());
      if (typeof idleNudgeWin !== 'undefined' && idleNudgeWin && idleNudgeWin.isVisible) idleNudgeWin.orderOut($());
      if (!inMainTick) scheduleNextMainTick(Date.now());
    }
    if (dockChanged) {
      syncNovelDockPosition();
      if (novelDockWin && !novelDockWin.isVisible) novelDockWin.orderFrontRegardless;
      if (novelDockView) novelDockView.setNeedsDisplay(true);
    }
    if (gripChanged && !podMode.active) {
      requestGripDisplay(true);
      wakeMainLoop();
    }
  }

  var GripClass = ObjC.registerSubclass({ name: 'DWPatrickGrip', superclass: 'NSView', methods: {
    'acceptsFirstResponder': function(){ return true; },
    'keyDown:': function(e){ patrickKeyEvent(e, true); wakeMainLoop(); },
    'keyUp:': function(e){ patrickKeyEvent(e, false); wakeMainLoop(); },
    'flagsChanged:': function(e){ patrickFlagsChanged(e); wakeMainLoop(); },
    'mouseDownCanMoveWindow': function(){ return false; },
    'drawRect:': function(rect){
      // 不 fill 背景:窗口 backgroundColor=clear、视图不画底色即保持透明。
      var f = win.frame;
      if (podMode.active) {
        // 播客专属像素坐姿耳机形态：完全不晃动、不倾斜、不弹委屈/生气
        var podR = $.NSMakeRect(0, 0, f.size.width, f.size.height);
        drawPodcastPatrickScene(podR);
        return;
      }
      if (novelMode.active) {
        // 小说专属像素捧书阅读形态：安静坐姿戴眼镜捧书，不晃动、不散步
        var novR = $.NSMakeRect(0, 0, f.size.width, f.size.height);
        drawNovelPatrickScene(novR);
        return;
      }
      // 答错:整窗轻微左右抖动(用平移整个绘制内容模拟)
      var shakeX = 0;
      if (st.shakeUntil && Date.now() < st.shakeUntil) {
        var sp = (st.shakeUntil - Date.now()) / 420;
        shakeX = Math.sin(Date.now() / 28) * 7 * sp;
      }
      if (st.listenTap && !reduceMotion()) {
        var lp = (Date.now() - st.listenTap) / 560;
        if (lp < 1) shakeX += Math.sin(lp * Math.PI * 6) * 5 * Math.pow(1 - lp, 2);
      }
      // 点击开窗时的「蓄力→弹起」:整幅精灵缩放 + 下沉/上浮。
      // 用变换套在 sprite 与特效上(气泡不动,否则文字会跟着抖)。
      var sx = 1, sy = 1, dy = 0, sadTilt = 0;
      if (typeof idleState !== 'undefined' && idleState.phase === 1 && idleState.eligible && st.mode === 'idle' && !reduceMotion()) {
        // 委屈姿态:明显低头缩身 + 缓慢叹气起伏 + 轻微抽泣摇晃
        var sighPhase = (Date.now() % 2800) / 2800;
        var sighWave = Math.sin(sighPhase * Math.PI * 2);
        var sniffle = Math.sin(Date.now() / 190) * (sighPhase > 0.62 && sighPhase < 0.88 ? 1.8 : 0);
        sx = 1.03 - sighWave * 0.015;
        sy = 0.90 + sighWave * 0.032;
        dy = -5 + sighWave * 2.2;
        shakeX += sniffle;
        sadTilt = Math.sin(Date.now() / 1100) * 3.8 - 2.2;
      }
      if (typeof idleState !== 'undefined' && idleState.phase === 2 && idleState.eligible && st.mode === 'idle' && !reduceMotion()) {
        var stomp = Date.now() % 9000;
        if (stomp < 600) dy = Math.abs(Math.sin(stomp / 600 * Math.PI * 2)) * 5;
      }
      if (st.clickFx) {
        var cp = (Date.now() - st.clickFx.start) / st.clickFx.dur;
        if (cp >= 1) { st.clickFx = null; }
        else {
          if (cp < 0.21) {
            // 0–90ms 蓄力:压扁 + 下沉
            var q = cp / 0.21;
            var qe = 1 - Math.pow(1 - q, 2);
            sx = 1 + 0.06 * qe; sy = 1 - 0.06 * qe; dy = -6 * qe;
          } else {
            // 90ms 之后:回弹过冲,恢复原状
            var r = (cp - 0.21) / 0.79;
            var re = Math.pow(1 - r, 2);
            sx = 1 - 0.05 * re; sy = 1 + 0.05 * re; dy = 3 * re - 3 * re * (1 - r);
          }
        }
      }
      var R = $.NSMakeRect(
        shakeX + f.size.width * (1 - sx) / 2,
        dy + f.size.height * (1 - sy) / 2,
        f.size.width * sx, f.size.height * sy);
      // 朗读时声音包络驱动起伏,慢节拍驱动摆动;只变换精灵,文字卡保持稳定。
      var motion = speakMotion && speakMotion.amount > 0.01 && !reduceMotion();
      if (motion) {
        var m=speakMotion, t=(Date.now()-m.started)/1000, a=m.amount;
        var breath=Math.sin(t*3.8), nod=Math.max(0,Math.sin(t*7.2))*m.level;
        var scaleX=1-a*(0.035+breath*0.008+nod*0.013);
        var scaleY=1-a*(0.035-breath*0.011-nod*0.014);
        R=$.NSMakeRect(shakeX+f.size.width*(1-scaleX)/2+a*Math.sin(t*3.1)*2,
          f.size.height*(1-scaleY)/2+a*(breath*1.8+nod*3),f.size.width*scaleX,f.size.height*scaleY);
        $.NSGraphicsContext.saveGraphicsState;
        var tr=$.NSAffineTransform.transform;
        tr.translateXByYBy(f.size.width/2,f.size.height*0.15);
        tr.rotateByDegrees(a*(Math.sin(t*3.1)*1.7+Math.sin(t*6.2)*m.level*0.7));
        tr.translateXByYBy(-f.size.width/2,-f.size.height*0.15); tr.concat;
      }
      if (typeof idleState !== 'undefined' && idleState.phase === 2 && idleState.eligible) {
        R = $.NSMakeRect(R.origin.x + R.size.width*.04, R.origin.y, R.size.width*.92, R.size.height*.88);
      }
      var sadTilted = Math.abs(sadTilt) > 0.05 && !motion;
      if (sadTilted) {
        $.NSGraphicsContext.saveGraphicsState;
        var str = $.NSAffineTransform.transform;
        str.translateXByYBy(f.size.width / 2, f.size.height * 0.14);
        str.rotateByDegrees(sadTilt);
        str.translateXByYBy(-f.size.width / 2, -f.size.height * 0.14);
        str.concat;
      }
      drawSprite(st.frame, R);
      if (typeof drawIdleMood === 'function') drawIdleMood(st.frame, R);
      drawSpeechMouth(st.frame, R);
      drawFx(R);
      if (sadTilted) $.NSGraphicsContext.restoreGraphicsState;
      if (motion) $.NSGraphicsContext.restoreGraphicsState;
      drawBubble();
    },
    'acceptsFirstMouse:': function(){ return true; },
    'mouseDown:': function(e){
      focusPatrickWindow(win);
      clearWalkKeys();
      // 拖动必须用**屏幕坐标** NSEvent.mouseLocation:e.locationInWindow 是窗口局部坐标,
      // 窗口一移动局部坐标就变,会形成负反馈 → 拖动跟不上鼠标(卡片形态同款坑)。
      var m = $.NSEvent.mouseLocation;
      downState = { sx: m.x, sy: m.y, gx: x, gy: y, t: Date.now(), moved: false };
      wakeMainLoop();
    },
    'mouseDragged:': function(e){
      if (!downState) return;
      lastActivityAt = Date.now();
      var m = $.NSEvent.mouseLocation;
      var dx = m.x - downState.sx, dy = m.y - downState.sy;
      if (!downState.moved && Math.abs(dx) + Math.abs(dy) > 4) {
        downState.moved = true;
        st.mode = 'drag'; bubble = null; hideBubbleWin(); st.target = null; st.animSeq = null; st.frame = FR.idle0;
      }
      if (downState.moved) {
        // 拖动只移动窗口,内容不变 —— 用 setFrameOrigin(不触发重绘),setFrame:display:YES
        // 每次鼠标事件都同步重画整窗,是"拖动卡顿"的根因。
        x = Math.max(screen.origin.x, Math.min(downState.gx + dx, screen.origin.x + screen.size.width - W));
        y = Math.max(screen.origin.y, Math.min(downState.gy + dy, screen.origin.y + screen.size.height - H));
        win.setFrameOrigin($.NSMakePoint(x, y));
        syncQuizWinPosition();   // 抽查卡跟着一起走
        syncSpeakWinPosition();
        syncPodSubWinPosition(); // 播客双语字幕卡跟着一起走
        syncNovelDockPosition(); // 小说翻页条跟着一起走
        if (bubbleWin && bubbleShown) layoutBubbleWin(false);   // 气泡跟随
      }
    },
    'mouseUp:': function(e){
      if (!downState) return;
      var wasDrag = downState.moved, dt = Date.now() - downState.t;
      downState = null;
      if (wasDrag) { savePos(); st.mode = podMode.active ? 'podcast' : (novelMode.active ? 'novel' : 'idle'); st.idleHoldUntil = Date.now() + 2200; st.blinkAt = Date.now() + 900; if (!podMode.active && !novelMode.active) wakeMainLoop(); return; }
      if (dt < 600) handleClick();
    },
    'mouseEntered:': function(e){ st.hover = true; if (!podMode.active && !novelMode.active) wakeMainLoop(); },
    'mouseExited:': function(e){ st.hover = false; if (!podMode.active && !novelMode.active) wakeMainLoop(); },
  }});
  var grip = $.DWPatrickGrip.alloc.initWithFrame($.NSMakeRect(0, 0, W, H));
  grip.autoresizingMask = $.NSViewWidthSizable | $.NSViewHeightSizable;
  win.contentView.addSubview(grip);
  var track = $.NSTrackingArea.alloc.initWithRectOptionsOwnerUserInfo(
    $.NSMakeRect(0, 0, W, H),
    $.NSTrackingMouseEnteredAndExited | $.NSTrackingActiveAlways | $.NSTrackingAssumeInside,
    grip, $());
  grip.addTrackingArea(track);
  win.orderFrontRegardless;   // 无焦点窗口必须显式上屏,否则进程活着但窗口永不可见

  var lastSavedPosX = NaN, lastSavedPosY = NaN;
  function savePos(){
    var rx = Math.round(x), ry = Math.round(y);
    if (rx === lastSavedPosX && ry === lastSavedPosY) return;
    lastSavedPosX = rx; lastSavedPosY = ry;
    $.NSString.stringWithString(JSON.stringify({ x: x, y: y })).writeToFileAtomicallyEncodingError(M.posFile, true, $.NSUTF8StringEncoding, $());
  }
  function playSeq(seq, ms, once, then){
    if (!seq) { st.animSeq = null; st.animThen = null; return; }
    st.animSeq = seq; st.animSeqIdx = 0; st.animSeqFrame = seq[0];
    st.animTickMs = ms || 140; st.animLast = Date.now(); st.animSeqOnce = !!once; st.animThen = then || null;
    wakeMainLoop();
  }
  function postUrl(u, body){
    var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString(u));
    req.setHTTPMethod('POST');
    req.setValueForHTTPHeaderField('1', 'X-WordPaper-Local');
    if (body) {
      req.setHTTPBody($.NSString.stringWithString(body).dataUsingEncoding($.NSUTF8StringEncoding));
      req.setValueForHTTPHeaderField('application/json', 'Content-Type');
    }
    $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(req, $.NSOperationQueue.mainQueue, function(resp, data, err){});
  }
  /* ── 词状态:新词 vs 艾宾浩斯倒计时 ─────────────────────────
   * 每 60s 拉 /pet-word-status.json 缓存;悬停气泡据此区分:
   *   🆕 还没背第一遍(桌面新词)
   *   ⏳ 艾宾浩斯倒计时(已进记忆本,第 N 轮,还差多久考)
   *   ❗ 到期该复习
   * 悬停气泡同时把两类词都列出来(各自最多 3 个),一眼看清"接下来该干嘛"。 */
  var wordStatus = [];          // [{word,kind,stage,dueInMs}]
  var statusLastAt = 0;
  function fmtDue(ms) {
    var min = Math.round(ms / 60000);
    if (min < 60) return min + ' 分钟';
    var h = Math.floor(min / 60), m = min % 60;
    if (h < 24) return h + ' 小时' + (m ? ' ' + m + ' 分' : '');
    return Math.round(h / 24) + ' 天';
  }
  function statusLines(){
    if (!wordStatus.length) return null;
    var fresh = [], timing = [], dueNow = [];
    wordStatus.forEach(function (it) {
      if (it.kind === 'new') fresh.push(it.word);
      else if (it.kind === 'due') dueNow.push(it.word);
      else if (it.kind === 'countdown') timing.push(it);
    });
    if (!fresh.length && !timing.length && !dueNow.length) return null;
    var lines = [];
    if (dueNow.length) lines.push({ text: '❗ 该复习了：' + dueNow.slice(0, 3).join('、'), size: 11, bold: true });
    if (timing.length) {
      timing.slice(0, 3).forEach(function (it) {
        lines.push({ text: '⏳ ' + it.word + ' · 第 ' + ((it.stage || 0) + 1) + ' 轮 · ' + fmtDue(it.dueInMs) + '后考', size: 10.5, color: 'sub' });
      });
    }
    if (fresh.length) lines.push({ text: '🆕 还没背：' + fresh.slice(0, 3).join('、'), size: 11 });
    lines.push({ text: '单击选中 · ' + keyboardLabel('start') + ' 背词 · ' + keyboardLabel('help') + ' 快捷键', size: 9, color: 'sub' });
    return lines;
  }
  function showHoverBubble(){
    if (!M.words || !M.words.length) return;
    // 悬停 = 一眼看清两类词:新词 + 倒计时中的词
    var lines = statusLines();
    if (!lines) lines = wordBubbleLines(st.speakIndex >= 0 ? st.speakIndex : 0, true);
    setBubbleState(lines, 8000);
    requestGripDisplay(true);
    wakeMainLoop();
  }
  function pullWordStatus(){
    var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString(M.statusUrl));
    req.setTimeoutInterval(4);
    $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(req, $.NSOperationQueue.mainQueue, function(resp, data, err){
      if (!data) return;
      try {
        var d = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
        if (d && d.ok && d.words) { wordStatus = d.words; statusLastAt = Date.now(); }
      } catch (e) {}
    });
  }
  pullWordStatus();
  var wordStatusTimer = $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(60, true, function(){
    if (podMode.active || idleLocked || idleSleeping) return;
    pullWordStatus();
  });
  try { wordStatusTimer.tolerance = 5.0; } catch (e) {}
  /* 点击 = 朗读当前页的**下一个词**(6 个词轮换),而不是永远读第一个。
   * 每次点击:跳跃 + 气泡显示该词 + 语音读 词→释义→例句→例句中译。 */
  /* 双击派大星 → 弹出**非模态**提问窗(不能 runModal:模态会阻塞 50ms 主循环,
   * 派大星会卡住不动)。用一个独立小窗 + NSTextField + 两个按钮。 */
  var askWin = null, askField = null;
  function closeAskWin(){
    if (askWin) { askWin.orderOut($()); askWin = null; askField = null; }
  }
  function openAskWin(prefill){
    closeAskWin();
    var AW = 360, AH = 132;
    var ax = Math.round(x + (W - AW) / 2);
    var ay = Math.round(y - AH - 12);
    var sf = $.NSScreen.mainScreen.frame;
    ax = Math.max(sf.origin.x + 8, Math.min(ax, sf.origin.x + sf.size.width - AW - 8));
    ay = Math.max(sf.origin.y + 8, Math.min(ay, sf.origin.y + sf.size.height - AH - 8));
    var w = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
      $.NSMakeRect(ax, ay, AW, AH),
      $.NSWindowStyleMaskTitled | $.NSWindowStyleMaskClosable,
      $.NSBackingStoreBuffered, false);
    w.title = '问派大星';
    w.level = $.NSFloatingWindowLevel + 1;
    w.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces;
    var content = w.contentView;

    var label = $.NSTextField.labelWithString('想了解哪个词？随便问：');
    label.frame = $.NSMakeRect(16, AH - 40, AW - 32, 18);
    label.font = $.NSFont.systemFontOfSize(11.5);
    content.addSubview(label);

    var field = $.NSTextField.alloc.initWithFrame($.NSMakeRect(16, AH - 74, AW - 32, 24));
    field.setStringValue($.NSString.stringWithString(prefill || ''));
    field.setPlaceholderString($.NSString.stringWithString('例如：course 怎么记？有什么搭配？'));
    field.font = $.NSFont.systemFontOfSize(13);
    content.addSubview(field);
    askField = field;

    var btnW = 84, btnH = 26;
    var sendBtn = $.NSButton.alloc.initWithFrame($.NSMakeRect(AW - 16 - btnW, 14, btnW, btnH));
    sendBtn.title = '问它';
    sendBtn.bezelStyle = $.NSBezelStyleRounded;
    sendBtn.keyEquivalent = String.fromCharCode(13);     // 回车发送
    content.addSubview(sendBtn);
    var cancelBtn = $.NSButton.alloc.initWithFrame($.NSMakeRect(AW - 16 - btnW * 2 - 8, 14, btnW, btnH));
    cancelBtn.title = '算了';
    cancelBtn.bezelStyle = $.NSBezelStyleRounded;
    cancelBtn.keyEquivalent = String.fromCharCode(27);   // Esc 关闭
    content.addSubview(cancelBtn);

    // 按钮点击走本地事件监听(不改 ObjC 类);回车/Esc 由 keyEquivalent 处理。
    var clickMonitor = $.NSEvent.addLocalMonitorForEventsMatchingMaskHandler($.NSEventMaskLeftMouseUp, function(ev){
      if (!askWin) return ev;
      var loc = ev.locationInWindow;
      if (ev.window !== askWin) return ev;
      var inSend = loc.x >= AW - 16 - btnW && loc.x <= AW - 16 && loc.y >= 14 && loc.y <= 14 + btnH;
      var inCancel = loc.x >= AW - 16 - btnW * 2 - 8 && loc.x <= AW - 16 - btnW - 8 && loc.y >= 14 && loc.y <= 14 + btnH;
      if (inSend) { submitAsk(); return $(); }
      if (inCancel) { closeAskWin(); return $(); }
      return ev;
    });

    function submitAsk(){
      if (!askField) return;
      var q = ObjC.unwrap(askField.stringValue).trim();
      if (!q) return;
      closeAskWin();
      setBubbleState([{ text: '派大星想想…', size: 11 }], 20000);
      requestGripDisplay(true);
      wakeMainLoop();
      postUrl('http://127.0.0.1:' + M.port + '/pet-ask.php',
        JSON.stringify({ index: st.speakIndex >= 0 ? st.speakIndex : 0, question: q, clear: true }));
    }
    askWin = w;
    w.makeKeyAndOrderFront($());
    $.NSApplication.sharedApplication.activateIgnoringOtherApps(true);
    w.makeFirstResponder(field);
  }

  var lastClickAt = 0;
  /* 有题卡时点击重听；空闲时选中派大星，键盘可直接控制走动。 */
  function handleClick(){
    var now = Date.now();
    if (podMode.active) {
      if (now - lastClickAt < 240) return;
      lastClickAt = now;
      if (podMode.cardCollapsed) {
        // 字幕卡被 ✕ 收起后，单击戴耳机的派大星即可立刻重新展开双语字幕卡
        podMode.cardCollapsed = false;
        try { layoutPodSubWinSize(); } catch (e) {}
        if (podSubWin) {
          syncPodSubWinPosition();
          podSubWin.orderFrontRegardless;
        }
        if (podSubView) podSubView.setNeedsDisplay(true);
        return;
      }
      podMode.playing = !podMode.playing;
      if (podSubView) podSubView.setNeedsDisplay(true);
      requestGripDisplay(true);
      postUrl('http://127.0.0.1:' + M.port + '/desktop-live-podcast-action.php', JSON.stringify({ action: 'toggle-play' }));
      wakeCmdPoll(0.15);
      return;
    }
    if (novelMode.active) {
      focusPatrickWindow(win);
      if (novelDockWin && !novelDockWin.isVisible) {
        syncNovelDockPosition();
        novelDockWin.orderFrontRegardless;
      }
      if (novelDockView) novelDockView.setNeedsDisplay(true);
      showKeyboardHelp(false, '📖 小说阅读已选中 · ' + keyboardLabel('novelPrev', '←') + ' / ' + keyboardLabel('novelNext', '→') + ' / 空格 翻页 · ' + keyboardLabel('novelTranslate', 'T') + ' 翻译 · ' + keyboardLabel('settings', 'K') + ' 改快捷键');
      wakeMainLoop();
      return;
    }
    if (st.quiz && !quizWin && typeof revealIdleQuiz === 'function') { revealIdleQuiz(now); wakeMainLoop(); return; }
    if (st.quiz && quizWin && cardKind === 'quiz' && lastQuizGeom) {
      if (now - lastClickAt < 240) return;
      lastClickAt = now;
      stopSpeakAudio();
      st.listenTap = now; st.frame = FR.happy0; st.animSeq = null;
      bubble = null; speakPendingUntil = now + 5000;
      requestGripDisplay(true);
      wakeMainLoop();
      wakeCmdPoll(0.15);
      postUrl(M.speakUrl, JSON.stringify({ quizId: lastQuizGeom.id }));
      return;
    }
    if (st.quiz) return;
    st.mode = 'idle'; st.target = null; st.animSeq = null; st.frame = FR.wave0;
    st.idleHoldUntil = now + 1200;
    showKeyboardHelp(false);
    requestGripDisplay(true);
    wakeMainLoop();
  }
  /* 组装某个词的语音气泡行(词 + 音标 / 释义 / 例句)。 */
  function wordBubbleLines(idx, withHint){
    var w = M.words && M.words[idx];
    if (!w) return [{ text: '这一页还没有词', size: 11 }];
    var lines = [];
    lines.push({ text: (w.pos ? w.pos + ' ' : '') + w.word + (w.phonetic ? '  ' + w.phonetic : ''), size: 12.5, bold: true });
    if (w.meaning) lines.push({ text: w.meaning, size: 11, color: 'sub' });
    var ex = w.example || (M.exampleLines && M.exampleLines[idx]) || '';
    if (ex) {
      var s = String(ex);
      lines.push({ text: s.length > 44 ? s.substring(0, 42) + '…' : s, size: 10, color: 'sub' });
    }
    if (withHint && M.words.length > 1) {
      lines.push({ text: '第 ' + (idx + 1) + '/' + M.words.length + ' 个 · ' + keyboardLabel('next') + ' 下一个', size: 9.5, color: 'sub' });
    }
    return lines;
  }
  // ---- 抽查卡子窗:quiz.png 存在时跟随派大星显示;选项 A-D 命中 → answer ----
  /* 通用浮动卡子窗(抽查卡 / 朗读卡共用):显示指定 PNG,随派大星移动。 */
  function makeCardWin(qx, qy, pngPath, cardW, cardH){
    var visible = $.NSScreen.mainScreen.visibleFrame;
    var viewportH = Math.min(cardH, visible.size.height - 16);
    // Cocoa y 自下而上:卡片要出现在派大星**下方**(屏幕视觉),底部 y 要减。
    var qRect = $.NSMakeRect(qx, qy - viewportH - 4, cardW, viewportH);
    qRect.origin.x = Math.max(visible.origin.x + 4, Math.min(qRect.origin.x, visible.origin.x + visible.size.width - cardW - 4));
    qRect.origin.y = Math.max(visible.origin.y + 4, Math.min(qRect.origin.y, visible.origin.y + visible.size.height - viewportH - 4));
    var qw = $.DWPatrickWindow.alloc.initWithContentRectStyleMaskBackingDefer(qRect, $.NSWindowStyleMaskNonactivatingPanel, $.NSBackingStoreBuffered, false);
    qw.hidesOnDeactivate = false;
    qw.opaque = false; qw.backgroundColor = $.NSColor.clearColor;
    qw.level = $.NSFloatingWindowLevel + 1;
    qw.hasShadow = true;
    qw.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorIgnoresCycle;
    var QuizName = 'DWQuizGrip' + Date.now();
    ObjC.registerSubclass({ name: QuizName, superclass: 'NSView', methods: {
      'acceptsFirstResponder': function(){ return true; },
      'keyDown:': function(e){ patrickKeyEvent(e, true); wakeMainLoop(); },
      'keyUp:': function(e){ patrickKeyEvent(e, false); wakeMainLoop(); },
      'flagsChanged:': function(e){ patrickFlagsChanged(e); wakeMainLoop(); },
      'mouseDownCanMoveWindow': function(){ return false; },
      'acceptsFirstMouse:': function(){ return true; },
      'drawRect:': function(rect){
        var qimg = $.NSImage.alloc.initWithContentsOfFile(pngPath);
        if (qimg && !qimg.isNil()) qimg.drawInRectFromRectOperationFraction(this.bounds, $.NSZeroRect, $.NSCompositeSourceOver, 1);
      },
      'mouseDown:': function(e){
        focusPatrickWindow(qw);
        var p = this.convertPointFromView(e.locationInWindow, $());
        var f = this.bounds;
        if (cardKind !== 'quiz') return;
        var topDown = f.size.height - p.y;          // 换算成「自上而下」的 y
        // 命中区间跟卡走(v2.5.22):每行选项有自己的顶/高(optTops/optHs),
        // 长释义折行后行高互不相同,写死行高会点错行。
        var g = lastQuizGeom || null;
        var btnTop = g ? g.btnTop : M.quizBtnTop;
        var btnBottom = g ? g.btnBottom : M.quizBtnBottom;
        if (!g || p.x < 14 || p.x > g.w - 14) return;
        // 底部两颗按钮(作答后才有意义;没作答时伴侣侧会拒绝)
        if (topDown >= btnTop && topDown <= btnBottom) {
          if (!g.done) return;
          if (p.x <= M.quizBtnSkipX1) skipPost(); else if(!g.manualMastered) sentencePost();
          return;
        }
        // 展开/收起条(仅超长释义折叠时存在)
        if (g.chipTop != null && topDown >= g.chipTop && topDown <= g.chipBottom) { expandPost(g.expanded ? 'collapse' : 'expand'); return; }
        // 选项行:逐行命中(每行顶/高来自 geom)
        var tops = (g && g.optTops) || null;
        var hts = (g && g.optHs) || null;
        var optCount = g ? (g.optCount || 4) : 4;
        for (var ri = optCount - 1; ri >= 0; ri--) {
          var rTop = tops ? tops[ri] : (72 + ri * 36);
          var rH = hts ? hts[ri] : 36;
          if (topDown >= rTop && topDown < rTop + rH) {
            if (g.collapsedOptions && g.collapsedOptions[ri]) expandPost('expand');
            else if (!g.done) answerPost(ri);
            return;
          }
        }
      },
    }});
    /* 点「释义太长,点击展开」条:请伴侣重渲全显卡片。 */
    function expandPost(action){
      var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString('http://127.0.0.1:' + M.port + '/pet-quiz.php'));
      req.setHTTPMethod('POST');
      req.setValueForHTTPHeaderField('1', 'X-WordPaper-Local');
      req.setHTTPBody($.NSString.stringWithString(JSON.stringify({ action: action, quizId: lastQuizGeom.id })).dataUsingEncoding($.NSUTF8StringEncoding));
      req.setValueForHTTPHeaderField('application/json', 'Content-Type');
      $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(req, $.NSOperationQueue.mainQueue, function(resp, data, err){});
    }
    function answerPost(idx){
      var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString('http://127.0.0.1:' + M.port + '/pet-quiz.php'));
      req.setHTTPMethod('POST');
      req.setValueForHTTPHeaderField('1', 'X-WordPaper-Local');
      req.setHTTPBody($.NSString.stringWithString(JSON.stringify({ action: 'answer', picked: idx, quizId: lastQuizGeom.id })).dataUsingEncoding($.NSUTF8StringEncoding));
      req.setValueForHTTPHeaderField('application/json', 'Content-Type');
      $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(req, $.NSOperationQueue.mainQueue, function(resp, data, err){});
    }
    /* 点「下一个」:不出造句窗,直接请伴侣结束这道题(它会按队列/间隔出下一题)。 */
    function skipPost(){
      var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString('http://127.0.0.1:' + M.port + '/pet-quiz.php'));
      req.setHTTPMethod('POST');
      req.setValueForHTTPHeaderField('1', 'X-WordPaper-Local');
      req.setHTTPBody($.NSString.stringWithString(JSON.stringify({ action: 'skip', quizId: lastQuizGeom.id })).dataUsingEncoding($.NSUTF8StringEncoding));
      req.setValueForHTTPHeaderField('application/json', 'Content-Type');
      $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(req, $.NSOperationQueue.mainQueue, function(resp, data, err){});
    }
    /* 点卡片底部「造个句子」:交给伴侣开造句小窗(没作答时那边会拒绝)。 */
    function sentencePost(){
      var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString('http://127.0.0.1:' + M.port + '/pet-sentence-window.php?action=open'));
      req.setHTTPMethod('POST');
      req.setValueForHTTPHeaderField('1', 'X-WordPaper-Local');
      $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(req, $.NSOperationQueue.mainQueue, function(resp, data, err){});
    }
    var qgrip = $[QuizName].alloc.initWithFrame($.NSMakeRect(0, 0, cardW, cardH));
    var scroll = $.NSScrollView.alloc.initWithFrame($.NSMakeRect(0, 0, cardW, viewportH));
    scroll.drawsBackground = false;
    scroll.hasVerticalScroller = true;
    scroll.autohidesScrollers = true;
    scroll.scrollerStyle = $.NSScrollerStyleOverlay;
    scroll.documentView = qgrip;
    qw.contentView.addSubview(scroll);
    qgrip.scrollPoint($.NSMakePoint(0, Math.max(0, cardH - viewportH)));
    quizGripView = qgrip;
    quizScrollView = scroll;
    qw.orderFrontRegardless;
    return qw;
  }
  /* 卡高是按内容算的(长释义折行会把卡撑高):geom 变化时把窗口尺寸跟上,
   * 位置重新钳回屏幕内。窗口必须先 orderOut 再改 frame(v2.5.17 纪律)。 */
  function syncQuizWinSize(){
    if (!quizWin || cardKind !== 'quiz' || !lastQuizGeom) return;
    var f0 = quizWin.frame;
    try {
      var ms0 = $.NSScreen.mainScreen;
      var scr0 = ms0.visibleFrame;
      var vh = Math.min(lastQuizGeom.h, scr0.size.height - 16);
      if (Math.round(f0.size.width) === lastQuizGeom.w && Math.round(f0.size.height) === vh && Math.round(quizGripView.frame.size.height) === lastQuizGeom.h) return;
      var oldTop = Math.max(0, quizGripView.frame.size.height - quizScrollView.contentView.bounds.origin.y - quizScrollView.contentView.bounds.size.height);
      var wasKey = quizWin.isKeyWindow;
      quizWin.orderOut($());
      quizWin.setContentSize($.NSMakeSize(lastQuizGeom.w, vh));
      quizScrollView.setFrameSize($.NSMakeSize(lastQuizGeom.w, vh));
      quizGripView.setFrameSize($.NSMakeSize(lastQuizGeom.w, lastQuizGeom.h));
      quizGripView.scrollPoint($.NSMakePoint(0, Math.max(0, lastQuizGeom.h - vh - oldTop)));
      var nx = Math.max(scr0.origin.x + 4, Math.min(f0.origin.x, scr0.origin.x + scr0.size.width - lastQuizGeom.w - 4));
      var ny = Math.max(scr0.origin.y + 4, Math.min(f0.origin.y + f0.size.height - vh, scr0.origin.y + scr0.size.height - vh - 4));
      quizWin.setFrameOrigin($.NSMakePoint(nx, ny));
      quizWin.orderFrontRegardless;
      if (wasKey) focusPatrickWindow(quizWin);
      quizGripView.setNeedsDisplay(true);
    } catch (e) {}
  }
  /* 抽查卡跟随派大星:窗口位置 = 派大星下方居中(带屏幕边界钳制)。
   * 拖动/走路时调用,卡片就不会掉在原地。 */
  /* 卡片位置:优先贴派大星**右侧**(不挡本体),右边放不下就放左边,
   * 都放不下才放到上方/下方。垂直方向与派大星顶部对齐。 */
  function syncQuizWinPosition(){
    if (!quizWin) return;
    var cw = quizWin.frame.size.width, ch = quizWin.frame.size.height;
    var ms = $.NSScreen.mainScreen;
    var f = ms.visibleFrame;
    var gap = 10;
    var qx, qy = Math.round(y + H - ch);      // 顶边与派大星顶边对齐
    if (x + W + gap + cw <= f.origin.x + f.size.width - 4) {
      qx = Math.round(x + W + gap);           // 右侧
    } else if (x - gap - cw >= f.origin.x + 4) {
      qx = Math.round(x - gap - cw);          // 左侧
    } else {
      qx = Math.round(x + (W - cw) / 2);      // 兜底:居中
      qy = Math.round(y - ch - gap);          // 放上方
    }
    qx = Math.max(f.origin.x + 4, Math.min(qx, f.origin.x + f.size.width - cw - 4));
    qy = Math.max(f.origin.y + 4, Math.min(qy, f.origin.y + f.size.height - ch - 4));
    quizWin.setFrameOrigin($.NSMakePoint(qx, qy));
    syncSpeakWinPosition();
  }
  /* 朗读卡:复用同一个子窗,换 PNG 与尺寸。 */
  /* 卡片出场动画:从派大星身侧滑出 + 淡入(180ms easeOut)。
   * JXA 没有 CoreAnimation 的简单入口,用 60fps 定时器手动插值窗口位置与 alpha。 */
  function animateCardIn(targetX, targetY){
    if (!quizWin) return;
    // 与浮窗入场同款:animator 在 ObjC 层插值,不走 16ms 定时器(JXA SIGSEGV 崩点)。
    var startX = targetX + (targetX > x ? 26 : -26);   // 从派大星方向滑出
    var startY = targetY;
    try {
      quizWin.alphaValue = 0.0;
      quizWin.setFrameOrigin($.NSMakePoint(startX, startY));
      quizWin.animator.alphaValue = 1.0;
      quizWin.animator.setFrameOrigin($.NSMakePoint(targetX, targetY));
    } catch (e) {
      quizWin.alphaValue = 1.0;
      quizWin.setFrameOrigin($.NSMakePoint(targetX, targetY));
    }
  }
  // 朗读气泡独立于 quizWin,不会替换题目、改变命中区或推进学习记录。
  var speakWin = null, speakView = null, speakImage = null, speakSession = null;
  var speakPhase = 'preparing', speakCloseAt = 0, speakExitAt = 0, speakAckAt = 0;
  var speakPendingUntil = 0;
  var speakPlayer = null, speakAudioPart = -1, speakCues = [], speakActiveCue = null, speakHighlight = null;
  var speakMotion = {active:false,amount:0,level:0,started:0,last:0};
  var speakMouth={open:0,round:0},speakSample={time:0,cue:null,db:-160,playing:false};
  ${mouthModule.mouthTarget.toString()}
  ${mouthModule.advanceMouth.toString()}
  ${speechModule.cueAtTime.toString()}
  ${speakCardPosition.toString()}
  function screenForPet(){
    try { var s = win.screen; if (s && !s.isNil()) return s.visibleFrame; } catch (e) {}
    return $.NSScreen.mainScreen.visibleFrame;
  }
  function syncSpeakWinPosition(){
    if (!speakWin) return;
    var f = screenForPet(), obstacle = null;
    if (quizWin) {
      var q = quizWin.frame;
      obstacle = { x:q.origin.x, y:q.origin.y, w:q.size.width, h:q.size.height };
    }
    var target = speakCardPosition({ x:x, y:y, w:W, h:H },
      { w:speakWin.frame.size.width, h:speakWin.frame.size.height },
      { x:f.origin.x, y:f.origin.y, w:f.size.width, h:f.size.height }, obstacle);
    speakWin.setFrameOrigin($.NSMakePoint(target.x, target.y));
  }
  ObjC.registerSubclass({ name:'DWPatrickSpeakView', superclass:'NSView', methods:{
    'acceptsFirstResponder': function(){ return true; },
    'keyDown:': function(e){ patrickKeyEvent(e, true); wakeMainLoop(); },
    'keyUp:': function(e){ patrickKeyEvent(e, false); wakeMainLoop(); },
    'flagsChanged:': function(e){ patrickFlagsChanged(e); wakeMainLoop(); },
    'acceptsFirstMouse:': function(){ return true; },
    'mouseDown:': function(e){
      focusPatrickWindow(speakWin); wakeMainLoop();
      if(!speakSession || !speakSession.generateButton)return;
      var p=this.convertPointFromView(e.locationInWindow,$()), top=this.bounds.size.height-p.y, b=speakSession.generateButton;
      if(p.x>=b.x && p.x<=b.x+b.w && top>=b.y && top<=b.y+b.h)sendPatrickKey('example-generate');
    },
    'drawRect:': function(rect){
      if (!speakImage || !speakSession) return;
      speakImage.drawInRectFromRectOperationFraction(this.bounds, $.NSZeroRect, $.NSCompositeSourceOver, 1);
      var h = this.bounds.size.height, playing = speakPhase === 'word' || speakPhase === 'example';
      drawSpeakLines(h);
      var mint = darkSkin ? rgba(0.73,0.85,0.64,1) : rgba(0.23,0.40,0.32,1);
      mint.setFill;
      for (var i=0; i<4; i++) {
        var bh = playing && !reduceMotion() ? 4 + (1 + Math.sin(Date.now()/130 + i*1.3))*4 : [5,10,13,7][i];
        $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(23+i*4.5,h-25-bh/2,2.5,bh),1.25,1.25).fill;
      }
      var labels = { preparing:'准备朗读', choice:'AI 例句', generating:'AI 正在补充例句', word:'正在读单词', example:'正在读例句', done:'读完啦', error:'暂时无法播放' };
      var attrs = $.NSMutableDictionary.alloc.init;
      attrs.setObjectForKey(fontAt(10,true), $.NSFontAttributeName);
      attrs.setObjectForKey(mint, $.NSForegroundColorAttributeName);
      $.NSString.stringWithString(labels[speakPhase] || '陪你读一遍').drawAtPointWithAttributes($.NSMakePoint(48,h-32),attrs);
    },
  }});
  function drawSpeakLines(h){
    var lines = speakSession.lines || [], attrs = $.NSMutableDictionary.alloc.init;
    var font = $.NSFont.fontWithNameSize('AvenirNext-Regular',15);
    if (!font || font.isNil()) font = fontAt(15,false);
    attrs.setObjectForKey(font,$.NSFontAttributeName);
    var ink = darkSkin ? rgba(1,0.94,0.96,1) : rgba(0.22,0.15,0.20,1);
    attrs.setObjectForKey(ink,$.NSForegroundColorAttributeName);
    var active = null;
    if (speakPhase === 'example' && speakActiveCue) {
      for (var i=0;i<lines.length;i++) {
        var line = lines[i], a = Math.max(line.from,speakActiveCue.from), b = Math.min(line.to,speakActiveCue.to);
        if (a>=b) continue;
        var prefix = line.text.substring(0,a-line.from), word = line.text.substring(a-line.from,b-line.from);
        var before = $.NSString.stringWithString(prefix).sizeWithAttributes(attrs).width;
        var width = $.NSString.stringWithString(prefix+word).sizeWithAttributes(attrs).width-before;
        active = {x:line.x+before,y:h-line.y-4,w:width,text:word,key:String(a)+':'+String(b)};
        break;
      }
    }
    if (active) {
      if (!speakHighlight || speakHighlight.key!==active.key) {
        var old = speakHighlight && speakHighlight.target;
        speakHighlight = {key:active.key,target:active,start:Date.now(),from:old && Math.abs(old.y-active.y)<2 ? old : active};
      }
      var p = reduceMotion() ? 1 : Math.min(1,(Date.now()-speakHighlight.start)/90);
      var ease = 1-Math.pow(1-p,3), from=speakHighlight.from;
      var rx = from.x+(active.x-from.x)*ease, rw=from.w+(active.w-from.w)*ease;
      var pill = $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(rx-3,active.y-1,rw+6,20),5,5);
      rgba(0.95,0.59,0.70,darkSkin?0.19:0.15).setFill; pill.fill;
      rgba(0.95,0.59,0.70,0.3).setStroke; pill.lineWidth=0.6; pill.stroke;
    }
    lines.forEach(function(line){
      $.NSString.stringWithString(line.text).drawAtPointWithAttributes($.NSMakePoint(line.x,h-line.y-4),attrs);
    });
    if (active) {
      attrs.setObjectForKey(darkSkin ? rgba(1,0.75,0.83,1) : rgba(0.61,0.25,0.36,1),$.NSForegroundColorAttributeName);
      $.NSString.stringWithString(active.text).drawAtPointWithAttributes($.NSMakePoint(active.x,active.y),attrs);
    }
  }
  function stopSpeakAudio(keepMotion){
    if (speakPlayer) { try { speakPlayer.stop; } catch(e) {} }
    speakPlayer=null; speakAudioPart=-1; speakCues=[]; speakActiveCue=null; speakHighlight=null;
    speakMouth={open:0,round:0};speakSample={time:0,cue:null,db:-160,playing:false};
    if (!keepMotion) speakMotion.active=false;
  }
  function tickSpeakMotion(now){
    var m=speakMotion;
    if (!m.active && m.amount === 0 && m.level < 0.001 && !speakSample.playing && speakMouth.open === 0 && speakMouth.round === 0) {
      m.last = now;
      return;
    }
    var dt=Math.min(100,Math.max(0,now-(m.last || now))); m.last=now;
    var target=m.active?1:0, speed=dt/(m.active?180:300);
    m.amount += (target-m.amount)*Math.min(1,speed);
    if (!m.active && m.amount<0.01) m.amount=0;
    var level=speakSample.playing ? Math.min(1,Math.pow(10,speakSample.db/30)) : 0;
    m.level+=(level-m.level)*0.35;
    if (!speakSample.playing && m.level < 0.001) m.level = 0;
    speakMouth=advanceMouth(speakMouth,mouthTarget(speakSample.db,speakSample.cue,speakCues.length>0,speakSample.playing,reduceMotion()),dt);
  }
  function speakingFrame(now){
    if (reduceMotion()) return FR.front0;
    var beat=(now-speakMotion.started)%3800;
    if (beat>2450 && beat<3150) return beat<2800?FR.wave0:FR.wave1;
    // 以笑脸和轻眨眼陪读,避免在不匹配的表情帧间快速闪跳。
    return beat>1600 && beat<1730 ? FR.blink : beat<1100 ? FR.front0 : FR.idle0;
  }
  function finishNativeAudio(error){
    if (!speakSession || speakAudioPart<0) return;
    var part=speakAudioPart,id=speakSession.id;
    stopSpeakAudio(!error && part===0 && (speakSession.lines || []).length>0); speakPhase='preparing';
    postUrl(M.speakFinishedUrl,JSON.stringify({id:id,part:part,error:!!error}));
  }
  function startNativeAudio(c){
    stopSpeakAudio(true);
    speakAudioPart=c.part; speakCues=c.cues || []; speakPhase=c.phase;
    try {
      speakPlayer=$.AVAudioPlayer.alloc.initWithContentsOfURLError($.NSURL.fileURLWithPath(c.file),$());
      if (speakPlayer && !speakPlayer.isNil()) speakPlayer.meteringEnabled=true;
      if (!speakPlayer || speakPlayer.isNil() || !speakPlayer.prepareToPlay || !speakPlayer.play) { finishNativeAudio(true); return; }
      if (!speakMotion.active) speakMotion.started=Date.now();
      speakMotion.active=true;
    } catch(e) { finishNativeAudio(true); }
  }
  function hideSpeakCard(){
    stopSpeakAudio();
    returnPatrickFocus(speakWin);
    if (speakWin) speakWin.orderOut($());
    speakWin = null; speakView = null; speakImage = null; speakSession = null;
    speakCloseAt = 0; speakExitAt = 0; speakAckAt = 0; speakPendingUntil = 0;
  }
  function showSpeakCard(c){
    // 轮询中的旧朗读命令可能晚于换题到达。
    if (c.quizId && (!st.quiz || !lastQuizGeom || lastQuizGeom.id !== c.quizId)) return;
    hideSpeakCard();
    var img = $.NSImage.alloc.initWithContentsOfFile(M.speakPng);
    if (!img || img.isNil()) return;
    var f = screenForPet(), vh = Math.min(c.h, 440, f.size.height - 16);
    var cw = Math.min(c.w, f.size.width - 16);
    speakSession = c; speakImage = img; speakPhase = 'preparing';
    if (c.holdResult) st.quizResultHideAt = 0;
    bubble = null;
    speakWin = $.DWPatrickWindow.alloc.initWithContentRectStyleMaskBackingDefer(
      $.NSMakeRect(x,y,cw,vh), $.NSWindowStyleMaskNonactivatingPanel,$.NSBackingStoreBuffered,false);
    speakWin.hidesOnDeactivate = false;
    speakWin.opaque = false; speakWin.backgroundColor = $.NSColor.clearColor;
    speakWin.level = $.NSFloatingWindowLevel + 2; speakWin.hasShadow = true;
    speakWin.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorIgnoresCycle;
    speakView = $.DWPatrickSpeakView.alloc.initWithFrame($.NSMakeRect(0,0,c.w,c.h));
    var scroll = $.NSScrollView.alloc.initWithFrame($.NSMakeRect(0,0,cw,vh));
    scroll.drawsBackground = false; scroll.hasVerticalScroller = true; scroll.autohidesScrollers = true;
    scroll.hasHorizontalScroller = cw < c.w; scroll.scrollerStyle = $.NSScrollerStyleOverlay;
    scroll.documentView = speakView; speakWin.contentView.addSubview(scroll);
    speakView.scrollPoint($.NSMakePoint(0,Math.max(0,c.h-vh)));
    syncSpeakWinPosition();
    var target = speakWin.frame.origin, motion = !reduceMotion();
    speakWin.alphaValue = 0;
    if (motion) speakWin.setFrameOrigin($.NSMakePoint(target.x,target.y-10));
    speakWin.orderFrontRegardless;
    $.NSAnimationContext.beginGrouping;
    $.NSAnimationContext.currentContext.duration = motion ? 0.24 : 0.1;
    speakWin.animator.alphaValue = 1;
    if (motion) speakWin.animator.setFrameOrigin(target);
    $.NSAnimationContext.endGrouping;
    speakAckAt = Date.now() + 250;
    speakSession.openedAt = Date.now();
  }
  function tickSpeakCard(now){
    if (!speakWin || !speakSession) return;
    if (speakAckAt && now >= speakAckAt) {
      speakAckAt = 0;
      postUrl(M.speakShownUrl,JSON.stringify({ id:speakSession.id, version:speakSession.version }));
    }
    if (speakPlayer) {
      // One playback sample drives lips, body and highlighting in this frame.
      // No independent elapsed-time clock: pauses, replays and seeks stay aligned.
      var time=speakPlayer.currentTime,db=-160,playing=!!speakPlayer.isPlaying;
      try{speakPlayer.updateMeters;db=speakPlayer.averagePowerForChannel(0);}catch(e){}
      speakSample={time:time,cue:cueAtTime(speakCues,time),db:db,playing:playing};
      var cue=speakPhase==='example' ? speakSample.cue : null;
      if (cue && (!speakActiveCue || cue.from!==speakActiveCue.from)) {
        var lines=speakSession.lines || [];
        for(var i=0;i<lines.length;i++) if(cue.from>=lines[i].from && cue.from<lines[i].to) {
          speakView.scrollRectToVisible($.NSMakeRect(20,speakSession.h-lines[i].y-10,speakSession.w-40,40)); break;
        }
      }
      speakActiveCue=cue;
      if (!playing) finishNativeAudio(false);
    }
    if (speakExitAt && now >= speakExitAt) { hideSpeakCard(); return; }
    if (!speakExitAt && ((speakCloseAt && now >= speakCloseAt) || now-speakSession.openedAt > 125000)) {
      speakExitAt = now + 220;
      $.NSAnimationContext.beginGrouping;
      $.NSAnimationContext.currentContext.duration = 0.2;
      speakWin.animator.alphaValue = 0;
      $.NSAnimationContext.endGrouping;
    }
    if (speakView && (speakPhase === 'word' || speakPhase === 'example' || speakPhase !== lastSpeakDrawPhase)) {
      lastSpeakDrawPhase = speakPhase;
      speakView.setNeedsDisplay(true);
    }
  }
  var lastSpeakDrawPhase = '';
  function handleSpeakCommand(c){
    wakeMainLoop();
    if (c.cmd === 'speak-card') { lastSpeakDrawPhase = ''; showSpeakCard(c); wakeCmdPoll(0.15); return; }
    if (!speakSession || speakSession.id !== c.id) return;
    if (c.cmd === 'speak-update') {
      var updatedImage = $.NSImage.alloc.initWithContentsOfFile(M.speakPng);
      if (updatedImage && !updatedImage.isNil()) {
        speakImage = updatedImage; speakSession.lines = c.lines; speakSession.h = c.h;
        speakSession.version = c.version; speakSession.exampleCount = c.exampleCount; speakSession.exampleIndex = c.exampleIndex;
        speakSession.generateButton = c.generateButton;
        var screen = screenForPet(), vh = Math.min(c.h,440,screen.size.height-16), cw = Math.min(c.w,screen.size.width-16);
        speakWin.setContentSize($.NSMakeSize(cw,vh));
        var scroll = speakView.enclosingScrollView;
        scroll.setFrame($.NSMakeRect(0,0,cw,vh));
        speakView.setFrameSize($.NSMakeSize(c.w,c.h)); speakView.setNeedsDisplay(true);
        speakView.scrollPoint($.NSMakePoint(0,Math.max(0,c.h-vh)));
        syncSpeakWinPosition(); speakAckAt = Date.now()+80;
      }
      return;
    }
    if (c.cmd === 'speak-audio') { startNativeAudio(c); return; }
    if (c.cmd === 'speak-phase') speakPhase = c.phase;
    if (c.cmd === 'speak-end') {
      stopSpeakAudio();
      speakPhase = c.reason === 'error' ? 'error' : 'done';
      speakCloseAt = Date.now() + (c.reason === 'done' ? 650 : c.reason === 'error' ? 1800 : 0);
      if (c.resumeQuizMs && st.quiz) st.quizResultHideAt = Date.now() + c.resumeQuizMs;
    }
  }
  var answerHideAt = 0;
  function showAnswerCard(){
    hideQuizCard();
    quizWin = makeCardWin(x, y, M.answerPng, M.answerW, M.answerH);
    cardKind = 'answer';
    var af = quizWin.frame;
    animateCardIn(Math.round(af.origin.x), Math.round(af.origin.y));
    quizMtime = 0;
    answerHideAt = Date.now() + 15000;
    wakeQuizPoll();
    wakeMainLoop();
  }
  function showQuizCard(){
    if (quizWin) { returnPatrickFocus(quizWin); quizWin.orderOut($()); quizWin = null; }
    var qw = lastQuizGeom ? lastQuizGeom.w : M.quizW;
    var qh = lastQuizGeom ? lastQuizGeom.h : M.quizH;
    quizWin = makeCardWin(x, y, M.quizPng, qw, qh);
    cardKind = 'quiz';
    syncQuizWinPosition();
    if (novelDockWin) syncNovelDockPosition();
    var qf = quizWin.frame;
    animateCardIn(Math.round(qf.origin.x), Math.round(qf.origin.y));
    quizMtime = 0;   // 子窗重建后重置 mtime 基线,保证新 PNG 一定会触发一次重绘
    wakeQuizPoll();
    wakeMainLoop();
  }
  function hideQuizCard(){
    returnPatrickFocus(quizWin);
    if (quizWin) { quizWin.orderOut($()); quizWin = null; }
    quizGripView = null;
    quizScrollView = null;
    quizMtime = 0;
    pauseQuizPoll();
    if (novelDockWin) syncNovelDockPosition();
  }
  // quiz.png mtime 轮询:仅在抽查/答案子窗可见时按 0.35s 轮询;子窗隐藏或播客模式时自动休眠(零磁盘 stat / 零唤醒)。
  var quizMtime = 0;
  var quizPollTimer = null;
  function pauseQuizPoll(){
    if (!quizPollTimer) return;
    try { quizPollTimer.fireDate = $.NSDate.distantFuture; } catch (e) {}
  }
  function wakeQuizPoll(){
    if (!quizPollTimer || podMode.active || !quizWin) return;
    try {
      quizPollTimer.tolerance = 0.05;
      quizPollTimer.fireDate = $.NSDate.dateWithTimeIntervalSinceNow(0.35);
    } catch (e) {}
  }
  quizPollTimer = $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(0.35, true, function(){
    if (!quizWin || podMode.active || !quizWin.isVisible) {
      pauseQuizPoll();
      return;
    }
    try {
      var watchPng = cardKind === 'answer' ? M.answerPng : M.quizPng;
      var at = $.NSFileManager.defaultManager.attributesOfItemAtPathError(watchPng, $());
      if (!at) { hideQuizCard(); st.quiz = false; if (st.mode === 'quiz') { st.mode = 'idle'; st.idleHoldUntil = Date.now() + 1500; } requestGripDisplay(true); wakeMainLoop(); return; }
      var d = at.objectForKey($.NSFileModificationDate);
      if (!d) return;
      var mt = d.timeIntervalSince1970 || 0;
      if (mt > quizMtime + 0.05) {
        quizMtime = mt;
        if (quizGripView) quizGripView.setNeedsDisplay(true);   // 重绘的是 qgrip 自己,不是 contentView
      }
    } catch (e) {}
  });
  pauseQuizPoll();

  var shortcutApi = (${patrickShortcuts.createShortcuts.toString()})();
  ${fs.readFileSync(path.join(ROOT, 'lib', 'patrick-keyboard-native.js'), 'utf8').replace("req.setHTTPMethod('POST');", "req.setHTTPMethod('POST'); req.setValueForHTTPHeaderField('1', 'X-WordPaper-Local');")}

  // ---- 自适应主循环（动画/交互 50ms，抽查/情绪 150ms，静止空闲/播客静态 500ms，稳态空闲 1000ms，锁屏 750ms）----
  var MAIN_BASE_SEC = 0.50;
  var mainTimer = null;
  var mainLoopInterval = MAIN_BASE_SEC;
  var lastMainTol = -1;
  var inMainTick = false;
  var lastDrawnSig = '';
  var lastHadDynamicFx = false;
  var lastIdleAnimDrawAt = 0;
  var lastActivityAt = Date.now();
  var lastOwnerHeartbeatAt = Date.now();

  function requestGripDisplay(force){
    if (force) lastDrawnSig = '';
    if (grip) grip.setNeedsDisplay(true);
  }

  function hasContinuousVisualFx(now){
    var rm = reduceMotion();
    if (st.fx || st.clickFx) return true;
    if (st.shakeUntil && now < st.shakeUntil) return true;
    if (!rm && st.listenTap && (now - st.listenTap) < 600) return true;
    if (!rm && typeof idleRevealFxAt !== 'undefined' && idleRevealFxAt && (now - idleRevealFxAt) < 700) return true;
    if (!rm && speakMotion && speakMotion.amount > 0.01) return true;
    if (!rm && speakMouth && speakMouth.open >= 0.025) return true;
    return false;
  }

  function hasIdleMoodAnimation(){
    if (reduceMotion() || idleLocked || idleSleeping) return false;
    if (typeof idleState === 'undefined' || !idleState.eligible) return false;
    return idleState.phase === 1 || idleState.phase === 2;
  }

  function syncGripDisplay(now, force){
    var hasFx = hasContinuousVisualFx(now);
    var idlePhase = (typeof idleState !== 'undefined' && idleState.eligible) ? idleState.phase : 0;
    var sig = st.frame + '|' + st.mode + '|' + idlePhase + '|' + (bubble ? 1 : 0) + '|' + (darkSkin ? 1 : 0);
    var needsDraw = Boolean(force) || hasFx || lastHadDynamicFx || sig !== lastDrawnSig;
    if (!needsDraw && hasIdleMoodAnimation()) {
      var steadyIdle = (now - lastActivityAt) > 20000 && !st.hover && !quizWin && !speakWin && st.mode === 'idle';
      var stompActive = idlePhase === 2 && st.mode === 'idle' && (now % 9000) < 650;
      var idleStepMs = steadyIdle ? 1000 : (stompActive ? 50 : 150);
      if (now - lastIdleAnimDrawAt >= idleStepMs) {
        needsDraw = true;
        lastIdleAnimDrawAt = now;
      }
    }
    lastHadDynamicFx = hasFx;
    if (needsDraw) {
      lastDrawnSig = sig;
      grip.setNeedsDisplay(true);
    }
  }

  function computeMainLoopInterval(now){
    if (podMode.active) return MAIN_BASE_SEC;
    if (novelMode.active) {
      if (speakWin || speakPlayer || now < speakPendingUntil || hasContinuousVisualFx(now)) return 0.05;
      var novNextMs = MAIN_BASE_SEC * 1000;
      if (typeof keyboardHelpUntil !== 'undefined' && keyboardHelpUntil && keyboardHelpUntil > now) {
        novNextMs = Math.min(novNextMs, keyboardHelpUntil - now);
      }
      return Math.max(0.05, Math.min(MAIN_BASE_SEC, novNextMs / 1000));
    }
    if (idleLocked || idleSleeping) return 0.75;
    if (st.mode === 'walk' || st.mode === 'jump' || st.mode === 'keyboard' || st.mode === 'hover'
      || st.hover || walkKeysActive()
      || speakWin || speakPlayer || now < speakPendingUntil
      || hasContinuousVisualFx(now)) {
      return 0.05;
    }
    if (st.animSeq) {
      var animRem = Math.max(50, (st.animTickMs || 140) - Math.max(0, now - (st.animLast || now)));
      return Math.min(MAIN_BASE_SEC, animRem / 1000);
    }
    if (st.mode === 'drag') return 0.15;
    if (hasIdleMoodAnimation()) {
      var steadyMoodIdle = (now - lastActivityAt) > 20000 && !st.hover && !quizWin && !speakWin && st.mode === 'idle';
      if (steadyMoodIdle) return 1.0;
      var stompSoon = idleState.phase === 2 && st.mode === 'idle' && ((now % 9000) < 700 || (now % 9000) > 8850);
      return stompSoon ? 0.05 : 0.15;
    }
    if (quizWin) return 0.15;
    var steadyIdle = (now - lastActivityAt) > 20000 && !st.hover && !quizWin && !speakWin && st.mode === 'idle' && !bubble && !answerHideAt && !st.quizResultHideAt;
    var baseSec = steadyIdle ? 1.0 : MAIN_BASE_SEC;
    var nextMs = baseSec * 1000;
    if (st.blinkAt && st.blinkAt > now) nextMs = Math.min(nextMs, st.blinkAt - now);
    if (st.idleHoldUntil && st.idleHoldUntil > now) nextMs = Math.min(nextMs, st.idleHoldUntil - now);
    if (st.lookAt && st.lookAt > now) nextMs = Math.min(nextMs, st.lookAt - now);
    if (bubble && bubble.until > now) nextMs = Math.min(nextMs, bubble.until - now);
    if (answerHideAt && answerHideAt > now) nextMs = Math.min(nextMs, answerHideAt - now);
    if (st.quizResultHideAt && st.quizResultHideAt > now) nextMs = Math.min(nextMs, st.quizResultHideAt - now);
    if (typeof keyboardHelpUntil !== 'undefined' && keyboardHelpUntil && keyboardHelpUntil > now) {
      nextMs = Math.min(nextMs, keyboardHelpUntil - now);
    }
    return Math.max(0.05, Math.min(baseSec, nextMs / 1000));
  }

  function scheduleNextMainTick(now){
    if (!mainTimer) return;
    var nextSec = computeMainLoopInterval(now);
    var nextTol = nextSec <= 0.06 ? 0.005 : nextSec <= 0.20 ? 0.02 : Math.min(0.10, nextSec * 0.2);
    if (nextTol !== lastMainTol) {
      lastMainTol = nextTol;
      try { mainTimer.tolerance = nextTol; } catch (e) {}
    }
    mainLoopInterval = nextSec;
    if (Math.abs(nextSec - MAIN_BASE_SEC) < 0.005) return; // 复用 0.50s 基准节拍，零 ObjC 桥开销
    try { mainTimer.fireDate = $.NSDate.dateWithTimeIntervalSinceNow(nextSec); } catch (e) {}
  }

  function wakeMainLoop(){
    lastActivityAt = Date.now();
    if (inMainTick || !mainTimer) return;
    if (mainLoopInterval > 0.06) {
      mainLoopInterval = 0.05;
      if (lastMainTol !== 0.005) {
        lastMainTol = 0.005;
        try { mainTimer.tolerance = 0.005; } catch (e) {}
      }
      try { mainTimer.fireDate = $.NSDate.dateWithTimeIntervalSinceNow(0.01); } catch (e) {}
    }
  }

  function runMainTick(now){
    if (podMode.active) {
      // 播客专属静态模式：完全保持静态、禁止散步/跳动/抽查/委屈气泡，但保留拖动与字幕跟随
      if (st.mode !== 'drag' && st.mode !== 'podcast') {
        st.mode = 'podcast'; st.target = null; st.animSeq = null; st.frame = FR.idle0; bubble = null;
        if (typeof idleTimerWin !== 'undefined' && idleTimerWin && idleTimerWin.isVisible) idleTimerWin.orderOut($());
        if (typeof idleNudgeWin !== 'undefined' && idleNudgeWin && idleNudgeWin.isVisible) idleNudgeWin.orderOut($());
      }
      return;
    }
    if (novelMode.active) {
      // 小说专属捧书阅读模式：安静坐姿不散步/不抽查/不委屈气泡，保留拖动跟随与朗读卡
      if (st.mode !== 'drag' && st.mode !== 'novel') {
        st.mode = 'novel'; st.target = null; st.animSeq = null; st.frame = FR.idle0; bubble = null;
        hideBubbleWin();
        if (typeof idleTimerWin !== 'undefined' && idleTimerWin && idleTimerWin.isVisible) idleTimerWin.orderOut($());
        if (typeof idleNudgeWin !== 'undefined' && idleNudgeWin && idleNudgeWin.isVisible) idleNudgeWin.orderOut($());
      }
      if (!patrickKeyboardFocused() || idleLocked || idleSleeping) {
        shortcutKeys = {}; hideKeyboardHelp();
      } else if (keyboardHelpUntil && now > keyboardHelpUntil) {
        hideKeyboardHelp();
      }
      tickSpeakCard(now);
      tickSpeakMotion(now);
      return;
    }
    var walkingByKey = tickPatrickKeyboard(now);
    tickPatrickIdle(now);
    tickSpeakCard(now);
    tickSpeakMotion(now);
    if (bubble && now > bubble.until) { bubble = null; hideBubbleWin(); syncGripDisplay(now, true); }
    if (walkingByKey) { syncGripDisplay(now); return; }
    // 动画序列推进
    if (st.animSeq) {
      if (now - st.animLast >= st.animTickMs) {
        st.animLast = now;
        st.animSeqIdx++;
        if (st.animSeqIdx >= st.animSeq.length) {
          if (st.animSeqOnce) { var then = st.animThen; st.animSeq = null; st.animThen = null; if (then) then(); }
          else st.animSeqIdx = 0;
        }
        if (st.animSeq) st.animSeqFrame = st.animSeq[st.animSeqIdx];
      }
    }
    if (st.mode === 'drag') {
      if (speakPlayer || speakMouth.open > 0 || hasContinuousVisualFx(now)) syncGripDisplay(now);
      return;
    }
    if (st.quiz && !quizWin && st.hover) {
      st.target = null; st.mode = 'hover'; st.frame = FR.wave0;
      syncGripDisplay(now); return;
    }
    // 悬停 → 挥手 + 气泡
    if (st.hover && !st.quiz && !speakWin && now > speakPendingUntil && st.mode !== 'drag' && st.mode !== 'jump') {
      if (st.mode !== 'hover') {
        st.mode = 'hover'; st.target = null; bubble = null; hideBubbleWin();
        playSeq([FR.wave0, FR.wave1, FR.wave0, FR.wave1, FR.wave0], 300, false, null);
        st.hoverBubbleAt = now + 400;
      }
      if (st.hoverBubbleAt && now >= st.hoverBubbleAt) { st.hoverBubbleAt = 0; showHoverBubble(); }
      st.frame = st.animSeq ? st.animSeqFrame : FR.wave0;
      syncGripDisplay(now);
      return;
    }
    if (st.mode === 'hover' && !st.hover) { st.mode = 'idle'; st.idleHoldUntil = now + 800; st.animSeq = null; st.frame = FR.idle0; bubble = null; hideBubbleWin(); }
    if (answerHideAt && now >= answerHideAt) { answerHideAt = 0; if (cardKind === 'answer') hideQuizCard(); }
    if (st.quizResultHideAt && now >= st.quizResultHideAt) {   // 结果展示完毕,撤卡恢复散步
      st.quizResultHideAt = 0;
      st.quiz = false; if (st.mode === 'quiz') { st.mode = 'idle'; st.idleHoldUntil = now + 1500; }
      hideQuizCard();
    }
    if (st.quiz && quizWin) {
      // 有特效时不要覆盖帧(答对=开心脸 / 答错=难过脸);特效结束后才回到思考脸。
      if (!st.fx) st.frame = speakMotion.amount>0.05 ? speakingFrame(now) : now - (st.listenTap || 0) < 650 ? FR.happy0 : FR.think0;
      syncGripDisplay(now);
      return;
    }
    if (speakWin || speakMotion.amount>0.01) { st.frame = speakMotion.amount>0.05 ? speakingFrame(now) : FR.idle0; syncGripDisplay(now); return; }
    if (st.mode === 'jump') {
      var jt = (now - st.jumpStart) / 420;
      if (jt >= 1) { st.mode = 'idle'; st.idleHoldUntil = now + 1200; y = st.jumpY0; win.setFrameOrigin($.NSMakePoint(x, y)); st.frame = FR.idle0; }
      else {
        var arc = Math.sin(Math.PI * jt) * 26;
        y = st.jumpY0 + arc; win.setFrameOrigin($.NSMakePoint(x, y));
        st.frame = jt < 0.5 ? FR.happy0 : FR.idle0;
      }
      syncGripDisplay(now);
      return;
    }
    if (st.mode === 'walk') {
      if (st.target == null) { st.mode = 'idle'; return; }
      var wt = Math.min(1, (now - st.walkStart) / st.walkDur);
      // easeInOutQuad:起步加速、到点减速,运动连续不再一顿一顿
      var we = wt < 0.5 ? 2 * wt * wt : 1 - Math.pow(-2 * wt + 2, 2) / 2;
      var dxT = st.target - st.walkFromX, dyT = st.targetY - st.walkFromY;
      x = st.walkFromX + dxT * we;
      y = st.walkFromY + dyT * we;
      if (Math.abs(dxT) > 2) st.facing = dxT > 0 ? 1 : -1;
      win.setFrameOrigin($.NSMakePoint(x, y));
      if (quizWin) syncQuizWinPosition();   // 出题时走路,卡片跟随
      if (bubbleWin && bubbleShown) layoutBubbleWin(false);     // 气泡跟随
      if (novelDockWin && novelMode.active) syncNovelDockPosition();
      // 行走帧跟着"实际走过的距离"推进(每 22pt 一帧),并按朝向选右/左组
      var travelled = st.walkDist * we;
      var walkBase = st.facing === 1 ? FR.walkR0 : FR.walkL0;
      st.frame = walkBase + (Math.floor(travelled / 22) % 4);
      if (wt >= 1) {
        st.mode = 'idle'; st.idleHoldUntil = now + 2500 + Math.random() * 6000;
        st.blinkAt = now + 700 + Math.random() * 2500;
        st.lookAt = now + 2500 + Math.random() * 5500;
        st.animSeq = null; st.frame = FR.idle0; st.target = null;
      }
      syncGripDisplay(now);
      return;
    }
    // idle
    if (!idleLocked && !idleSleeping) {
      if (now >= st.idleHoldUntil) {
        if (M.roam && !keyboardPaused && !reduceMotion() && Math.random() < 0.5) {
          var margin = 24;
          // screen 可能是兜底矩形,无碍;但唤醒后宽高会变,每圈现取
          var ms2 = $.NSScreen.mainScreen;
          if (ms2 && ms2.frame) screen = ms2.frame;
          var nx = screen.origin.x + margin + Math.random() * Math.max(1, screen.size.width - W - margin * 2);
          var ny = screen.origin.y + margin + Math.random() * Math.max(1, screen.size.height * 0.55 - H);
          var wdist = Math.sqrt((nx - x) * (nx - x) + (ny - y) * (ny - y));
          if (wdist < 12) { st.idleHoldUntil = now + 1800; }
          else {
            st.target = nx; st.targetY = ny;
            st.mode = 'walk';
            st.walkFromX = x; st.walkFromY = y;
            st.walkStart = now;
            // 90–140 pt/s:走路自然,不再是每 tick 跳几十点的瞬移
            var speed = idleState.phase === 2 ? 100 : idleState.phase === 1 ? 45 : 65;
            st.walkDur = Math.max(320, (wdist / speed) * 1000);
            st.walkDist = wdist;
          }
        } else {
          st.idleHoldUntil = now + 2500 + Math.random() * 5000;
        }
      }
      if (now >= st.blinkAt && st.mode === 'idle') {
        if (idleState.phase === 1) {
          playSeq([FR.sad0, FR.sad1, FR.sad1, FR.sad0], 320, true, null);
          st.blinkAt = now + 2000 + Math.random() * 1800;
        } else {
          var resting = idleState.phase === 2 ? FR.angry0 : FR.idle0;
          playSeq([resting, idleState.phase ? resting : FR.blink, resting], 90, true, null);
          st.blinkAt = now + 1800 + Math.random() * 4200;
        }
      }
      if (!st.animSeq && idleState.phase === 0 && st.mode === 'idle') {
        if (!st.lookAt) st.lookAt = now + 2500 + Math.random() * 5500;
        else if (now >= st.lookAt) {
          playSeq([FR.idle0, Math.random() < 0.5 ? FR.lookL : FR.lookR, FR.idle0], 280, true, null);
          st.lookAt = now + 3000 + Math.random() * 6000;
        }
      }
    }
    var sadIdleFrame = (!reduceMotion() && Math.floor(now / 1100) % 2 === 1) ? FR.sad1 : FR.sad0;
    st.frame = st.animSeq ? st.animSeqFrame : idleState.phase === 2 ? FR.angry0 : idleState.phase === 1 ? sadIdleFrame : st.frame;
    syncGripDisplay(now);
  }

  mainTimer = $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(MAIN_BASE_SEC, true, function(){
    var now = Date.now();
    inMainTick = true;
    try {
      runMainTick(now);
    } finally {
      inMainTick = false;
      scheduleNextMainTick(Date.now());
    }
  });
  try { mainTimer.fireDate = $.NSDate.dateWithTimeIntervalSinceNow(0.05); } catch (e) {}

  // 自适应命令轮询:空闲 0.85s、播客暂停 0.75s、播客播放 0.30s、朗读 0.25s、锁屏 2.0s;请求串行防乱序。
  var CMD_BASE_SEC = 0.85;
  var lastCmdSeq = 0, cmdPolling = false, cmdPollAt = 0, lastQuizGeomSig = '';
  var cmdPollTimer = null, lastCmdTol = -1;
  function computeCmdPollInterval(now){
    if (idleLocked || idleSleeping) return 3.0;
    if (speakWin || now <= speakPendingUntil) return 0.25;
    if (podMode.active) return podMode.playing ? 0.30 : 0.75;
    if (novelMode.active && novelMode.translating) return 0.35;
    if (!st.hover && !quizWin && !podMode.active && !novelMode.active && (now - lastActivityAt) > 30000) return 2.5;
    return CMD_BASE_SEC;
  }
  function scheduleNextCmdPoll(now){
    if (!cmdPollTimer) return;
    var nextSec = computeCmdPollInterval(now);
    var nextTol = nextSec <= 0.35 ? 0.04 : Math.min(0.4, nextSec * 0.2);
    if (nextTol !== lastCmdTol) {
      lastCmdTol = nextTol;
      try { cmdPollTimer.tolerance = nextTol; } catch (e) {}
    }
    if (Math.abs(nextSec - CMD_BASE_SEC) < 0.005) return;
    try { cmdPollTimer.fireDate = $.NSDate.dateWithTimeIntervalSinceNow(nextSec); } catch (e) {}
  }
  function wakeCmdPoll(delaySec){
    if (!cmdPollTimer) return;
    try {
      var d = typeof delaySec === 'number' ? delaySec : 0.1;
      if (lastCmdTol !== 0.02) { lastCmdTol = 0.02; cmdPollTimer.tolerance = 0.02; }
      cmdPollTimer.fireDate = $.NSDate.dateWithTimeIntervalSinceNow(d);
    } catch (e) {}
  }
  cmdPollTimer = $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(CMD_BASE_SEC, true, function(){
    var pollNow = Date.now();
    scheduleNextCmdPoll(pollNow);
    if (cmdPolling) return;
    cmdPolling = true; cmdPollAt = pollNow;
    var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString('http://127.0.0.1:' + M.port + '/pet-patrick.json?after=' + lastCmdSeq));
    req.setTimeoutInterval(3);
    $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(req, $.NSOperationQueue.mainQueue, function(resp, data, err){
      cmdPolling = false;
      if (!data) return;
      try {
        var d = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
        if (!d || !d.ok) return;
        if (d.ownerPid) {
          if (String(d.ownerPid) !== String(M.ownerPid) || d.petMode === 'card' || d.closed) { petSelfDestruct(); return; }
          missTicks = 0;
          lastOwnerHeartbeatAt = Date.now();
        }
        if (typeof applyPodcastLiveState === 'function') applyPodcastLiveState(d.podcastLive || null);
        if (typeof applyNovelLiveState === 'function') applyNovelLiveState(d.novelLive || null);
        if (d.idle) updateIdleContext(d.idle, Date.now());
        if (d.shortcuts) keyboardBindings = d.shortcuts;
        lastCmdSeq = Math.max(Number(d.seq) || 0, lastCmdSeq);
        if (d.quizGeom) {
          var qgSig = JSON.stringify(d.quizGeom);
          lastQuizGeom = d.quizGeom;
          if (qgSig !== lastQuizGeomSig) {
            lastQuizGeomSig = qgSig;
            syncQuizWinSize();
            if (d.quizGeom.hold) st.quizResultHideAt = 0;
            if (quizGripView) quizGripView.setNeedsDisplay(true);
            wakeMainLoop();
          }
        } else {
          lastQuizGeomSig = '';
        }
        var cmds = d.commands || [];
        if (cmds.length) wakeMainLoop();
        cmds.forEach(function(c){
          if (c.cmd === 'skin') {
            applyDarkSkin(c.dark);
            bubbleMtime = 0;
            reloadBubblePng();
            return;
          }
          if (podMode.active && c.cmd !== 'words' && c.cmd !== 'quiz-end') return;
          if (novelMode.active && !podMode.active && c.cmd !== 'words' && c.cmd !== 'quiz-end' && String(c.cmd || '').indexOf('speak-') !== 0) return;
          if (c.cmd === 'bubble') {
            reloadBubblePng();
            bubble = { lines: c.lines, until: Date.now() + (c.ms || 6500) };
            wakeBubblePoll();
            requestGripDisplay(true);
          } else if (c.cmd === 'quiz') {
            hideSpeakCard();
            hideQuizCard();
            st.quizResultHideAt = 0;
            st.quiz = true; st.mode = 'idle'; st.animSeq = null; bubble = null; hideBubbleWin();
            // A pending question never pins the pet. Hover reveals the existing
            // question, and the shown acknowledgement is sent once per quiz.
            if ((st.hover && !walkKeysActive()) || (c.keyboard && patrickKeyboardFocused())) revealIdleQuiz(Date.now());
            requestGripDisplay(true);
          } else if (c.cmd === 'quiz-end') {
            hideSpeakCard();
            st.quiz = false; if (st.mode === 'quiz') { st.mode = 'idle'; st.idleHoldUntil = Date.now() + 1500; }
            hideQuizCard();
            if (st.hover && c.lines) setBubbleState(c.lines, c.ms || 6000);
            else { bubble = null; hideBubbleWin(); }
            requestGripDisplay(true);
          } else if (c.cmd === 'answer-card') {
            // 派大星先转头+开心,再滑出卡片(有"它给你看"的感觉)
            st.facing = 1; st.frame = FR.happy0; st.animSeq = null;
            requestGripDisplay(true);
            var _ac = Date.now();
            $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(0.14, true, function(tm){
              tm.invalidate;
              showAnswerCard();
              st.frame = FR.think0;
              requestGripDisplay(true);
            });
          } else if (c.cmd === 'speak-card' || c.cmd === 'speak-update' || c.cmd === 'speak-phase' || c.cmd === 'speak-audio' || c.cmd === 'speak-end') {
            handleSpeakCommand(c);
          } else if (c.cmd === 'quiz-result') {
            // 答题特效:答对撒星星+光环,答错抖动+红环
            var kind = c.effect === 'correct' ? 'correct' : 'wrong';
            st.fx = { kind: kind, start: Date.now(), dur: kind === 'correct' ? 950 : 620 };
            if (kind === 'correct') {
              st.fxParticles = [];
              for (var pi = 0; pi < 9; pi++) {
                var ang = -Math.PI / 2 + (pi - 4) * 0.42 + (Math.random() - 0.5) * 0.3;
                st.fxParticles.push({
                  dx: Math.cos(ang) * (34 + Math.random() * 26),
                  dy: Math.sin(ang) * (34 + Math.random() * 22),
                  size: 4 + Math.random() * 3.5,
                  alpha: 0.75 + Math.random() * 0.25,
                  r: 1.0, g: 0.82 + Math.random() * 0.15, b: 0.35 + Math.random() * 0.3,
                });
              }
              st.frame = FR.happy0;      // 开心脸
            } else {
              st.shakeUntil = Date.now() + 420;
              st.frame = FR.sad0;        // 委屈抽泣
              playSeq([FR.sad0, FR.sad1, FR.sad0, FR.sad1, FR.sad0], 260, true, null);
            }
            // 作答完成:st.quiz 保持 true(派大星留在 think 帧),子窗继续显示——
            // quiz.png 被伴侣重渲后 mtime 轮询会自动重绘出对/错标记卡;
            // ms 毫秒后由 hideResultTimer 撤卡恢复散步。
            if (c.lines) setBubbleState(c.lines, c.ms || 2600);
            else bubble = null;
            st.quizResultHideAt = c.hold ? 0 : Date.now() + (c.ms || 2600);
            requestGripDisplay(true);
          } else if (c.cmd === 'combo') {
            var seqNames = Array.isArray(c.frames) && c.frames.length ? c.frames : ['wave0', 'wave1', 'idle0'];
            var seqIdx = seqNames.map(function (k) { return FR[k] != null ? FR[k] : FR.idle0; });
            var interval = Math.max(60, Math.min(1200, Number(c.intervalMs) || 180));
            st.mode = 'idle'; st.idleHoldUntil = Date.now() + Math.max(2400, seqIdx.length * interval + 900);
            playSeq(seqIdx, interval, true, null);
            if (c.effect === 'sparkle') {
              st.fx = { kind: 'correct', start: Date.now(), dur: 1100 };
              st.fxParticles = [];
              for (var spi = 0; spi < 10; spi++) {
                var sang = -Math.PI / 2 + (spi - 4.5) * 0.36;
                st.fxParticles.push({ dx: Math.cos(sang) * 44, dy: Math.sin(sang) * 38, size: 5.5, alpha: 0.9, r: 1, g: 0.85, b: 0.35 });
              }
            } else if (c.effect === 'shake') {
              st.shakeUntil = Date.now() + 520;
            } else if (c.effect === 'bounce') {
              st.mode = 'jump'; st.jumpStart = Date.now(); st.jumpY0 = y;
            }
            if (c.lines) setBubbleState(c.lines, c.ms || 4200);
            requestGripDisplay(true);
          } else if (c.cmd === 'pose') {
            st.mode = 'idle'; st.idleHoldUntil = Date.now() + (c.ms || 2500);
            st.frame = FR[c.pose] != null ? FR[c.pose] : FR.idle0;
            st.animSeq = null;
            if (c.lines) setBubbleState(c.lines, c.ms || 6000);
            requestGripDisplay(true);
          } else if (c.cmd === 'words') {
            M.words = c.words;
            if (c.exampleLines) M.exampleLines = c.exampleLines;
          } else if (c.cmd === 'speak-all') {
            // 伴侣侧已经把 6 个词逐个入队;这里只负责展示气泡与动画
            setBubbleState(c.lines || [{ text: '正在朗读这一页的 ' + ((M.words && M.words.length) || 0) + ' 个词', size: 11 }], c.ms || 8000);
            st.mode = 'jump'; st.jumpStart = Date.now(); st.jumpY0 = y; st.animSeq = null;
            requestGripDisplay(true);
          } else if (c.cmd === 'jump') {
            st.mode = 'jump'; st.jumpStart = Date.now(); st.jumpY0 = y; st.animSeq = null;
          } else if (c.cmd === 'celebrate') {
            // 达标庆祝:开心脸 + 连跳 + 两次撒星星(复用 fx 粒子),气泡说话。
            st.quiz = false;
            st.mode = 'idle'; st.idleHoldUntil = Date.now() + (c.ms || 3500);
            st.frame = FR.happy0; st.animSeq = null;
            st.fx = { kind: 'correct', start: Date.now(), dur: 1400 };
            st.fxParticles = [];
            for (var pi = 0; pi < 14; pi++) {
              var ang = -Math.PI / 2 + (pi - 7) * 0.30 + (Math.random() - 0.5) * 0.3;
              st.fxParticles.push({
                dx: Math.cos(ang) * (36 + Math.random() * 34),
                dy: Math.sin(ang) * (34 + Math.random() * 30),
                size: 4 + Math.random() * 4,
                alpha: 0.8 + Math.random() * 0.2,
                r: 1.0, g: 0.78 + Math.random() * 0.2, b: 0.3 + Math.random() * 0.35,
              });
            }
            // 连跳三下(260ms 间隔)
            var jumps = 3, j = 0;
            var jt = $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(0.26, true, function(t2){
              j++;
              if (j >= jumps) { t2.invalidate; st.mode = 'idle'; st.frame = FR.happy1; requestGripDisplay(true); return; }
              st.mode = 'jump'; st.jumpStart = Date.now(); st.jumpY0 = y; st.animSeq = null; wakeMainLoop();
            });
            setBubbleState(c.lines || [{ text: '🎉 太棒了！目标达成！', size: 12, bold: true }], c.ms || 3500);
            requestGripDisplay(true);
          }
        });
      } catch (e2) {}
    });
  });
  try { cmdPollTimer.tolerance = 0.15; } catch (e) {}

  // 孤儿自毁 + 心跳
  var missTicks = 0;
  var ownerReq = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString('http://127.0.0.1:' + M.port + '/pet-owner.json'));
  ownerReq.setTimeoutInterval(3);
  function petSelfDestruct(){ saveIdleClock(); idleTimerWin.orderOut($()); idleNudgeWin.orderOut($()); if (bubbleWin) { try { bubbleWin.orderOut($()); } catch {} bubbleWin = null; } hideSpeakCard(); hideQuizCard(); win.orderOut($()); $.exit(0); }
  var ownerTimer = $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(8, true, function(){
    if (M.ownerPid && OWNER_PPID !== String(M.ownerPid)) petSelfDestruct();
    if (Date.now() - lastOwnerHeartbeatAt < 7500) { missTicks = 0; return; }
    missTicks++;
    if (missTicks >= 4) petSelfDestruct();
    $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(ownerReq, $.NSOperationQueue.mainQueue, function(resp, data, err){
      if (data) {
        try {
          var o = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
          if (o && o.ok && o.ownerPid) {
            if (String(o.ownerPid) !== String(M.ownerPid) || o.petMode === 'card' || o.closed) petSelfDestruct();
            missTicks = 0;
            lastOwnerHeartbeatAt = Date.now();
          }
        } catch (e2) {}
      }
    });
  });
  try { ownerTimer.tolerance = 1.5; } catch (e) {}
  var lastSavedIdleSig = '';
  var persistTimer = $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(5, true, function(){
    savePos();
    if (!podMode.active && !idleLocked && !idleSleeping && typeof idleState !== 'undefined') {
      var idleSig = String(idleState.userKey || '') + ':' + (idleState.studyAt || 0) + ':' + Math.floor((idleState.elapsedMs || 0) / 1000);
      if (idleSig !== lastSavedIdleSig) {
        lastSavedIdleSig = idleSig;
        saveIdleClock();
      }
    }
  });
  try { persistTimer.tolerance = 1.0; } catch (e) {}

  $.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  $.NSApplication.sharedApplication.run;
}`;
}

function buildPetJXA(W, H, metaObj, transition = 'dissolve-pop') {
  const meta = typeof metaObj === 'string' ? metaObj : JSON.stringify(metaObj);
  const CFG = { petTransition: transition };
    return `
ObjC.import('Cocoa');
ObjC.import('QuartzCore');
ObjC.import('stdlib');
ObjC.bindFunction('getppid', ['int', []]);
function run(argv){
  var pngPath = argv[0], corner = argv[1], posFile = argv[2], savedPos = argv[3], closeFile = argv[4], W = ${W}, H = ${H};
  var OWNER = argv[5] || '';   // 派生我的伴侣 PID;/pet-owner.json 对不上号 = 我是孤儿,自毁
  var OWNER_PPID = String($.getppid());   // 启动时取一次(2s 心跳里不再走 bridge)
  var TRANSITION = ${JSON.stringify(CFG.petTransition || 'dissolve-pop')};
  var META = ${meta};
  var BTN = META.btn, FRAME = META.frame, FOOTERH = META.footerH, RSZ = META.rsz, MINW = META.minW, MINH = META.minH, MAXS = META.max, PORT = META.port, COUNT = META.count, KEYS = META.wordKeys, skinDark = META.dark === true;
  var MORPH_URL = META.morphUrl;   // ⭐ → 派大星形态切换
  var rememberUrl = 'http://127.0.0.1:' + PORT + '/remember.php?i=';
  var pageUrl = 'http://127.0.0.1:' + PORT + '/pet-page.php?dir=';
  var memoryUrl = 'http://127.0.0.1:' + PORT + '/menu.php?cmd=workspace-memory';
  var sizeUrl = 'http://127.0.0.1:' + PORT + '/pet-size.php';
  var renderUrl = 'http://127.0.0.1:' + PORT + '/pet-render.php';
  var img = $.NSImage.alloc.initWithContentsOfFile(pngPath);
  var startX = 0, startY = 0, oX = 0, oY = 0, dragging = false, moved = false, downTime = 0, wordIndex = -1;
  var resizing = false, rStartX = 0, rStartY = 0, rW0 = 0, rH0 = 0, lastRenderAt = 0;
  function postUrl(u){
    var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString(u));
    req.setHTTPMethod('POST');
    req.setValueForHTTPHeaderField('1', 'X-WordPaper-Local');
    var data = $.NSURLConnection.sendSynchronousRequestReturningResponseError(req, $(), $());
    try { return $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js; } catch (e) { return ''; }
  }
  // 点词/翻页成功后,服务端在响应里回传最新命中 key 表;原位换图不重开窗口,必须
  // 同步更新窗口自己的 KEYS,否则下一次点击 key 对不上 → stale 拒判 → “点不动”。
  function applyKeys(body){
    try { var d = JSON.parse(body || '{}'); if (d && d.ok && Object.prototype.toString.call(d.keys) === '[object Array]') KEYS = d.keys; } catch (e) {}
  }
  // 原地换图：服务端已把新 PNG 写到同一路径（同步 POST 返回时渲染已完成）。
  // 丝滑过渡 = 交叉溶解 + 弹性缩放,在 grip 自己的 drawRect 里按帧混合绘制旧/新图。
  // 关键:不用叠层视图——叠层 NSImageView 会拦截鼠标事件导致 grip 收不到点击(“点不动”
  // 的根因)。改用一个 ~60fps NSTimer 驱动 setNeedsDisplay,drawRect 里按进度混绘,
  // 期间 grip 的 mouseDown/拖动/缩放完全不受影响。失败自动退化瞬时替换。
  var fade = { active: false, oldImg: null, newImg: null, start: 0, mode: 'dissolve-pop' };
  function reloadImg(){
    lastMtime = Date.now() / 1000;   // 抬高轮询基线，避免 0.6s 轮询再覆盖一次
    var newImg = $.NSImage.alloc.initWithContentsOfFile(pngPath);
    if (TRANSITION === 'none') { img = newImg; grip.setNeedsDisplay(true); return; }   // 无动画
    try {
      fade.oldImg = img; fade.newImg = newImg; fade.start = Date.now(); fade.active = true; fade.mode = TRANSITION;
      var frames = 0;
      $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(0.016, true, function(timer){
        frames++;
        if (!fade.active || frames > 22) { fade.active = false; fade.newImg = null; img = newImg; timer.invalidate; }
        grip.setNeedsDisplay(true);
      });
    } catch (e) {   // 动画不可用 → 瞬时替换
      fade.active = false; fade.newImg = null; img = newImg; grip.setNeedsDisplay(true);
    }
  }
  // 动态布局：所有命中区都按“当前窗口尺寸”算，拉伸后无需重启窗口
  function layout(){
    var fs = win.frame.size;
    var W2 = fs.width, H2 = fs.height;
    var actionW = W2 - 2 * FRAME.padX - RSZ.size - 8;
    var bw = Math.min(BTN.w, Math.floor((actionW - BTN.gap * (BTN.count - 1)) / BTN.count));
    var usedW = bw * BTN.count + BTN.gap * (BTN.count - 1);
    var bx0 = FRAME.padX + Math.max(0, (actionW - usedW) / 2);
    return {
      W: W2, H: H2,
      closeX: W2 - FRAME.padX - 28, closeY: H2 - FRAME.padY - 28,
      morphX: W2 - FRAME.padX - 28 - 31, morphY: H2 - FRAME.padY - 28,   // ⭐ 在 ✕ 左侧
      rszX: W2 - RSZ.pad - RSZ.size, rszY0: RSZ.pad, rszY1: RSZ.pad + RSZ.size,
      btnX0: bx0, btnX1: bx0 + bw + BTN.gap, btnX2: bx0 + (bw + BTN.gap) * 2, btnW: bw
    };
  }
  // NSView 在不同 macOS/屏幕缩放组合下可能给出翻转的局部 y 坐标；
  // 为右下角圆形缩放把手同时保留两套命中坐标，避免视觉和热区错位。
  function inResizeY(p, L){ return (p.y >= L.rszY0 && p.y <= L.rszY1) || (p.y >= L.H - L.rszY1 && p.y <= L.H - L.rszY0); }
  function footerAction(p, L){
    // 三个按钮间距只有 8pt，因此命中区使用精确边界，杜绝翻页与记忆本互相抢事件。
    if (p.y < BTN.bottomPad - 3 || p.y > BTN.bottomPad + BTN.h + 3) return '';
    if (p.x >= L.btnX0 && p.x <= L.btnX0 + L.btnW) return 'prev';
    if (p.x >= L.btnX1 && p.x <= L.btnX1 + L.btnW) return 'memory';
    if (p.x >= L.btnX2 && p.x <= L.btnX2 + L.btnW) return 'next';
    return '';
  }
  // 与 SVG 的三种布局对应：只命中词泡泡，空白仍可自由拖动窗口。
  function wordAt(p){
    var fs = win.frame.size, W2 = fs.width, H2 = fs.height, qx = p.x, qy = H2 - p.y;
    if (COUNT < 1) return -1;
    var scale = Math.max(.74, Math.min(1.65, Math.sqrt((W2 / 320) * (H2 / 428))));
    var padX = FRAME.padX, padY = FRAME.padY, headerH = FRAME.headerH, footerH = FOOTERH;
    var waX = padX, waY = padY + headerH, waW = W2 - 2 * padX, waH = H2 - footerH - waY - FRAME.bodyBottomGap, n = COUNT;
    if (qx < waX || qx > waX + waW || qy < waY || qy > waY + waH) return -1;
    var ratio = W2 / H2;
    if (ratio >= 1.32) {
      var cols = Math.max(1, Math.min(n, 3, Math.floor(waW / (125 * scale)) || 1));
      var rows = Math.ceil(n / cols), colW = waW / cols, rowH = waH / rows;
      var gapX = 8 * scale, gapY = 7 * scale, lx = (qx - waX) % colW, ly = (qy - waY) % rowH;
      if (lx < gapX / 2 || lx > colW - gapX / 2 || ly < gapY / 2 || ly > rowH - gapY / 2) return -1;
      var c = Math.floor((qx - waX) / colW), r = Math.floor((qy - waY) / rowH), i = r * cols + c;
      return i < n ? i : -1;
    }
    if (ratio <= .72) {
      var rowH = waH / n, tilePad = 2.5 * scale, localY = (qy - waY) % rowH;
      if (localY < tilePad || localY > rowH - tilePad) return -1;
      var ri = Math.floor((qy - waY) / rowH); return ri < n ? ri : -1;
    }
    var squareGapX = 8 * scale, squareGapY = 7 * scale, cw = (waW - squareGapX) / 2;
    var rowH = waH / Math.ceil(n / 2), localY = (qy - waY) % rowH;
    if (localY < squareGapY / 2 || localY > rowH - squareGapY / 2) return -1;
    var dx = qx - waX, col = dx <= cw ? 0 : (dx >= cw + squareGapX ? 1 : -1);
    if (col < 0) return -1;
    var row = Math.floor((qy - waY) / rowH), si = row * 2 + col; return si < n ? si : -1;
  }
  // 拖动中实时重渲：用异步请求（不阻塞主线程），窗口全程跟手；
  // 渲染在服务端 ~50ms 完成，回到主线程后刷新成清晰图（token 保证只应用最新一次）
  var renderToken = 0, lastRenderAt = 0, lastRendered = '';
  function renderAsync(w, h){
    var nw = Math.round(w), nh = Math.round(h);
    var key = nw + 'x' + nh;
    if (key === lastRendered) return;             // 尺寸没变，跳过
    var now = Date.now();
    if (now - lastRenderAt < 90) return;          // 节流 ~11fps，不阻塞
    lastRenderAt = now;
    lastRendered = key;
    renderToken++;
    var tok = renderToken;
    var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString(renderUrl + '?w=' + nw + '&h=' + nh));
    req.setHTTPMethod('POST');
    req.setValueForHTTPHeaderField('1', 'X-WordPaper-Local');
    $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(req, $.NSOperationQueue.mainQueue, function(resp, data, err){
      if (tok !== renderToken) return;            // 已有更新请求，丢弃这次
      img = $.NSImage.alloc.initWithContentsOfFile(pngPath);
      grip.setNeedsDisplay(true);
    });
  }
  var spawnedAt = Date.now();   // 只短暂过滤 spawn 幽灵事件，不能让用户刚召唤就无法调大小
  ObjC.registerSubclass({ name: 'DWGrip', superclass: 'NSView', methods: {
    'mouseDownCanMoveWindow': function () { return false; },
    'drawRect:': function (rect) {
      var fs = win.frame.size, R = $.NSMakeRect(0, 0, fs.width, fs.height);
      // 换词过渡:在 grip 自己 drawRect 里按帧混绘旧/新图——不叠加子视图,点击不受影响。
      if (fade.active && fade.newImg) {
        var t = (Date.now() - fade.start) / 280;
        if (t >= 1) { img = fade.newImg; fade.active = false; fade.newImg = null; img.drawInRectFromRectOperationFraction(R, $.NSZeroRect, $.NSCompositeSourceOver, 1); return; }
        if (t < 0) t = 0;
        var ease = 1 - Math.pow(1 - t, 3);                 // easeOutCubic
        var back = 1 + 2.7 * Math.pow(t - 1, 3) + 1.7 * Math.pow(t - 1, 2);  // easeOutBack(Q弹)
        var mode = fade.mode || 'dissolve-pop';
        if (mode === 'dissolve' || mode === 'dissolve-pop') {
          fade.oldImg.drawInRectFromRectOperationFraction(R, $.NSZeroRect, $.NSCompositeSourceOver, 1 - ease);
          var sc = mode === 'dissolve-pop' ? (0.90 + 0.10 * back) : 1;   // Q弹:0.90→1.0带回弹
          var nw = fs.width * sc, nh = fs.height * sc;
          fade.newImg.drawInRectFromRectOperationFraction($.NSMakeRect((fs.width - nw) / 2, (fs.height - nh) / 2, nw, nh), $.NSZeroRect, $.NSCompositeSourceOver, ease);
          return;
        }
        if (mode === 'pop') {
          fade.oldImg.drawInRectFromRectOperationFraction(R, $.NSZeroRect, $.NSCompositeSourceOver, 1);
          var ps = 0.86 + 0.14 * back, pw = fs.width * ps, ph = fs.height * ps;
          fade.newImg.drawInRectFromRectOperationFraction($.NSMakeRect((fs.width - pw) / 2, (fs.height - ph) / 2, pw, ph), $.NSZeroRect, $.NSCompositeSourceOver, ease);
          return;
        }
        // none:直接画新图
        img = fade.newImg; fade.active = false; fade.newImg = null;
        img.drawInRectFromRectOperationFraction(R, $.NSZeroRect, $.NSCompositeSourceOver, 1);
        return;
      }
      img.drawInRectFromRectOperationFraction(R, $.NSZeroRect, $.NSCompositeSourceOver, 1);
    },
    'mouseDown:': function (e) {
      var L = layout();
      var p = e.locationInWindow;
      if (p.x > L.closeX && p.y > L.closeY) {   // 右上角 ✕ 区域
        $.NSString.stringWithString('1').writeToFileAtomicallyEncodingError(closeFile, true, $.NSUTF8StringEncoding, $());
        win.orderOut($());
        $.NSApplication.sharedApplication.terminate($());   // 彻底退出，窗口消失
        return;
      }
      if (p.x > L.morphX && p.x <= L.morphX + 28 && p.y > L.morphY) {   // ⭐ → 派大星形态
        applyKeys(postUrl(MORPH_URL));   // 同步 POST:形态保存+窗口重建完成才返回
        return;
      }
      if (Date.now() - spawnedAt < 350) return;   // 预热期：不响应幽灵按下
      if (p.x >= L.rszX && inResizeY(p, L)) {   // 右下角拉伸手柄
        var rm = $.NSEvent.mouseLocation;
        rStartX = rm.x; rStartY = rm.y;
        var rf = win.frame;
        rW0 = rf.size.width; rH0 = rf.size.height;
        resizing = true; moved = true;
        return;
      }
      var action = footerAction(p, L);
      if (action) {
        // A footer mouseUp must never reuse the preceding word-card click state.
        dragging = false; wordIndex = -1; downTime = 0; moved = false;
      }
      if (action === 'prev') { applyKeys(postUrl(pageUrl + '-1')); reloadImg(); return; }
      if (action === 'next') { applyKeys(postUrl(pageUrl + '1')); reloadImg(); return; }
      if (action === 'memory') {
        postUrl(memoryUrl);
        return;
      }
      wordIndex = wordAt(p);
      var m = $.NSEvent.mouseLocation;
      startX = m.x; startY = m.y;
      moved = false; downTime = Date.now();
      var f = win.frame;
      oX = f.origin.x; oY = f.origin.y;
      dragging = true;
    },
    'mouseDragged:': function (e) {
      if (resizing) {   // 拉伸：保持左上角位置，右下角跟随鼠标；边拉边重渲
        var m = $.NSEvent.mouseLocation;
        var nw = Math.round(rW0 + (m.x - rStartX));
        var nh = Math.round(rH0 + (rStartY - m.y));   // Cocoa y 向上，鼠标下移=变高
        nw = Math.max(MINW, Math.min(MAXS, nw));
        nh = Math.max(MINH, Math.min(MAXS, nh));
        var f = win.frame;
        win.setFrameDisplay($.NSMakeRect(f.origin.x, f.origin.y + f.size.height - nh, nw, nh), true);   // setFrame:display:
        renderAsync(nw, nh);
        return;
      }
      if (!dragging) return;
      var m = $.NSEvent.mouseLocation;
      if (Math.abs(m.x - startX) > 4 || Math.abs(m.y - startY) > 4) moved = true;
      win.setFrameOrigin($.NSMakePoint(oX + (m.x - startX), oY + (m.y - startY)));
    },
    'mouseUp:': function (e) {
      if (resizing) {   // 松手：同步保存尺寸（/pet-size.php 渲染完才响应）→ 立刻加载最终高清图
        resizing = false;
        var f2 = win.frame;
        // 同步 POST：服务端串行渲染完才返回，保证读到的是最终尺寸的完整 PNG
        postUrl(sizeUrl + '?w=' + Math.round(f2.size.width) + '&h=' + Math.round(f2.size.height));
        img = $.NSImage.alloc.initWithContentsOfFile(pngPath);
        grip.setNeedsDisplay(true);
        lastRendered = Math.round(f2.size.width) + 'x' + Math.round(f2.size.height);
        renderToken++;   // 作废任何还在飞的异步重渲，避免旧尺寸覆盖最终图
        return;
      }
      dragging = false;
      if (Date.now() - spawnedAt < 350 || downTime === 0) return;   // 预热期 / 没有真实按下
      // 单击词泡泡＝记住该词；不会再跳到下一组。拖动空白处只移动小词灵。
      // 同步 POST 返回时新 PNG 已写好:立即原地换图(新词顶替旧词不闪),并用响应里
      // 的最新 key 表更新窗口 KEYS,保证下一次点击命中不 stale。
      if (!moved && wordIndex >= 0 && Date.now() - downTime < 400) { applyKeys(postUrl(rememberUrl + wordIndex + '&key=' + encodeURIComponent(KEYS[wordIndex] || ''))); reloadImg(); }
    }
  }});
  // 轮询 PNG 变化：外部重渲（网页换形状 / 定时刷新 / 拉伸重渲）自动重载，不用重启窗口
  var lastMtime = 0;
  try {
    var at0 = $.NSFileManager.defaultManager.attributesOfItemAtPathError(pngPath, $());
    if (at0) { var d0 = at0.objectForKey($.NSFileModificationDate); if (d0) lastMtime = d0.timeIntervalSince1970 || 0; }
  } catch (e) {}
  var petPngTimer = $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(0.6, true, function(){
    try {
      var at = $.NSFileManager.defaultManager.attributesOfItemAtPathError(pngPath, $());
      if (!at) return;
      var d = at.objectForKey($.NSFileModificationDate);
      if (!d) return;
      var mt = d.timeIntervalSince1970 || 0;
      if (mt > lastMtime + 0.05) {
        lastMtime = mt;
        img = $.NSImage.alloc.initWithContentsOfFile(pngPath);
        grip.setNeedsDisplay(true);
      }
    } catch (e) {}
  });
  try { petPngTimer.tolerance = 0.15; } catch (e) {}
  var screen = $.NSScreen.mainScreen.frame;
  var pad = 18;
  var x, y;
  if (savedPos) {
    var p = JSON.parse(savedPos);
    x = p.x; y = p.y;
    x = Math.max(screen.origin.x + 10, Math.min(x, screen.origin.x + screen.size.width - W - 10));
    y = Math.max(screen.origin.y + 10, Math.min(y, screen.origin.y + screen.size.height - H - 10));
  } else {
    x = /left/.test(corner) ? screen.origin.x + pad : screen.origin.x + screen.size.width - W - pad;
    var top = /top/.test(corner) ? pad + 22 : screen.size.height - H - pad - 12;
    y = screen.origin.y + screen.size.height - top - H;  // Cocoa y is from bottom
  }
  var win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(x, y, W, H), $.NSWindowStyleMaskBorderless, $.NSBackingStoreBuffered, false);
  win.opaque = false; win.backgroundColor = $.NSColor.clearColor;
  win.level = $.NSFloatingWindowLevel;
  win.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorStationary | $.NSWindowCollectionBehaviorIgnoresCycle;
  win.hasShadow = true;
  var grip = $.DWGrip.alloc.initWithFrame($.NSMakeRect(0, 0, W, H));
  grip.autoresizingMask = $.NSViewWidthSizable | $.NSViewHeightSizable;
  // macOS 26+ 直接使用系统 Liquid Glass；旧系统回退到原生视觉材质。
  // 四套皮肤都复用该承载层，非 Liquid 的高不透明 SVG 会自然遮住材质。暗夜用 style=3 深色材质。
  var GlassClass = $.NSClassFromString('NSGlassEffectView');
  if (GlassClass) {
    var glassHost = GlassClass.alloc.initWithFrame($.NSMakeRect(0, 0, W, H));
    glassHost.autoresizingMask = $.NSViewWidthSizable | $.NSViewHeightSizable;
    glassHost.cornerRadius = 22;
    glassHost.style = skinDark ? 3 : 0;   // macOS 26 NSGlassEffectView: 0=clear 3=dark
    glassHost.contentView = grip;
    win.contentView.addSubview(glassHost);
  } else {
    var visualHost = $.NSVisualEffectView.alloc.initWithFrame($.NSMakeRect(0, 0, W, H));
    visualHost.autoresizingMask = $.NSViewWidthSizable | $.NSViewHeightSizable;
    visualHost.material = skinDark ? 4 : 12;   // 4=underWindowBackground-dark  12=sidebar(light)
    visualHost.blendingMode = 0;
    visualHost.state = 1;
    visualHost.wantsLayer = true;
    visualHost.layer.cornerRadius = 22;
    visualHost.layer.masksToBounds = true;
    win.contentView.addSubview(visualHost);
    win.contentView.addSubview(grip);
  }
  win.orderFrontRegardless;
  // 每 5 秒检查一次当前位置，仅坐标/尺寸变化时写盘，空闲零磁盘 I/O
  var lastSavedCardPos = '';
  function savePos(){
    var f = win.frame;
    var s = JSON.stringify({x: f.origin.x, y: f.origin.y, w: f.size.width, h: f.size.height});
    if (s === lastSavedCardPos) return;
    lastSavedCardPos = s;
    $.NSString.stringWithString(s).writeToFileAtomicallyEncodingError(posFile, true, $.NSUTF8StringEncoding, $());
  }
  var petPosTimer = $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(5, true, function(){ savePos(); });
  try { petPosTimer.tolerance = 1.0; } catch (e) {}
  // 孤儿自毁心跳:每 2s 问一次「8771 上的伴侣还是派生我的那个吗」。伴侣已死
  // (失联 ~16s)或端口被新伴侣接管(ownerPid 变了)时,本窗口立即退出 —— 否则
  // 更新/重启后旧窗口残留,和新窗口一起抢同一份渲染文件,屏幕上「来回跳」。
  // 自毁判定走**本地计数器**(timer 自身递增,网络回调只清零):实测对死端口
  // sendAsynchronousRequest 的回调可能迟迟不来,靠回调数失联永远凑不满。
  var missTicks = 0;
  var ownerReq = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString('http://127.0.0.1:' + PORT + '/pet-owner.json'));
  ownerReq.setTimeoutInterval(3);
  var petSelfDestruct = function(){
    win.orderOut($());
    $.exit(0);
  };
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(2, true, function(){
    missTicks++;
    if (OWNER && OWNER_PPID !== OWNER) petSelfDestruct();
    if (missTicks >= 8) petSelfDestruct();   // ~16s 没有一次成功响应
    $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(ownerReq, $.NSOperationQueue.mainQueue, function(resp, data, err){
      if (data) {
        try {
          var o = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
          if (o && o.ok && o.ownerPid) {
            if ((OWNER && String(o.ownerPid) !== OWNER) || o.petMode === 'patrick' || o.closed) petSelfDestruct();
            missTicks = 0;
          }
        } catch (e2) {}
      }
    });
  });
  $.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  $.NSApplication.sharedApplication.run;
}`;
}

module.exports = {
  buildPatrickJXA,
  buildPetJXA,
  buildCardPetJXA: buildPetJXA,
};
