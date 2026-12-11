'use strict';

function buildChatWindowJXA(meta) {
    return `ObjC.import('Cocoa');
ObjC.import('WebKit');
ObjC.import('stdlib');
ObjC.bindFunction('getppid', ['int', []]);
function run(){
  var M = ${JSON.stringify(meta)};
  // getppid 只在启动时取一次:2s 心跳里反复走 bindFunction 的桥是崩溃报告里
  // objectForKeyedSubscript 的高频来源之一。
  var OWNER_PPID = String($.getppid());
  var CW = 520, CH = 600;   // 抽屉默认收起;展开(+186)后主区仍有 334pt,不会把文字挤成竖排
  var screen = $.NSScreen.mainScreen.frame;
  var cx = screen.origin.x + screen.size.width - CW - 30;
  var cy = screen.origin.y + screen.size.height - CH - 80;
  try {
    var savedTxt = $.NSString.stringWithContentsOfFileEncodingError(M.posFile, $.NSUTF8StringEncoding, $());
    var saved = JSON.parse((savedTxt && savedTxt.js) || '{}');
    if (typeof saved.x === 'number') { cx = saved.x; cy = saved.y; }
  } catch (e) {}

  ObjC.registerSubclass({ name: 'DWChatWindow', superclass: 'NSWindow', methods: {
    'canBecomeKeyWindow': function(){ return true; },
    'canBecomeMainWindow': function(){ return true; },
  }});
  var win = $.DWChatWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(cx, cy, CW, CH),
    $.NSWindowStyleMaskTitled | $.NSWindowStyleMaskClosable | $.NSWindowStyleMaskResizable,
    $.NSBackingStoreBuffered, false);
  win.title = '派大星 · 聊聊单词';
  win.level = $.NSFloatingWindowLevel;
  win.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces;
  win.setMinSize($.NSMakeSize(380, 460));
  win.backgroundColor = $.NSColor.colorWithSRGBRedGreenBlueAlpha(1.0, 0.98, 0.965, 1);

  var conf = $.WKWebViewConfiguration.alloc.init;
  var web = $.WKWebView.alloc.initWithFrameConfiguration($.NSMakeRect(0, 0, CW, CH), conf);
  web.setAutoresizingMask($.NSViewWidthSizable | $.NSViewHeightSizable);
  win.contentView.addSubview(web);
  web.loadRequest($.NSURLRequest.requestWithURL($.NSURL.URLWithString('http://127.0.0.1:' + M.port + '/pet-chat.html')));

  /* ── 出场动效:从派大星身旁「弹」出来 ──────────────────────
   * 之前是窗口直接 makeKeyAndOrderFront,先闪一帧完整窗口再什么都不做 → 很生硬。
   * 现在:
   *   - 窗口先 alphaValue=0 上屏(不会闪白)
   *   - 以派大星中心为锚点做 scale(0.86→1.0) + 位移,弹簧曲线(过冲一点点再回落)
   *   - alpha 用更快的 easeOut 提前到 1,避免"半透明发虚"的观感
   * 全程 260ms、60fps 定时器插值(JXA 里没有 CAAnimation 的简单入口)。 */
  var finalX = cx, finalY = cy;
  var A = M.anchor;
  // 起点:朝派大星方向偏 18pt,并缩到 0.86
  var fromX = finalX, fromY = finalY;
  if (A) {
    var pcx = A.x + A.w / 2, pcy = A.y + A.h / 2;
    var wcx = finalX + CW / 2, wcy = finalY + CH / 2;
    var dx = pcx - wcx, dy = pcy - wcy;
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    fromX = finalX + (dx / len) * 18;
    fromY = finalY + (dy / len) * 18;
  }
  win.alphaValue = 0.0;
  win.setFrameOrigin($.NSMakePoint(fromX, fromY));
  win.makeKeyAndOrderFront($());
  $.NSApplication.sharedApplication.activateIgnoringOtherApps(true);

  /* 出场动画改用 NSWindow animator(ObjC 层插值),**不用 16ms NSTimer 手动插值**:
   * JXA 崩溃报告(osascript SIGSEGV ×10)的崩点全在 NSTimer 回调读 $ 桥
   * (objectForKeyedSubscript → objc_retain 野指针),动画帧率越高风险越大。
   * CA 动画在 ObjC 层自走,JS 只发一次指令,彻底绕开这个坑。 */
  function playEntrance() {
    try {
      // NSWindow.animator 的隐式动画:淡入 + 平移都由 AppKit 在 ObjC 层插值,
      // JS 侧一次调用即返回,没有高频 $ 桥访问(崩溃点已消除)。
      win.setFrameOrigin($.NSMakePoint(fromX, fromY));
      win.animator.alphaValue = 1.0;
      win.setFrameDisplay($.NSMakeRect(finalX, finalY, CW, CH), true);
    } catch (e) {
      win.alphaValue = 1.0;
      win.setFrameOrigin($.NSMakePoint(finalX, finalY));
    }
  }
  var entranceStarted = false, waitT0 = Date.now();
  function maybeStartEntrance() {
    if (entranceStarted) return;
    entranceStarted = true;
    playEntrance();
  }
  // didFinishNavigation 在页面真正渲染后触发(JXA 代理回调只触发一次,风险低)
  try {
    if (!$.DWChatNavDelegate) {
      ObjC.registerSubclass({ name: 'DWChatNavDelegate', superclass: 'NSObject', methods: {
        'webView:didFinishNavigation:': function(){ maybeStartEntrance(); },
      }});
    }
    var navDelegate = $.DWChatNavDelegate.alloc.init;
    web.navigationDelegate = navDelegate;
  } catch (e) { /* 拿不到导航回调就靠下面的保底定时器 */ }
  // 保底一次性延时器:0.05s 后必播(本地页面很快,别让用户等)
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(0.05, true, function(tm){
    tm.invalidate;
    maybeStartEntrance();
  });

  var missTicks = 0;
  /* 心跳与位置保存合并成一个 2s 定时器(SIGSEGV 排查:多个定时器在窗口关闭竞态中
   * 重入 $ 桥是崩溃主因);win 不可见时跳过一切 $ 访问。 */
  var posDirty = false;
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(2, true, function(){
    try {
      if (!win.isVisible) return;   // 窗口被关/隐藏:不碰 $ 桥(崩点防御)
      missTicks++;
      if (M.ownerPid && OWNER_PPID !== String(M.ownerPid)) { $.exit(0); }
      if (missTicks >= 8) { $.exit(0); }
      // 位置每 4s 落一次盘(隔次),降低写盘频率
      posDirty = !posDirty;
      if (posDirty) {
        var f = win.frame;
        $.NSString.stringWithString(JSON.stringify({ x: f.origin.x, y: f.origin.y }))
          .writeToFileAtomicallyEncodingError(M.posFile, true, $.NSUTF8StringEncoding, $());
      }
      var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString('http://127.0.0.1:' + M.port + '/pet-owner.json'));
      req.setTimeoutInterval(3);
      $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(req, $.NSOperationQueue.mainQueue, function(resp, data, err){
        if (data) {
          try {
            var o = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
            if (o && o.ok && o.ownerPid) {
              if (String(o.ownerPid) !== String(M.ownerPid)) { $.exit(0); }
              missTicks = 0;
            }
          } catch (e) {}
        }
      });
    } catch (e) {}
  });

  $.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  $.NSApplication.sharedApplication.run;
}`;
}

