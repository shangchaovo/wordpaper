#!/usr/bin/env python3
"""Isolated browser regression for composed theme transitions and interruption."""
import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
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
      motionSyncCalls.push({
        url,
        method,
        at: performance.now(),
        duringSnapshot: document.documentElement.classList.contains('theme-snapshot'),
        theme: document.documentElement.dataset.uiTheme,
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
                mid_sync = page.evaluate("motionSyncCalls.filter(c => c.duringSnapshot)")
                assert mid_sync == [], f'companion/live-desktop/state sync fired mid-transition: {mid_sync}'
                wait_js("() => ['pet-sync.php', 'desktop-live-podcast.php', 'desktop-live-canvas.php', '/api/state/settings'].every(p => motionSyncCalls.some(c => c.url.includes(p) && !c.duringSnapshot))")
                assert not page.evaluate("document.getAnimations().some(a => ['wp-drop','wp-rise','wp-card-enter'].includes(a.animationName) && a.playState === 'running')"), 'theme switch must not replay page entrances'
                print('PASS composed dissolve (0.22s) has 0 lagging transitions, 0 post-settle color jumps, and 0 mid-transition companion/wallpaper syncs', flush=True)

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
                assert page.evaluate("motionSyncCalls.filter(c => c.duringSnapshot)") == []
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
                assert page.evaluate("motionSyncCalls.filter(c => c.duringSnapshot)") == []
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
                browser.close()
        finally:
            server.terminate()
            try:
                server.wait(timeout=8)
            except subprocess.TimeoutExpired:
                server.kill(); server.wait()
