'use strict';

function buildLiveWallpaperJXA(meta) {
    return `ObjC.import('Cocoa');
ObjC.import('WebKit');
ObjC.import('CoreGraphics');
ObjC.import('stdlib');
ObjC.bindFunction('getppid', ['int', []]);
function run(){
  var M = ${JSON.stringify(meta)};
  var OWNER_PPID = String($.getppid());
  // kCGDesktopWindowLevelKey + 1: 紧贴桌面壁纸表层，位于所有桌面图标和全部应用窗口之下！
  var desktopLevel = $.CGWindowLevelForKey($.kCGDesktopWindowLevelKey) + 1;
  var windows = [];
  var lastScreenSig = '';

  function screenSig(){
    var arr = $.NSScreen.screens;
    var n = arr ? arr.count : 0;
    var parts = [];
    for (var i = 0; i < n; i++) {
      var f = arr.objectAtIndex(i).frame;
      parts.push(Math.round(f.origin.x) + ',' + Math.round(f.origin.y) + ',' + Math.round(f.size.width) + 'x' + Math.round(f.size.height));
    }
    return parts.join('|');
  }

  function clearWindows(){
    for (var i = 0; i < windows.length; i++) {
      try { windows[i].orderOut($()); } catch (e) {}
    }
    windows = [];
  }

  function mountAllScreens(){
    clearWindows();
    var arr = $.NSScreen.screens;
    var n = arr ? arr.count : 0;
    if (n <= 0) return;
    var urlObj = $.NSURL.URLWithString('http://127.0.0.1:' + M.port + '/desktop-live-wallpaper.html?v=' + encodeURIComponent(M.ownerPid));
    for (var i = 0; i < n; i++) {
      var scr = arr.objectAtIndex(i).frame;
      var win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
        scr, $.NSWindowStyleMaskBorderless, $.NSBackingStoreBuffered, false);
      win.level = desktopLevel;
      win.opaque = true;
      win.hasShadow = false;
      win.ignoresMouseEvents = true;
      win.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorStationary | $.NSWindowCollectionBehaviorIgnoresCycle;
      var conf = $.WKWebViewConfiguration.alloc.init;
      var web = $.WKWebView.alloc.initWithFrameConfiguration($.NSMakeRect(0, 0, scr.size.width, scr.size.height), conf);
      web.setAutoresizingMask($.NSViewWidthSizable | $.NSViewHeightSizable);
      win.contentView.addSubview(web);
      web.loadRequest($.NSURLRequest.requestWithURL(urlObj));
      win.orderBack($());
      win.orderFrontRegardless;
      windows.push(win);
    }
    lastScreenSig = screenSig();
  }

  mountAllScreens();

  var missTicks = 0;
  var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString('http://127.0.0.1:' + M.port + '/desktop-live-podcast.json?ping=1'));
  req.setTimeoutInterval(3);
  function selfExit(){ clearWindows(); $.exit(0); }
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(3, true, function(){
    missTicks++;
    if (String($.getppid()) !== OWNER_PPID || missTicks >= 5) selfExit();
    try {
      var curSig = screenSig();
      if (curSig && curSig !== lastScreenSig) mountAllScreens();
    } catch (e) {}
    $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(req, $.NSOperationQueue.mainQueue, function(resp, data, err){
      if (!data) return;
      try {
        var o = JSON.parse($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding).js);
        if (!o || !o.ok) return;
        if (String(o.ownerPid || '') !== M.ownerPid || !o.active || !o.desktopWallpaper) selfExit();
        missTicks = 0;
      } catch (e2) {}
    });
  });
  $.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  $.NSApplication.sharedApplication.run;
}`;
}

