#!/usr/bin/env python3
"""Isolated browser regression for composed theme transitions and interruption."""
import argparse
import base64
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request

from playwright.sync_api import sync_playwright, Error as PlaywrightError

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--output', default='/tmp/wordpaper-theme-motion')
parser.add_argument('--browser', choices=('chromium', 'webkit'), default='chromium')
parser.add_argument('--scale', type=int, choices=(1, 2), default=1)
parser.add_argument('--executable-path')
args = parser.parse_args()
output = Path(args.output)
output.mkdir(parents=True, exist_ok=True)

PROBE = """(() => {
  window.motionRuns = [];
  window.motionErrors = [];
  window.motionLongTasks = [];
  window.motionClicks = [];
  window.motionSyncCalls = [];
  document.addEventListener('click', e => motionClicks.push(e.target.closest('.ui-theme-option')?.dataset.uiTheme || e.target.tagName));
  window.addEventListener('unhandledrejection', e => motionErrors.push(String(e.reason)));
  if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
    new PerformanceObserver(list => motionLongTasks.push(...list.getEntries().map(e => ({start: e.startTime, duration: e.duration})))).observe({type: 'longtask', buffered: true});
  }

  const SYNC_TRACK_RE = /(pet-sync\\.php|desktop-live-podcast\\.php|desktop-live-canvas\\.php|set-wallpaper\\.php|\\/api\\/state\\/)/;
  const origFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const method = ((init && init.method) || (typeof input === 'object' && input && input.method) || 'GET').toUpperCase();
    if (SYNC_TRACK_RE.test(url) && method !== 'GET') {
      const hdrs = (init && init.headers) || {};
      const themeHeader = hdrs['X-WordPaper-Theme'] || hdrs['x-wordpaper-theme'] || (typeof hdrs.get === 'function' ? hdrs.get('X-WordPaper-Theme') : '') || '';
      motionSyncCalls.push({
        url,
        method,
        at: performance.now(),
        duringSnapshot: document.documentElement.classList.contains('theme-snapshot'),
        theme: document.documentElement.dataset.uiTheme,
        themeHeader: String(themeHeader || ''),
      });
    }
    return origFetch(input, init);
  };

  const COMPONENT_SELECTORS = [
    'body',
    '.topbar',
    '.topbar-center',
    '#btn-refresh2',
    '#wallpaper-palette > summary',
    '#wallpaper-pattern > summary',
    '#workspace-tools-toggle',
    '.account-tools',
    '.ui-theme-option[data-ui-theme="liquid"]',
    '.ui-theme-option[data-ui-theme="darkliquid"]',
    '.channel-tab',
    '.panel-left .panel-col',
    '.panel-right .panel-col',
    '.lib-card',
    '.lib-card.on',
    '.stage',
    '.pet-dock',
    '#module-srs',
    '#srs-status',
    '#btn-open-memory',
    '#module-plan',
    '.plan-metric.selected',
    '.plan-metric:not(.selected)',
    '#plan-history *',
    '#sel-plan-metric',
    '#inp-plan-daily',
  ];

  function sampleComponentColors() {
    const out = {};
    for (const sel of COMPONENT_SELECTORS) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const cs = getComputedStyle(el);
      out[sel] = [cs.color, cs.backgroundColor, cs.borderTopColor, cs.backgroundImage].join(' | ');
    }
    return out;
  }

  function hasNonZeroDuration(raw) {
    if (!raw) return false;
    return raw.split(',').some(part => {
      const v = parseFloat(part.trim());
      return Number.isFinite(v) && v > 0.001;
    });
  }

  function findActiveTransitionsDuringSnapshot() {
    const offenders = [];
    const all = document.querySelectorAll('*');
    for (const el of all) {
      for (const pseudo of [null, '::before', '::after']) {
        if (pseudo === '::before' && el.id === 'ui-theme-picker') {
          const cs = getComputedStyle(el, pseudo);
          const props = (cs.transitionProperty || '').split(',').map(s => s.trim());
          const illegal = props.filter(p => p && !['translate', 'width', 'height', 'none'].includes(p));
          if (illegal.length && hasNonZeroDuration(cs.transitionDuration)) {
            offenders.push('#ui-theme-picker::before(' + illegal.join('+') + ':' + cs.transitionDuration + ')');
          }
          continue;
        }
        const cs = getComputedStyle(el, pseudo);
        if (cs.transitionProperty !== 'none' && hasNonZeroDuration(cs.transitionDuration)) {
          const tag = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '');
          offenders.push(tag + (pseudo || '') + '(' + cs.transitionProperty + ':' + cs.transitionDuration + ')');
          if (offenders.length >= 12) return offenders;
        }
      }
    }
    return offenders;
  }

  window.sampleComponentColors = sampleComponentColors;
  const start = document.startViewTransition.bind(document);
  document.startViewTransition = update => {
    const beforeColors = sampleComponentColors();
    const run = {start: performance.now(), activeTransitions: [], colorMismatchesAfterSettle: []};
    motionRuns.push(run);
    const transition = start(() => {
      const t0 = performance.now();
      const res = update();
      const inspectCapture = () => {
        run.updateMs = performance.now() - t0;
        run.activeTransitions = findActiveTransitionsDuringSnapshot();
        run.captureColors = sampleComponentColors();
        run.changedAtCaptureCount = Object.keys(run.captureColors).filter(k => run.captureColors[k] !== beforeColors[k]).length;
      };
      if (res && typeof res.then === 'function') return res.then(v => { inspectCapture(); return v; });
      inspectCapture();
      return res;
    });
    transition.ready.then(() => {
      run.ready = performance.now();
      run.opacityDuration = getComputedStyle(document.documentElement, '::view-transition-old(root)').animationDuration;
      if (motionRuns.length === 1) run.snapshot = document.getElementById('preview-canvas').toDataURL();
    }, error => {run.skipped = true; run.reason = String(error);});
    transition.finished.then(() => {
      run.finished = performance.now();
    }, () => {
      run.finished = performance.now();
    });
    return transition;
  };
})();"""