function buildSentenceWindowJXA(meta) {
    return `ObjC.import('Cocoa');
ObjC.import('WebKit');
ObjC.import('stdlib');
ObjC.bindFunction('getppid', ['int', []]);
function run(){
  var M = ${JSON.stringify(meta)};
  var OWNER_PPID = String($.getppid());   // 启动时取一次(见对话窗注释)
  var SW = 420, SH = 520;
  var screen = $.NSScreen.mainScreen.frame;
  var sx = screen.origin.x + screen.size.width - SW - 30;
  var sy = screen.origin.y + screen.size.height - SH - 140;
  try {
    var savedTxt = $.NSString.stringWithContentsOfFileEncodingError(M.posFile, $.NSUTF8StringEncoding, $());
    var saved = JSON.parse((savedTxt && savedTxt.js) || '{}');
    if (typeof saved.x === 'number') { sx = saved.x; sy = saved.y; }
  } catch (e) {}

  ObjC.registerSubclass({ name: 'DWSentenceWindow', superclass: 'NSWindow', methods: {
    'canBecomeKeyWindow': function(){ return true; },
    'canBecomeMainWindow': function(){ return true; },
  }});
  var win = $.DWSentenceWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(sx, sy, SW, SH),
    $.NSWindowStyleMaskTitled | $.NSWindowStyleMaskClosable | $.NSWindowStyleMaskResizable,
    $.NSBackingStoreBuffered, false);
  win.title = '派大星 · 用它造个句子';
  win.level = $.NSFloatingWindowLevel;
  win.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces;
  win.setMinSize($.NSMakeSize(340, 420));
  win.backgroundColor = $.NSColor.colorWithSRGBRedGreenBlueAlpha(1.0, 0.98, 0.965, 1);

  var conf = $.WKWebViewConfiguration.alloc.init;
  var web = $.WKWebView.alloc.initWithFrameConfiguration($.NSMakeRect(0, 0, SW, SH), conf);
  web.setAutoresizingMask($.NSViewWidthSizable | $.NSViewHeightSizable);
  win.contentView.addSubview(web);
  web.loadRequest($.NSURLRequest.requestWithURL($.NSURL.URLWithString('http://127.0.0.1:' + M.port + '/pet-sentence.html')));

  /* 出场动效:和对话浮窗同一套语言 —— 从派大星身旁弹出,
   * 位移 + easeOutBack 轻微过冲 + alpha 快速拉满。造句窗比对话窗小,
   * 动画略快一点(220ms),两个窗同时出现时节奏协调。 */
  var finalX = sx, finalY = sy;
  var A = M.anchor;
  var fromX = finalX, fromY = finalY;
  if (A) {
    var pcx = A.x + A.w / 2, pcy = A.y + A.h / 2;
    var wcx = finalX + SW / 2, wcy = finalY + SH / 2;
    var dx = pcx - wcx, dy = pcy - wcy;
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    fromX = finalX + (dx / len) * 16;
    fromY = finalY + (dy / len) * 16;
  }
  win.alphaValue = 0.0;
  win.setFrameOrigin($.NSMakePoint(fromX, fromY));
  win.makeKeyAndOrderFront($());
  $.NSApplication.sharedApplication.activateIgnoringOtherApps(true);

  // 与对话窗一致:animator 一次提交淡入(不再用 16ms 定时器逐帧插值 —— JXA 崩溃点就在那里)
  function playEntrance() {
    try {
      win.setFrameOrigin($.NSMakePoint(fromX, fromY));
      win.animator.alphaValue = 1.0;   // NSWindow animator 在 ObjC 层插值
      win.setFrameDisplay($.NSMakeRect(finalX, finalY, SW, SH), true);
    } catch (e) {
      win.alphaValue = 1.0;
      win.setFrameOrigin($.NSMakePoint(finalX, finalY));
    }
  }
  var entranceStarted = false;
  function maybeStartEntrance() {
    if (entranceStarted) return;
    entranceStarted = true;
    playEntrance();
  }
  try {
    if (!$.DWSentenceNavDelegate) {
      ObjC.registerSubclass({ name: 'DWSentenceNavDelegate', superclass: 'NSObject', methods: {
        'webView:didFinishNavigation:': function(){ maybeStartEntrance(); },
      }});
    }
    var navDelegate = $.DWSentenceNavDelegate.alloc.init;
    web.navigationDelegate = navDelegate;
  } catch (e) { /* 同上 */ }
  // 保底一次性延时器:0.05s 后必播(导航回调若先到 entranceStarted 会挡住二次)。
  // 本地页面加载很快,等 0.22s 反而让用户觉得"点了没反应"。
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(0.05, true, function(tm){
    tm.invalidate;
    maybeStartEntrance();
  });

  var missTicks = 0;
  // 与对话窗同款:合并定时器 + isVisible 守卫(SIGSEGV 防御)
  var posDirty2 = false;
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(2, true, function(){
    try {
      if (!win.isVisible) return;
      missTicks++;
      if (M.ownerPid && OWNER_PPID !== String(M.ownerPid)) { $.exit(0); }
      if (missTicks >= 8) { $.exit(0); }
      posDirty2 = !posDirty2;
      if (posDirty2) {
        var f = win.frame;
        $.NSString.stringWithString(JSON.stringify({ x: f.origin.x, y: f.origin.y }))
          .writeToFileAtomicallyEncodingError(M.posFile, true, $.NSUTF8StringEncoding, $());
      }
      var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString('http://127.0.0.1:' + M.port + '/pet-owner.json'));
      req.setTimeoutInterval(3);
      $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(req, $.NSOperationQueue.mainQueue, function(resp, data, err){
        if (data) {
          try {
            var o = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
            if (o && o.ok && o.ownerPid) {
              if (String(o.ownerPid) !== String(M.ownerPid)) { $.exit(0); }
              missTicks = 0;
            }
          } catch (e) {}
        }
      });
    } catch (e) {}
  });

  $.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  $.NSApplication.sharedApplication.run;
}`;
}

const TIS_JXA = `ObjC.import('Cocoa');
ObjC.import('Carbon');
function run(argv) {
  var want = argv[0] || '';
  var current = ObjC.castRefToObject($.TISGetInputSourceProperty($.TISCopyCurrentKeyboardInputSource(), $.kTISPropertyInputSourceID));
  var curId = current ? ObjC.unwrap(current) : '';
  if (want === '--current') { return curId || ''; }
  if (!want) { return curId || ''; }
  var list = ObjC.castRefToObject($.TISCreateInputSourceList($(), false));
  if (!list) { return curId || ''; }
  for (var i = 0; i < list.count; i++) {
    var src = list.objectAtIndex(i);
    var raw = ObjC.castRefToObject($.TISGetInputSourceProperty(src, $.kTISPropertyInputSourceID));
    var id = raw ? ObjC.unwrap(raw) : '';
    if (id === want) { $.TISSelectInputSource(src); break; }
  }
  return curId || '';
}`;

module.exports = {
  buildChatWindowJXA,
  buildSentenceWindowJXA,
  TIS_JXA,
};