const FLAG_CTRL = 262144, FLAG_OPT = 524288, FLAG_SHIFT = 131072, FLAG_CMD = 1048576;
function buildHotkeyJXA(combos, port) {
  const spec = combos.map(c => ({
    keyCode: c.keyCode,
    wantC: (c.mask & 1) ? 1 : 0, wantO: (c.mask & 2) ? 1 : 0,
    wantS: (c.mask & 4) ? 1 : 0, wantM: (c.mask & 8) ? 1 : 0,
    dir: c.dir, last: 0,
  }));
  return `ObjC.import('AppKit'); ObjC.import('Foundation');
function run(){
  var combos = ${JSON.stringify(spec)};
  var events = 0, fires = 0;
  function fire(dir){
    var urlStr = 'http://127.0.0.1:${port}/' + (dir > 0 ? 'next' : 'prev') + '.php';
    var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString(urlStr));
    req.setHTTPMethod('POST');
    req.setValueForHTTPHeaderField('1', 'X-WordPaper-Local');
    $.NSURLConnection.sendSynchronousRequestReturningResponseError(req, $(), $());
  }
  $.NSEvent.addGlobalMonitorForEventsMatchingMaskHandler($.NSEventMaskKeyDown, function(e){
    events++;
    if (e.isARepeat) return;                 // 长按自动重复只算一次
    var f = e.modifierFlags;
    var gotC = (f & ${FLAG_CTRL}) ? 1 : 0, gotO = (f & ${FLAG_OPT}) ? 1 : 0, gotS = (f & ${FLAG_SHIFT}) ? 1 : 0, gotM = (f & ${FLAG_CMD}) ? 1 : 0;
    for (var i = 0; i < combos.length; i++){
      var c = combos[i];
      if (e.keyCode !== c.keyCode) continue;
      if (gotC !== c.wantC || gotO !== c.wantO || gotS !== c.wantS || gotM !== c.wantM) continue;
      var now = Date.now();
      if (now - c.last < 400) break;         // 快速重按节流
      c.last = now; fires++;
      fire(c.dir);
      break;
    }
  });
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(2, true, function(){
    $.NSString.stringWithString('{"events":' + events + ',"fires":' + fires + ',"t":' + Date.now() + '}').writeToFileAtomicallyEncodingError('/tmp/dw_hotkey_beat.json', true, $.NSUTF8StringEncoding, $());
  });
  while (true) { $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.5)); }
}
`;
}