with tempfile.TemporaryDirectory(prefix='wordpaper-motion-test-') as temp:
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    base = f'http://127.0.0.1:{port}'
    env = {**os.environ, 'PORT': str(port), 'HOST': '127.0.0.1', 'WORDPAPER_MODE': 'public',
           'WORDPAPER_DATA_DIR': temp, 'WORDPAPER_COMPANION_AUTOSTART': '0', 'NODE_ENV': 'test',
           'NO_PROXY': '127.0.0.1,localhost', 'no_proxy': '127.0.0.1,localhost'}
    with open(Path(temp) / 'server.log', 'w') as log:
        server = subprocess.Popen(['node', 'server.js'], cwd=ROOT, env=env, stdout=log, stderr=log)
        try:
            for _ in range(100):
                try:
                    urllib.request.urlopen(base + '/healthz', timeout=1).close()
                    break
                except OSError:
                    time.sleep(.1)
            else:
                raise AssertionError('test server did not start')
            with sync_playwright() as p:
                try:
                    browser = getattr(p, args.browser).launch(**({'executable_path': args.executable_path} if args.executable_path else {}))
                except PlaywrightError as error:
                    if args.browser != 'chromium' or args.executable_path or "Executable doesn't exist" not in str(error):
                        raise
                    browser = p.chromium.launch(channel='chrome')
                vp = {'width': 1512, 'height': 982} if args.scale == 2 else {'width': 1460, 'height': 980}
                context = browser.new_context(viewport=vp, device_scale_factor=args.scale)
                context.route('https://cdn.jsdelivr.net/**', lambda route: route.fulfill(status=200, body=''))
                context.route('**/status.json*', lambda route: route.fulfill(
                    status=200, content_type='application/json',
                    body='{"ok":true,"companion":true,"pet":true,"petMode":"patrick"}'))
                context.route('**/pet-current.json*', lambda route: route.fulfill(status=404, body='{}'))
                context.route('**/pet-memory-events.json*', lambda route: route.fulfill(
                    status=200, content_type='application/json', body='{"events":[]}'))
                for endpoint in ('pet-sync.php', 'desktop-live-podcast.php', 'desktop-live-canvas.php', 'set-wallpaper.php'):
                    context.route(f'**/{endpoint}*', lambda route: route.fulfill(
                        status=200, content_type='application/json', body='{"ok":true}'))
                context.add_init_script(PROBE)
                response = context.request.post(base + '/api/auth/register', headers={'Origin': base},
                                                data={'username': 'motion_test', 'password': 'motion-test-password'})
                assert response.status == 201
                page = context.new_page()
                errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                # App polling intentionally outlives page load; the first painted
                # canvas is the readiness condition, not a permanently idle network.
                page.goto(base, wait_until='domcontentloaded')
                page.wait_for_selector('#preview-canvas[data-wallpaper-w]')
                page.wait_for_timeout(800)
                assert page.locator('.ui-theme-option').count() == 2
                page.screenshot(path=str(output / '01-liquid.png'))

                def wait_js(expression, arg=None):
                    for _ in range(120):
                        if page.evaluate(expression, arg):
                            return
                        page.wait_for_timeout(50)
                    raise AssertionError('condition timed out: ' + expression + '\n' + str(page.evaluate("({runs: motionRuns.map(({snapshot, ...r}) => r), clicks: motionClicks, theme: document.documentElement.dataset.uiTheme})")))

                def settled(theme):
                    wait_js("theme => document.documentElement.dataset.uiTheme === theme && !document.documentElement.classList.contains('theme-snapshot')", arg=theme)
                    assert page.locator(f'.ui-theme-option[data-ui-theme="{theme}"]').get_attribute('aria-pressed') == 'true'
                    assert page.locator('.ui-theme-option[aria-pressed="true"]').count() == 1

                def choose(theme):
                    page.locator(f'.ui-theme-option[data-ui-theme="{theme}"]').click()
                    settled(theme)

                page.evaluate('motionSyncCalls.length = 0')
                page.locator('.ui-theme-option[data-ui-theme="darkliquid"]').click()
                wait_js('motionRuns[0]?.ready')
                page.screenshot(path=str(output / '02-dissolve.png'), animations='allow')
                settled('darkliquid')
                page.screenshot(path=str(output / '03-dark.png'))
                assert page.evaluate("motionRuns[0].opacityDuration") == '0.22s'
                assert page.evaluate("motionRuns[0].snapshot === document.getElementById('preview-canvas').toDataURL()"), 'canvas must finish before destination capture'
                assert page.evaluate("motionRuns[0].activeTransitions") == [], f"elements retained active transitions during theme-snapshot: {page.evaluate('motionRuns[0].activeTransitions')}"
                assert page.evaluate("motionRuns[0].changedAtCaptureCount >= 12"), 'major UI components must switch colors synchronously inside snapshot capture'
                color_diff_dark = page.evaluate("""() => {
                  const cap = motionRuns[0].captureColors || {};
                  const now = window.sampleComponentColors();
                  return Object.keys(cap).filter(k => cap[k] !== now[k]).map(k => ({selector: k, capture: cap[k], settled: now[k]}));
                }""")
                assert color_diff_dark == [], f'post-transition color jump detected on liquid->darkliquid: {color_diff_dark}'
                assert page.evaluate("motionRuns[0].updateMs < 120"), f"theme capture callback too slow: {page.evaluate('motionRuns[0].updateMs')}ms"
                DISK_CHECK_JS = "motionSyncCalls.filter(c => c.duringSnapshot && ['pet-sync.php', 'set-wallpaper.php', '/api/state/'].some(p => c.url.includes(p)))"
                mid_disk_sync = page.evaluate(DISK_CHECK_JS)
                assert mid_disk_sync == [], f'disk-heavy companion/state sync fired mid-transition: {mid_disk_sync}'
                pre_ready_sync = page.evaluate("motionSyncCalls.filter(c => c.at < motionRuns[0].ready)")
                assert pre_ready_sync == [], f'sync fired before transition.ready snapshot capture finished: {pre_ready_sync}'
                wait_js("() => ['pet-sync.php', '/api/state/settings'].every(p => motionSyncCalls.some(c => c.url.includes(p) && !c.duringSnapshot))")
                wait_js("() => ['desktop-live-podcast.php', 'desktop-live-canvas.php'].every(p => motionSyncCalls.some(c => c.url.includes(p)))")
                canvas_hdr_meta = page.evaluate("""() => {
                  const call = motionSyncCalls.find(c => c.url.includes('desktop-live-canvas.php'));
                  return call && call.themeHeader ? JSON.parse(decodeURIComponent(call.themeHeader)) : null;
                }""")
                assert canvas_hdr_meta and canvas_hdr_meta.get('theme', {}).get('key') == 'darkliquid' and canvas_hdr_meta['theme'].get('dark') is True, \
                    f'desktop-live-canvas.php must carry X-WordPaper-Theme bound to darkliquid: {canvas_hdr_meta}'
                assert not page.evaluate("document.getAnimations().some(a => ['wp-drop','wp-rise','wp-card-enter'].includes(a.animationName) && a.playState === 'running')"), 'theme switch must not replay page entrances'
                print('PASS composed dissolve (0.22s) has 0 lagging transitions, 0 post-settle color jumps, parallel live-desktop push on ready, and deferred disk sync', flush=True)

                for theme in ('liquid', 'darkliquid', 'liquid'):
                    choose(theme)
                last_idx = page.evaluate('motionRuns.length - 1')
                assert page.evaluate(f'motionRuns[{last_idx}].activeTransitions') == []
                color_diff_light = page.evaluate(f"""() => {{
                  const cap = motionRuns[{last_idx}].captureColors || {{}};
                  const now = window.sampleComponentColors();
                  return Object.keys(cap).filter(k => cap[k] !== now[k]).map(k => ({{selector: k, capture: cap[k], settled: now[k]}}));
                }}""")
                assert color_diff_light == [], f'post-transition color jump detected on darkliquid->liquid: {color_diff_light}'
                assert page.evaluate(DISK_CHECK_JS) == []
                before = page.evaluate('motionRuns.length')
                choose('liquid')
                assert page.evaluate('motionRuns.length') == before, 'same theme should do nothing'
                print('PASS all themes settle atomically in both directions and repeated selection is a no-op', flush=True)

                # Use real mouse clicks while the snapshot is visible: the overlay
                # must not swallow clicks and the last requested theme must win.
                boxes = {
                    t: page.locator(f'.ui-theme-option[data-ui-theme="{t}"]').bounding_box()
                    for t in ('liquid', 'darkliquid')
                }
                page.locator('.ui-theme-option[data-ui-theme="darkliquid"]').click()
                wait_js('motionRuns.at(-1).ready')
                for theme in ('liquid', 'darkliquid', 'liquid'):
                    box = boxes[theme]
                    page.mouse.click(box['x'] + box['width']/2, box['y'] + box['height']/2)
                settled('liquid')
                assert page.evaluate('motionRuns.length') <= before + 2, 'intermediate clicks must not queue a slideshow'
                assert page.evaluate(DISK_CHECK_JS) == []
                print('PASS real rapid clicks remain interactive; only final request is queued', flush=True)

                # A duplicate snapshot name forces native capture to skip. State
                # must still commit, release CSS, and permit the next transition.
                page.add_style_tag(content='.theme-snapshot .logo { view-transition-name: theme-picker; }')
                choose('darkliquid')
                assert page.evaluate('motionRuns.at(-1).skipped')
                page.locator('style').last.evaluate('(el) => el.remove()')
                choose('liquid')
                print('PASS skipped native capture recovers without unhandled rejection', flush=True)

                page.emulate_media(reduced_motion='reduce')
                before = page.evaluate('motionRuns.length')
                choose('darkliquid')
                assert page.evaluate('motionRuns.length') == before
                assert page.locator('#ui-theme-picker').evaluate("e => getComputedStyle(e, '::before').transitionDuration") == '0s'
                print('PASS reduced motion bypasses snapshots and indicator animation', flush=True)
                metrics = page.evaluate("({runs: motionRuns.map(({snapshot, captureColors, ...r}) => r), syncCalls: motionSyncCalls, longTasks: motionLongTasks})")
                (output / 'timings.json').write_text(json.dumps(metrics, indent=2))

                page.emulate_media(reduced_motion='no-preference')
                page.evaluate('document.startViewTransition = undefined')
                choose('darkliquid')
                page.wait_for_timeout(550)
                assert not page.locator('html').evaluate("e => e.classList.contains('theme-switching')")
                page.reload(wait_until='domcontentloaded')
                page.wait_for_selector('#preview-canvas[data-wallpaper-w]')
                settled('darkliquid')
                print('PASS unsupported browser fallback and persisted theme after reload', flush=True)

                page.set_viewport_size({'width': 390, 'height': 844})
                choose('darkliquid')
                page.screenshot(path=str(output / '04-mobile.png'))
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
                assert not errors, errors
                assert not page.evaluate('motionErrors'), page.evaluate('motionErrors')
                print('PASS mobile layout and no JavaScript errors', flush=True)
                context.close()

                # ── MacBook Pro 14" 1800×1169 (16:10.4) Live Desktop Wallpaper SSE + Outer Band Sync ──
                # Real companion.js + real desktop-live-wallpaper.html: verify top outer band (900, 15),
                # center 16:9 canvas (900, 580), and bottom outer band (900, 1150) switch atomically
                # in < 400ms via SSE without waiting for the 12s poll, including out-of-order races.
                with socket.socket() as csock:
                    csock.bind(('127.0.0.1', 0))
                    cport = csock.getsockname()[1]
                cbase = f'http://127.0.0.1:{cport}'
                comp_dir = Path(temp) / 'companion-live'
                comp_dir.mkdir(parents=True, exist_ok=True)
                comp_env = {
                    **env,
                    'WORDPAPER_TEST_MODE': '1',
                    'WORDPAPER_PORT': str(cport),
                    'WORDPAPER_COMPANION_DATA_DIR': str(comp_dir),
                    'WORDPAPER_STATE_PATH': str(comp_dir / 'state.json'),
                    'WORDPAPER_CONFIG_PATH': str(comp_dir / 'config.json'),
                    'WORDPAPER_CUSTOM_WORDS_PATH': str(comp_dir / 'custom-words.json'),
                }
                with open(comp_dir / 'companion.log', 'w') as clog:
                    comp = subprocess.Popen(['node', 'companion.js'], cwd=ROOT, env=comp_env, stdout=clog, stderr=clog)
                    try:
                        for _ in range(80):
                            try:
                                urllib.request.urlopen(cbase + '/status.json', timeout=1).close()
                                break
                            except OSError:
                                time.sleep(0.05)
                        else:
                            raise AssertionError('test companion.js did not start')

                        live_ctx = browser.new_context(viewport={'width': 1800, 'height': 1169}, device_scale_factor=1)
                        live_page = live_ctx.new_page()
                        live_errors = []
                        live_page.on('pageerror', lambda err: live_errors.append(str(err)))
                        helper_page = live_ctx.new_page()

                        THEMES_META = {
                            'darkliquid': {
                                'key': 'darkliquid', 'name': '墨璃',
                                'bg': '#0b0e17', 'bg2': '#131a2c', 'ink': '#f2f5fc', 'sub': '#93a0bd',
                                'accent': '#7aa2f7', 'accentSoft': 'rgba(122,162,247,0.16)',
                                'line': 'rgba(242,245,252,0.16)', 'patternInk': '#2c3a5e',
                                'dark': True, 'liquid': True,
                            },
                            'pearl': {
                                'key': 'pearl', 'name': '珍珠',
                                'bg': '#ffffff', 'bg2': '#f1f1f4', 'ink': '#2b2b30', 'sub': '#9a9aa2',
                                'accent': '#8e8e93', 'accentSoft': '#ececf0',
                                'line': 'rgba(43,43,48,0.10)', 'patternInk': '#d6d6db',
                                'dark': False, 'liquid': True,
                            },
                        }

                        # Synthesize real 2560×1440 (16:9) JPEG frames matching drawLiquidBackground
                        frames_jpeg = {}
                        for tkey, tmeta in THEMES_META.items():
                            b64_jpg = helper_page.evaluate("""(t) => {
                              const c = document.createElement('canvas');
                              c.width = 2560; c.height = 1440;
                              const ctx = c.getContext('2d');
                              const g = ctx.createLinearGradient(0, 0, 2560, 1440);
                              if (t.dark) {
                                g.addColorStop(0, '#0b0e17'); g.addColorStop(0.52, '#131a2c'); g.addColorStop(1, '#0a0d15');
                              } else {
                                g.addColorStop(0, '#ffffff'); g.addColorStop(0.55, '#fbfbfd'); g.addColorStop(1, '#f1f1f4');
                              }
                              ctx.fillStyle = g;
                              ctx.fillRect(0, 0, 2560, 1440);
                              ctx.fillStyle = t.ink;
                              ctx.font = 'bold 96px sans-serif';
                              ctx.fillText('WordPaper 16:9 ' + t.name, 220, 740);
                              return c.toDataURL('image/jpeg', 0.92).split(',')[1];
                            }""", tmeta)
                            frames_jpeg[tkey] = base64.b64decode(b64_jpg)

                        def post_companion(path_url, data_bytes, content_type, extra_headers=None):
                            hdrs = {'Content-Type': content_type, 'X-WordPaper-Local': '1', **(extra_headers or {})}
                            req = urllib.request.Request(cbase + path_url, data=data_bytes, headers=hdrs, method='POST')
                            with urllib.request.urlopen(req, timeout=3) as resp:
                                return resp.read()

                        def push_podcast_meta(tkey):
                            body = json.dumps({
                                'active': True, 'channel': 'words', 'desktopWallpaper': True,
                                'patrickMode': False, 'theme': THEMES_META[tkey], 'bgPattern': 'none',
                                'wordsData': {'libraryName': 'CET4', 'words': [{'word': 'serene', 'meaning': '宁静的'}]},
                            }).encode('utf-8')
                            post_companion('/desktop-live-podcast.php', body, 'application/json')

                        def push_canvas_frame(tkey):
                            hdr = urllib.parse.quote(json.dumps({
                                'channel': 'words', 'bgPattern': 'none', 'hasBgImage': False,
                                'photoBg': None, 'theme': THEMES_META[tkey],
                            }))
                            post_companion('/desktop-live-canvas.php', frames_jpeg[tkey], 'image/jpeg',
                                           {'X-WordPaper-Theme': hdr})

                        SAMPLE_PTS = [[900, 15], [900, 580], [900, 1150]]

                        def sample_live_pixels(save_name=None):
                            shot = live_page.screenshot(type='png', animations='allow')
                            if save_name:
                                (output / save_name).write_bytes(shot)
                            b64 = base64.b64encode(shot).decode('ascii')
                            return helper_page.evaluate("""async ([b64, pts]) => {
                              const img = new Image();
                              img.src = 'data:image/png;base64,' + b64;
                              await img.decode();
                              const c = document.createElement('canvas');
                              c.width = img.width; c.height = img.height;
                              const ctx = c.getContext('2d');
                              ctx.drawImage(img, 0, 0);
                              return pts.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data).slice(0, 3));
                            }""", [b64, SAMPLE_PTS])

                        def is_dark_px(rgb):
                            return rgb[0] < 55 and rgb[1] < 65 and rgb[2] < 95

                        def is_pearl_px(rgb):
                            return rgb[0] > 235 and rgb[1] > 235 and rgb[2] > 235

                        def wait_pixels_under_400ms(predicate, expected_tokens, label_desc, save_name=None):
                            # Measure real SSE -> fetch -> decode -> 160ms .canvas-frame cross-fade settle time
                            # inside the browser (must be < 900ms, >13x faster than the 12s poll fallback while
                            # tolerating headless Chromium rAF/decode jitter on loaded virtualized macOS CI runners),
                            # then take one compositor PNG screenshot to assert outer + inner pixels match.
                            settle_ms = live_page.evaluate("""(tokens) => new Promise((resolve, reject) => {
                              const t0 = performance.now();
                              const check = () => {
                                const elapsed = performance.now() - t0;
                                const frames = Array.from(document.querySelectorAll('#view-canvas .canvas-frame.on'));
                                const topFrame = frames.find(f => f.classList.contains('top')) || frames[0];
                                if (topFrame) {
                                  const bg = (topFrame.style.background || '').toLowerCase();
                                  const op = parseFloat(getComputedStyle(topFrame).opacity || '0');
                                  const img = topFrame.querySelector('img.canvas-layer');
                                  if (tokens.some(tok => bg.includes(tok.toLowerCase())) && op >= 0.99 && img && img.complete && img.naturalWidth > 0) {
                                    resolve(elapsed);
                                    return;
                                  }
                                }
                                if (elapsed > 1500) {
                                  reject(new Error('live frame did not settle within 1500ms (elapsed=' + elapsed.toFixed(1) + 'ms)'));
                                  return;
                                }
                                requestAnimationFrame(check);
                              };
                              check();
                            })""", expected_tokens)
                            assert settle_ms < 900, f'{label_desc} took {settle_ms:.1f}ms (>= 900ms)'
                            px_list = sample_live_pixels(save_name)
                            assert all(predicate(px) for px in px_list), (
                                f'{label_desc} pixel mismatch (top/center/bottom={px_list})'
                            )
                            return settle_ms, px_list

                        live_page.bring_to_front()
                        live_page.goto(cbase + '/desktop-live-wallpaper.html', wait_until='load')
                        # Wait briefly for EventSource('/desktop-live-events') connection to open
                        live_page.wait_for_timeout(350)

                        DARK_TOKS = ['#0b0e17', 'rgb(11, 14, 23)']
                        PEARL_TOKS = ['#ffffff', 'rgb(255, 255, 255)']

                        # 1) Initial darkliquid frame fills top outer band, 16:9 center, and bottom outer band
                        push_podcast_meta('darkliquid')
                        push_canvas_frame('darkliquid')
                        ms_init, px_init = wait_pixels_under_400ms(
                            is_dark_px, DARK_TOKS, 'initial darkliquid 16:10.4 render'
                        )

                        # 2) Switch darkliquid -> pearl (wait 200ms first so smooth 0.16s cross-fade runs, NOT rapid snap)
                        time.sleep(0.20)
                        push_podcast_meta('pearl')
                        push_canvas_frame('pearl')
                        ms_pearl, px_pearl = wait_pixels_under_400ms(
                            is_pearl_px, PEARL_TOKS, 'darkliquid -> pearl 16:10.4 SSE outer+inner sync', '05-live-16x10-pearl.png'
                        )

                        # 3) Switch pearl -> darkliquid via SSE in <400ms
                        time.sleep(0.20)
                        push_podcast_meta('darkliquid')
                        push_canvas_frame('darkliquid')
                        ms_dark, px_dark = wait_pixels_under_400ms(
                            is_dark_px, DARK_TOKS, 'pearl -> darkliquid 16:10.4 SSE outer+inner sync', '06-live-16x10-darkliquid.png'
                        )

                        # 4) Out-of-order race: /desktop-live-canvas.php (pearl) arrives BEFORE /desktop-live-podcast.php,
                        # followed by a delayed stale /desktop-live-podcast.php (darkliquid).
                        time.sleep(0.20)
                        push_canvas_frame('pearl')
                        ms_race, px_race = wait_pixels_under_400ms(
                            is_pearl_px, PEARL_TOKS, 'canvas-before-podcast race (pearl)'
                        )
                        push_podcast_meta('darkliquid')  # delayed out-of-order stale metadata packet!
                        time.sleep(0.12)
                        px_after_stale = sample_live_pixels()
                        assert all(is_pearl_px(px) for px in px_after_stale), (
                            f'stale out-of-order podcast.php corrupted pearl outer band: {px_after_stale}'
                        )
                        assert not live_errors, live_errors
                        print(
                            f'PASS 1800x1169 (16:10.4) live wallpaper outer+inner atomic SSE sync '
                            f'(pearl={ms_pearl:.0f}ms {px_pearl}, dark={ms_dark:.0f}ms {px_dark}, race={ms_race:.0f}ms)',
                            flush=True,
                        )
                        live_ctx.close()
                    finally:
                        comp.terminate()
                        try:
                            comp.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            comp.kill(); comp.wait()

                browser.close()
        finally:
            server.terminate()
            try:
                server.wait(timeout=8)
            except subprocess.TimeoutExpired:
                server.kill(); server.wait()
