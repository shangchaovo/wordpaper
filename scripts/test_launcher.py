#!/usr/bin/env python3
"""Isolated launcher: native registration/readiness, reuse, and update restart."""
from contextlib import ExitStack
import http.server
import importlib.util
import json
import os
from pathlib import Path
import shutil
import shlex
import signal
import socket
import subprocess
import tempfile
import threading
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('package_app', ROOT / 'scripts/package_app.py')
package = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package)

def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]

def recently_closed_port():
    with socket.socket() as server:
        server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        server.bind(('127.0.0.1', 0)); server.listen()
        addr = server.getsockname()
        with socket.create_connection(addr) as client:
            peer, _ = server.accept()
            peer.close()  # Local active close leaves the server port in TIME_WAIT.
            assert client.recv(1) == b''
    return addr[1]

def stop_test_process(proc):
    if proc.poll() is None:
        proc.terminate()
        proc.wait(timeout=8)

def wait_for(fn, timeout=30):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        try:
            if fn(): return
        except (OSError, ValueError): pass
        time.sleep(.15)
    raise AssertionError('timed out')

with tempfile.TemporaryDirectory(prefix='wordpaper-launcher-test-') as folder, ExitStack() as resources:
    temp = Path(folder)
    app = temp / 'WordPaper.app'
    res = app / 'Contents/Resources'
    macos = app / 'Contents/MacOS'
    res.mkdir(parents=True); macos.mkdir()
    for name in package.PAYLOAD_FILES: shutil.copy2(ROOT / name, res / name)
    for name in package.PAYLOAD_DIRS: shutil.copytree(ROOT / name, res / name)
    # Registration validates the bundle executable, but this test only runs
    # launcher.sh; the fixture must never start a Cocoa window.
    (macos / 'WordPaper').write_text('#!/bin/sh\nexit 0\n')
    (macos / 'WordPaper').chmod(0o755)
    state = temp / 'state'; state.mkdir()
    logs = temp / 'logs'; logs.mkdir()
    scratch = temp / 'tmp'; scratch.mkdir()
    fakebin = temp / 'bin'; fakebin.mkdir()
    (fakebin / 'open').write_text('#!/bin/sh\necho "$@" >> "$WORDPAPER_LOG_DIR/open.log"\n')
    (fakebin / 'open').chmod(0o755)
    fake_dialog = fakebin / 'osascript'
    fake_dialog.write_text('#!/bin/sh\nprintf "%s\\n" "$WP_MSG" >> "$WORDPAPER_LOG_DIR/dialog.log"\n')
    fake_dialog.chmod(0o755)
    launcher = macos / 'launcher.sh'
    # wp_alert uses an absolute osascript path, so PATH alone cannot isolate it.
    # Replace only the dialog executable in this temporary launcher copy.
    launcher.write_text(package.LAUNCHER.replace('/usr/bin/osascript', shlex.quote(str(fake_dialog))))
    launcher.chmod(0o755)
    port = recently_closed_port()
    # lsof shows this separate IPv6-only listener as *:port, as it can for
    # interface-scoped macOS services. IPv4 loopback can use the same number.
    other = resources.enter_context(socket.socket(socket.AF_INET6, socket.SOCK_STREAM))
    other.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
    other.bind(('::', 0)); other.listen()
    comp = other.getsockname()[1]
    (state / 'port.json').write_text(json.dumps({'port': port}))
    config = temp / 'config.json'
    config.write_text(json.dumps({'autoSetWallpaper': False, 'petEnabled': False, 'hotkeyEnabled': False}))
    preload = temp / 'preload.cjs'
    preload.write_text('''
const fs=require('fs'),path=require('path');
const updater=require(path.join(process.env.WP_LAUNCH_TEST_ROOT,'lib/updater.js'));
updater.latestRelease=async()=>({version:'99.0.0'});
updater.applyUpdate=async(current,target)=>{
  const control=JSON.parse(fs.readFileSync(process.env.WP_LAUNCH_UPDATE_CONTROL,'utf8'));
  if(control.fail) throw new Error('simulated install failure');
  fs.writeFileSync(path.join(process.env.WP_LAUNCH_TEST_ROOT,'VERSION'),target);
  fs.writeFileSync(path.join(process.env.WORDPAPER_DATA_DIR,'update-pending.json'),JSON.stringify({nativeReplaced:control.nativeReplaced===true}));
};
''')
    control = temp / 'update-control.json'; control.write_text('{}')
    ready = temp / 'native-ready.json'
    env = {**os.environ, 'PATH': str(fakebin) + os.pathsep + os.environ['PATH'],
           'WORDPAPER_DATA_DIR': str(state), 'WORDPAPER_LOG_DIR': str(logs),
           'WORDPAPER_COMPANION_DATA_DIR': str(temp / 'companion'), 'WORDPAPER_CONFIG_PATH': str(config),
           'WORDPAPER_COMPANION_PORT': str(comp), 'WORDPAPER_COMPANION_AUTOSTART': '0',
           'WORDPAPER_COMPANION_SILENT': '1', 'WORDPAPER_TEST_MODE': '1', 'NODE_ENV': 'test',
           'WORDPAPER_NATIVE_UI': '1', 'WORDPAPER_NATIVE_READY_FILE': str(ready),
           'WORDPAPER_PAYLOAD_DIR': str(temp / 'isolated-payload'),
           'WP_LAUNCH_UPDATE_CONTROL': str(control),
           'TMPDIR': str(scratch), 'NODE_OPTIONS': '--require=' + str(preload), 'WP_LAUNCH_TEST_ROOT': str(res)}
    for key in ['PORT', 'WORDPAPER_WEB_ORIGIN', 'WORDPAPER_SELFTEST', 'WORDPAPER_SKIP_COMPANION', 'WORDPAPER_FORCE_DOWNLOAD']:
        env.pop(key, None)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    base = f'http://127.0.0.1:{port}'
    def health(): return json.load(opener.open(base + '/healthz', timeout=1))
    # Leave a real bundle companion without its server. The launcher should
    # reclaim that exact PID while allowing the unrelated wildcard to survive.
    old = subprocess.Popen(['node', 'companion.js'], cwd=res,
        env={**env, 'WORDPAPER_PORT': str(comp), 'WORDPAPER_WEB_ORIGIN': f'http://localhost:{port}'},
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    resources.callback(stop_test_process, old)
    def old_companion_started():
        req = urllib.request.Request(f'http://127.0.0.1:{comp}/menu-status.json', headers={'X-WordPaper-Local': '1'})
        return json.load(opener.open(req, timeout=1)).get('ownerPid') == old.pid
    wait_for(old_companion_started)
    proc = subprocess.Popen(['/bin/bash', str(launcher)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    try:
        wait_for(lambda: health()['ok'])
        wait_for(lambda: not (state / 'startup.lock').exists())
        assert proc.poll() is None, 'Launcher exited before registration completed'
        assert json.loads(ready.read_text()) == {'url': f'http://localhost:{port}', 'owned': True}
        registered = json.loads(config.read_text())
        assert registered['desktopAppPath'] == str(app.resolve()), registered
        assert registered['webOrigin'] == f'http://localhost:{port}', registered
        assert not (logs / 'open.log').exists(), 'Native startup opened a browser'
        print('PASS fresh native launcher registers the exact App and origin before readiness', flush=True)
        before = subprocess.check_output(['lsof', '-nP', f'-tiTCP:{port}', '-sTCP:LISTEN'], text=True).strip()
        companion_base = f'http://127.0.0.1:{comp}'
        def companion_status():
            request = urllib.request.Request(companion_base + '/menu-status.json', headers={'X-WordPaper-Local': '1'})
            return json.load(opener.open(request, timeout=2))
        companion_before = companion_status()['ownerPid']
        assert companion_before != old.pid and old.wait(timeout=5) is not None
        with socket.create_connection(('::1', comp), timeout=1):
            pass
        print('PASS saved TIME_WAIT port retained; stale loopback companion replaced alongside independent wildcard', flush=True)
        # Simulate a companion previously claimed by a different App/origin.
        # Reopening must update the existing process, not rely on its startup env.
        other_app = temp / 'Previous WordPaper.app'
        other_macos = other_app / 'Contents/MacOS'; other_macos.mkdir(parents=True)
        other_resources = other_app / 'Contents/Resources'; other_resources.mkdir()
        shutil.copy2(macos / 'WordPaper', other_macos / 'WordPaper')
        (other_resources / 'server.js').write_text('// registration fixture\n')
        request = urllib.request.Request(companion_base + '/desktop/register',
            data=json.dumps({'appPath': str(other_app), 'webOrigin': 'http://localhost:18126'}).encode(),
            headers={'Content-Type': 'application/json', 'X-WordPaper-Local': '1'})
        assert json.load(opener.open(request, timeout=2))['nativeNavigation'] == 1
        assert companion_status()['web'] == 'http://localhost:18126'
        ready.unlink()
        marker = state / 'update-pending.json'; marker.write_text('preserve-on-reopen')
        reopen = subprocess.run(['/bin/bash', str(launcher)], env=env, capture_output=True, timeout=15)
        assert reopen.returncode == 0, reopen.stderr
        assert proc.poll() is None
        assert json.loads((state / 'port.json').read_text())['port'] == port
        assert subprocess.check_output(['lsof', '-nP', f'-tiTCP:{port}', '-sTCP:LISTEN'], text=True).strip() == before
        assert companion_status()['ownerPid'] == companion_before
        assert json.loads(ready.read_text()) == {'url': f'http://localhost:{port}', 'owned': False}
        registered = json.loads(config.read_text())
        assert registered['desktopAppPath'] == str(app.resolve()), registered
        assert registered['webOrigin'] == f'http://localhost:{port}', registered
        assert not (logs / 'open.log').exists(), 'Native reopen opened a browser'
        assert marker.read_text() == 'preserve-on-reopen'
        marker.unlink()
        print('PASS native reopen re-registers App/origin on existing processes and preserves pending update flag', flush=True)
        ready.unlink()
        request = urllib.request.Request(base + '/api/update/apply-local', data=b'{}', headers={'X-WordPaper-Local': '1'})
        assert json.load(opener.open(request, timeout=3))['started']
        wait_for(lambda: health()['version'] == '99.0.0', timeout=35)
        wait_for(lambda: ready.exists() and not (state / 'startup.lock').exists())
        assert 'update applied: restarting service chain' in (logs / 'server.log').read_text()
        assert proc.poll() is None
        assert json.loads(ready.read_text()) == {'url': f'http://localhost:{port}', 'owned': True}
        assert json.loads(config.read_text())['desktopAppPath'] == str(app.resolve())
        print('PASS update restarts complete launcher/server/companion chain on same port', flush=True)
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGTERM)
            try: proc.wait(timeout=8)
            except subprocess.TimeoutExpired: os.killpg(proc.pid, signal.SIGKILL); proc.wait()

    # A failed install keeps the service alive; only a successful native-binary
    # update exits with the Cocoa relaunch protocol and preserves its marker.
    (res / 'VERSION').write_text(package.VERSION)
    ready.unlink(missing_ok=True)
    control.write_text(json.dumps({'fail': True}))
    def previous_service_stopped():
        with socket.socket() as probe:
            probe.settimeout(.2)
            return probe.connect_ex(('127.0.0.1', port)) != 0
    wait_for(previous_service_stopped)
    proc = subprocess.Popen(['/bin/bash', str(launcher)], env={**env, 'PORT': str(port)}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    try:
        wait_for(lambda: ready.exists() and not (state / 'startup.lock').exists())
        request = urllib.request.Request(base + '/api/update/apply-local', data=b'{}', headers={'X-WordPaper-Local': '1'})
        assert json.load(opener.open(request, timeout=3))['started']
        def update_status():
            request = urllib.request.Request(base + '/api/update/status-local', headers={'X-WordPaper-Local': '1'})
            return json.load(opener.open(request, timeout=2))
        wait_for(lambda: 'simulated install failure' in update_status().get('error', ''))
        assert proc.poll() is None and health()['ok']
        assert not (state / 'update-pending.json').exists()
        print('PASS failed update leaves native launcher/services running without a restart marker', flush=True)
        control.write_text(json.dumps({'nativeReplaced': True}))
        assert json.load(opener.open(request, timeout=3))['started']
        assert proc.wait(timeout=35) == 75, 'Native replacement must request a full App restart'
        assert json.loads((state / 'update-pending.json').read_text())['nativeReplaced'] is True
        assert 'update applied: restarting native App' in (logs / 'server.log').read_text()
        assert not (state / 'startup.lock').exists()
        assert not (logs / 'open.log').exists(), 'Launcher must let Cocoa relaunch the App'
        print('PASS successful native update exits with relaunch code 75 and preserves its marker', flush=True)
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGTERM)
            try: proc.wait(timeout=8)
            except subprocess.TimeoutExpired: os.killpg(proc.pid, signal.SIGKILL); proc.wait()

    translocated = temp / 'AppTranslocation/fixture/d/WordPaper.app/Contents'
    (translocated / 'MacOS').mkdir(parents=True)
    (translocated / 'Resources').mkdir()
    translocated_launcher = translocated / 'MacOS/launcher.sh'
    translocated_launcher.write_text(launcher.read_text())
    result = subprocess.run(['/bin/bash', str(translocated_launcher)], env=env, capture_output=True, timeout=10)
    assert result.returncode != 0
    assert b'command not found' not in result.stderr
    assert '请先把左侧的 WordPaper 拖到右边' in (logs / 'dialog.log').read_text()
    assert not (logs / 'open.log').exists(), 'Translocation error unexpectedly opened Finder'
    print('PASS DMG translocation shows its instruction without opening a random Finder folder', flush=True)

    # Exercise the raw foreign-owner path without launching any real dialog.
    # On Darwin a reusable exact bind can coexist with an IPv4 wildcard.
    # On hosts where the wildcard excludes loopback it must be protected.
    for host in ('127.0.0.1', '0.0.0.0'):
        with socket.socket() as foreign:
            foreign.bind((host, 0)); foreign.listen()
            foreign_port = foreign.getsockname()[1]
            with socket.socket() as probe:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                try:
                    probe.bind(('127.0.0.1', foreign_port)); probe.listen()
                    allows_loopback = True
                except OSError:
                    allows_loopback = False
            if host == '0.0.0.0' and allows_loopback:
                # Darwin permits these sockets to coexist. Also exercise owner
                # discovery with a failed-bind fixture and this real wildcard PID.
                owner_function = package.LAUNCHER.split('loopback_listeners() {', 1)[1].split('stop_old_bundle_chain()', 1)[0]
                script = 'pick_port() { return 1; }\nloopback_listeners() {' + owner_function + 'loopback_listeners "$1"'
                owners = subprocess.check_output(['/bin/bash', '-c', script, 'probe', str(foreign_port)], text=True)
                assert owners.split() == [str(os.getpid())]
            case = temp / ('foreign-' + host); case.mkdir()
            case_logs = case / 'logs'; case_logs.mkdir()
            case_ready = case / 'ready.json'
            case_env = {**env, 'PORT':str(free_port()), 'WORDPAPER_COMPANION_PORT':str(foreign_port),
                'WORDPAPER_DATA_DIR':str(case/'state'), 'WORDPAPER_LOG_DIR':str(case_logs),
                'WORDPAPER_NATIVE_READY_FILE':str(case_ready)}
            launched = subprocess.Popen(['/bin/bash', str(launcher)], env=case_env,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
            try:
                if allows_loopback:
                    wait_for(lambda: case_ready.exists())
                    assert launched.poll() is None
                else:
                    assert launched.wait(timeout=20) != 0 and not case_ready.exists()
                    assert '被其它程序占用' in (case_logs/'dialog.log').read_text()
                assert str(os.getpid()) in subprocess.check_output(['lsof', '-nP', '-a', '-p', str(os.getpid()),
                    f'-tiTCP:{foreign_port}', '-sTCP:LISTEN'], text=True).split()
            finally:
                if launched.poll() is None:
                    os.killpg(launched.pid, signal.SIGTERM)
                    launched.wait(timeout=12)
            print(f'PASS foreign listener {host} preserved; loopback bindable={allows_loopback}', flush=True)

    # Use HTTP fixtures for malformed/old companion registration responses.
    # The launcher executes its actual reuse branch without spawning any service.
    for label, registration_body, registration_status, accepted in [
        ('private sync server', b'{"ok":true,"nativeNavigation":1}', 200, False),
        ('missing capability', b'{"ok":true}', 200, False),
        ('unsupported capability', b'{"ok":true,"nativeNavigation":0}', 200, False),
        ('failed registration', b'{"ok":false,"nativeNavigation":1}', 200, False),
        ('non-JSON success status', b'not json', 200, False),
        ('old companion without registration endpoint', b'not found', 404, False),
        ('confirmed native capability', b'{"ok":true,"nativeNavigation":1}', 200, True),
    ]:
        case = temp / label.replace(' ', '-'); case.mkdir()
        case_logs = case / 'logs'; case_logs.mkdir()
        case_ready = case / 'ready.json'
        observed = []
        class Fixture(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_args): pass
            def send_payload(self, code, payload):
                self.send_response(code)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
            def do_GET(self):
                if self.path == '/healthz':
                    self.send_payload(200, json.dumps({'ok': True, 'mode': 'local', 'desktopCloud': label != 'private sync server',
                        'version': (res / 'VERSION').read_text().strip()}, separators=(',', ':')).encode())
                elif self.path == '/status.json': self.send_payload(200, b'{"mac":true}')
                else: self.send_payload(404, b'{}')
            def do_POST(self):
                if self.path != '/desktop/register':
                    return self.send_payload(404, b'{}')
                observed.append({'body': json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0)))),
                    'local': self.headers.get('X-WordPaper-Local'), 'origin': self.headers.get('Origin'),
                    'earlyReady': case_ready.exists()})
                self.send_payload(registration_status, registration_body)
        fixtures = [http.server.ThreadingHTTPServer(('127.0.0.1', 0), Fixture) for _ in range(2)]
        for fixture in fixtures:
            threading.Thread(target=fixture.serve_forever, daemon=True).start()
        fixture_port, fixture_companion = [fixture.server_address[1] for fixture in fixtures]
        case_env = {**env, 'PORT': str(fixture_port), 'WORDPAPER_COMPANION_PORT': str(fixture_companion),
            'WORDPAPER_DATA_DIR': str(case / 'state'), 'WORDPAPER_LOG_DIR': str(case_logs),
            'WORDPAPER_NATIVE_READY_FILE': str(case_ready)}
        try:
            result = subprocess.run(['/bin/bash', str(launcher)], env=case_env, capture_output=True, timeout=15)
            if label == 'private sync server':
                assert result.returncode != 0 and not observed and not case_ready.exists()
                assert '这个端口正由其他版本' in (case_logs / 'dialog.log').read_text()
                print('PASS launcher did not reuse private-sync server', flush=True)
                continue
            assert len(observed) == 1, (label, observed, result.stderr)
            assert observed[0] == {'body': {'appPath': str(app.resolve()), 'webOrigin': f'http://localhost:{fixture_port}'},
                'local': '1', 'origin': None, 'earlyReady': False}, (label, observed)
            if accepted:
                assert result.returncode == 0, (label, result.stderr)
                assert json.loads(case_ready.read_text()) == {'url': f'http://localhost:{fixture_port}', 'owned': False}
            else:
                assert result.returncode != 0, (label, result.stderr)
                assert not case_ready.exists(), label + ' incorrectly published native readiness'
                assert '桌面入口连接失败' in (case_logs / 'dialog.log').read_text()
            assert not (case_logs / 'open.log').exists(), label + ' unexpectedly opened browser'
            assert not (case_logs / 'server.log').exists(), label + ' unexpectedly spawned service'
            assert not (case_logs / 'companion.log').exists(), label + ' unexpectedly spawned companion'
            assert not (case / 'state/startup.lock').exists(), label + ' leaked startup lock'
            print('PASS native readiness protocol: ' + label, flush=True)
        finally:
            for fixture in fixtures:
                fixture.shutdown(); fixture.server_close()

    # ── Startup Ad-Hoc Signature Self-Heal + SemVer External payload/ Selection ──
    heal_dir = temp / 'heal-case'; heal_dir.mkdir()
    heal_app = heal_dir / 'WordPaper.app'
    heal_macos = heal_app / 'Contents/MacOS'; heal_macos.mkdir(parents=True)
    heal_res = heal_app / 'Contents/Resources'; heal_res.mkdir()
    for name in package.PAYLOAD_FILES: shutil.copy2(ROOT / name, heal_res / name)
    for name in package.PAYLOAD_DIRS: shutil.copytree(ROOT / name, heal_res / name)
    (heal_res / 'VERSION').write_text('2.7.1')
    import plistlib as _plistlib
    (heal_app / 'Contents/Info.plist').write_bytes(_plistlib.dumps({
        'CFBundleIdentifier': 'cc.cd.wordpaper.companion',
        'CFBundleExecutable': 'WordPaper',
        'CFBundleName': 'WordPaper',
        'CFBundlePackageType': 'APPL',
        'CFBundleShortVersionString': '2.7.1',
        'CFBundleVersion': '2.7.1',
    }))
    stub_c = heal_dir / 'stub.c'
    stub_c.write_text('int main(void) { return 0; }\n')
    subprocess.run(['clang', '-O2', str(stub_c), '-o', str(heal_macos / 'WordPaper')], check=True)
    # Leave WordPaper.app in linker-signed / unsigned bundle state (exact v2.7.0 bug!)
    pre_verify = subprocess.run(['/usr/bin/codesign', '--verify', '--strict', str(heal_app)], capture_output=True)
    assert pre_verify.returncode != 0, 'Linker-signed bundle should fail strict bundle verification before self-heal'
    heal_launcher = heal_macos / 'launcher.sh'
    heal_launcher.write_text(launcher.read_text())
    heal_launcher.chmod(0o755)
    heal_state = heal_dir / 'state'; heal_state.mkdir()
    heal_logs = heal_dir / 'logs'; heal_logs.mkdir()
    heal_payload = heal_state / 'payload'; heal_payload.mkdir()
    for name in package.PAYLOAD_FILES: shutil.copy2(ROOT / name, heal_payload / name)
    for name in package.PAYLOAD_DIRS: shutil.copytree(ROOT / name, heal_payload / name)
    (heal_payload / 'VERSION').write_text('2.7.2')
    heal_port = free_port()
    heal_env = {**env, 'PORT': str(heal_port), 'WORDPAPER_DATA_DIR': str(heal_state),
                'WORDPAPER_LOG_DIR': str(heal_logs), 'WORDPAPER_SKIP_COMPANION': '1',
                'WORDPAPER_NATIVE_UI': '0'}
    heal_env.pop('WORDPAPER_PAYLOAD_DIR', None)
    heal_env.pop('WORDPAPER_NATIVE_READY_FILE', None)
    heal_env.pop('NODE_OPTIONS', None)
    heal_proc = subprocess.Popen(['/bin/bash', str(heal_launcher)], env=heal_env,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    try:
        wait_for(lambda: json.load(opener.open(f'http://127.0.0.1:{heal_port}/healthz', timeout=1)).get('version') == '2.7.2')
        post_verify = subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '--verbose=4', str(heal_app)], capture_output=True, text=True)
        assert post_verify.returncode == 0, post_verify.stdout + post_verify.stderr
        dv = subprocess.run(['/usr/bin/codesign', '-dvvv', str(heal_app)], capture_output=True, text=True)
        dv_info = (dv.stdout or '') + '\n' + (dv.stderr or '')
        assert 'Identifier=cc.cd.wordpaper.companion' in dv_info and 'linker-signed' not in dv_info, dv_info
        assert 'Info.plist entries=' in dv_info and 'Sealed Resources' in dv_info, dv_info
        print('PASS launcher self-heals unsigned/linker-signed bundle to valid cc.cd.wordpaper.companion TCC signature and loads newer semver payload (2.7.2 >= 2.7.1)', flush=True)
    finally:
        if heal_proc.poll() is None:
            os.killpg(heal_proc.pid, signal.SIGTERM)
            heal_proc.wait(timeout=8)

    # Now bump bundle VERSION to 2.8.0 (> payload 2.7.2) to prove stale payload is ignored after DMG reinstall
    (heal_res / 'VERSION').write_text('2.8.0')
    newer_port = free_port()
    newer_proc = subprocess.Popen(['/bin/bash', str(heal_launcher)],
                                  env={**heal_env, 'PORT': str(newer_port)},
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    try:
        wait_for(lambda: json.load(opener.open(f'http://127.0.0.1:{newer_port}/healthz', timeout=1)).get('version') == '2.8.0')
        print('PASS launcher ignores older external payload when bundle VERSION is newer (2.8.0 > 2.7.2)', flush=True)
    finally:
        if newer_proc.poll() is None:
            os.killpg(newer_proc.pid, signal.SIGTERM)
            newer_proc.wait(timeout=8)