function buildMenuBarJXA(port, ownerPid) {
  return `ObjC.import('Cocoa');
ObjC.import('WebKit');
ObjC.import('stdlib');
ObjC.bindFunction('getppid', ['int', []]);
function run(argv){
  var PORT = '${port}';
  var OWNER = '${ownerPid || ''}';
  var OWNER_PPID = String($.getppid());
  $.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  var item = $.NSStatusBar.systemStatusBar.statusItemWithLength($.NSVariableStatusItemLength);
  var btn = item.button;
  btn.toolTip = 'WordPaper · 点击打开菜单';
  (function(){
    try {
      var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"><circle cx="9" cy="9" r="7.2" fill="none" stroke="black" stroke-width="1.6"/><rect x="5" y="6.4" width="8" height="1.7" rx="0.85" fill="black"/><rect x="5" y="9.9" width="5.2" height="1.7" rx="0.85" fill="black"/></svg>';
      var data = $.NSString.stringWithString(svg).dataUsingEncodingAllowLossyConversion($.NSUTF8StringEncoding, true);
      var img = $.NSImage.alloc.initWithData(data);
      if (img && !img.isNil()) { img.setSize($.NSMakeSize(16, 16)); img.setTemplate(true); btn.image = img; }
      else btn.title = '词';
    } catch (e) { btn.title = '词'; }
  })();
  var pageURL = 'http://127.0.0.1:' + PORT + '/pet-voices.html';
  var web, popover, lastGoodAt = Date.now(), lastMenuSig = '', pendingStatus = false;
  var allowed = ['pet-open','pet-close','pet-mode','next','workspace-memory','workspace-home','update-check','update-apply','quit'];
  function callPage(method, args){
    web.evaluateJavaScriptCompletionHandler('window.WordPaperMenu && window.WordPaperMenu.' + method + '(' + (args || []).map(function(arg){return JSON.stringify(arg);}).join(',') + ')', function(){});
  }
  function markLocal(req){req.setValueForHTTPHeaderField('1','X-WordPaper-Local');}
  function decode(data){
    try {return JSON.parse($.NSString.alloc.initWithDataEncoding(data,$.NSUTF8StringEncoding).js);}catch(e){return null;}
  }
  function post(cmd){
    var req = $.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString('http://127.0.0.1:' + PORT + '/menu.php?cmd=' + cmd));
    req.setHTTPMethod('POST');markLocal(req);req.setTimeoutInterval(100);
    $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(req,$.NSOperationQueue.mainQueue,function(resp,data,err){
      var result=decode(data) || {ok:false,error:'连接暂不可用，请重试'};
      callPage('complete',[cmd,result]);rebuildMenu(true);
      if (result.ok && (cmd==='workspace-memory' || cmd==='workspace-home')) popover.performClose($());
    });
  }
  function showMenu(){
    rebuildMenu(true);callPage('open');
    popover.showRelativeToRectOfViewPreferredEdge(btn.bounds,btn,$.NSMinYEdge);
    $.NSApplication.sharedApplication.activateIgnoringOtherApps(true);
    web.window.makeKeyWindow;
  }
  ObjC.registerSubclass({name:'DWMenuBarTarget',superclass:'NSObject',methods:{
    'toggle:':{types:['void',['id']],implementation:function(){
      if(popover.shown)popover.performClose($());else showMenu();
    }},
    'popoverDidClose:':{types:['void',['id']],implementation:function(){callPage('close');}},
    'userContentController:didReceiveScriptMessage:':{types:['void',['id','id']],implementation:function(controller,message){
      // Only this local main frame can invoke the native command allowlist.
      if(!message.frameInfo.isMainFrame || String(web.URL.absoluteString.js)!==pageURL)return;
      var payload=ObjC.deepUnwrap(message.body);
      if(!payload || typeof payload!=='object')return;
      if(payload.type==='ready'){rebuildMenu(true);return;}
      if(payload.type==='close'){popover.performClose($());return;}
      if(payload.type==='resize'){
        var height=Number(payload.height);
        if(!isFinite(height))return;
        var screen=btn.window.screen.visibleFrame;
        popover.setContentSize($.NSMakeSize(304,Math.max(240,Math.min(Math.ceil(height),screen.size.height-30,620))));
        return;
      }
      if(payload.type==='command' && allowed.indexOf(payload.cmd)>=0){
        if(payload.cmd==='quit'){
          popover.performClose($());
          $.NSStatusBar.systemStatusBar.removeStatusItem(item);
        }
        post(payload.cmd);
      }
    }}
  }});
  var target=$.DWMenuBarTarget.alloc.init;
  var conf=$.WKWebViewConfiguration.alloc.init;
  conf.mediaTypesRequiringUserActionForPlayback=0;
  conf.userContentController.addScriptMessageHandlerName(target,'wordpaperMenu');
  web=$.WKWebView.alloc.initWithFrameConfiguration($.NSMakeRect(0,0,304,430),conf);
  web.setAutoresizingMask($.NSViewWidthSizable | $.NSViewHeightSizable);
  var viewController=$.NSViewController.alloc.init;
  viewController.view=web;
  popover=$.NSPopover.alloc.init;
  popover.contentViewController=viewController;
  popover.contentSize=$.NSMakeSize(304,430);
  popover.behavior=$.NSPopoverBehaviorTransient;
  popover.animates=false;popover.delegate=target;
  btn.target=target;btn.action='toggle:';
  web.loadRequest($.NSURLRequest.requestWithURL($.NSURL.URLWithString(pageURL)));
  function rebuildMenu(force){
    if(pendingStatus)return;pendingStatus=true;
    var req=$.NSMutableURLRequest.alloc.initWithURL($.NSURL.URLWithString('http://127.0.0.1:' + PORT + '/menu-status.json'));
    markLocal(req);req.setTimeoutInterval(4);
    $.NSURLConnection.sendAsynchronousRequestQueueCompletionHandler(req,$.NSOperationQueue.mainQueue,function(resp,data,err){
      pendingStatus=false;var st=decode(data);
      if(OWNER && st && st.ownerPid && String(st.ownerPid)!==OWNER){selfDestruct();return;}
      // An HTTP error or bridged nil NSData must not renew the owner heartbeat.
      if(!st || !st.ok || !st.ownerPid)return;
      lastGoodAt=Date.now();
      var sig=JSON.stringify(st);
      if(!force && sig===lastMenuSig)return;
      lastMenuSig=sig;
      popover.appearance=$.NSAppearance.appearanceNamed(st.dark?$.NSAppearanceNameDarkAqua:$.NSAppearanceNameAqua);
      callPage('status',[st]);
    });
  }
  function selfDestruct(){
    try{popover.performClose($());$.NSStatusBar.systemStatusBar.removeStatusItem(item);}catch(e){}
    $.exit(0);
  }
  rebuildMenu(true);
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(3,true,function(){rebuildMenu(false);});
  // Keep the orphan cleanup independent of WebKit and HTTP callbacks. No writes
  // to a potentially dead parent's stderr pipe (startMenuBar uses stdio ignore).
  $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(5,true,function(){
    if((OWNER && OWNER_PPID!==OWNER) || Date.now()-lastGoodAt>15000)selfDestruct();
  });
  // AppKit's event loop is required for popover input and WebKit audio/rAF.
  $.NSApplication.sharedApplication.run;
}
`;
}

const READ_WALLPAPER_JXA = `ObjC.import('AppKit');
ObjC.unwrap($.NSWorkspace.sharedWorkspace.desktopImageURLForScreen($.NSScreen.mainScreen).path) || '';
`;
/* One import of our stable slot. Never points this call at the extension
 * cache: that is the call which stores another 你的照片 card. */
const SET_WALLPAPER_JXA = `ObjC.import('AppKit');
(function () {
  const targetPath = ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey('WP_TARGET')) || '';
  if (targetPath.includes('/com.apple.wallpaper.extension.image/') || targetPath.includes('/com.apple.wallpaper.caches/')) {
    throw new Error('refusing to import a wallpaper cache file');
  }
  if (!$.NSFileManager.defaultManager.fileExistsAtPath(targetPath)) throw new Error('missing wallpaper file');
  const target = $.NSURL.fileURLWithPath(targetPath);
  const workspace = $.NSWorkspace.sharedWorkspace;
  const screens = $.NSScreen.screens;
  for (let i = 0; i < screens.count; i++) {
    const error = Ref();
    if (!workspace.setDesktopImageURLForScreenOptionsError(target, screens.objectAtIndex(i), $({}), error)) {
      throw new Error(error[0] ? ObjC.unwrap(error[0].localizedDescription) : 'could not set desktop image');
    }
  }
  return ObjC.unwrap(workspace.desktopImageURLForScreen($.NSScreen.mainScreen).path) || '';
})();
`;

const OCR_JXA = `
ObjC.import('Vision'); ObjC.import('Quartz');
function run(argv){
  var path = argv[0];
  var url = $.NSURL.fileURLWithPath(path);
  var img = $.CIImage.imageWithContentsOfURL(url);
  if (!img) return '';
  var req = $.VNRecognizeTextRequest.alloc.init;
  req.recognitionLevel = $.VNRequestTextRecognitionLevelAccurate;
  req.recognitionLanguages = ['en-US','zh-Hans'];
  var handler = $.VNImageRequestHandler.alloc.initWithCIImageOptions(img, $());
  var ok = handler.performRequestsError([req], $());
  var out = [];
  var results = req.results;
  if (results){
    for (var i=0;i<results.count;i++){
      var obs = results.objectAtIndex(i);
      var cand = obs.topCandidates(1);
      if (cand && cand.count>0) out.push(ObjC.unwrap(cand.objectAtIndex(0).string));
    }
  }
  return out.join('\\n');
}`;

module.exports = {
  FLAG_CTRL,
  FLAG_OPT,
  FLAG_SHIFT,
  FLAG_CMD,
  buildLiveWallpaperJXA,
  buildDesktopLiveWallpaperJXA: buildLiveWallpaperJXA,
  buildHotkeyJXA,
  buildMenuBarJXA,
  buildMenubarJXA: buildMenuBarJXA,
  READ_WALLPAPER_JXA,
  SET_WALLPAPER_JXA,
  OCR_JXA,
};
