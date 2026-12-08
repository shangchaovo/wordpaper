#!/usr/bin/env python3
"""Build an isolated Slim app, then install it with real hdiutil and rsync."""
import hashlib
import argparse
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import shutil
import signal
import socket
import subprocess
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('package_app', ROOT / 'scripts/package_app.py')
package = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package)

def run(args, **kw):
    result = subprocess.run([str(x) for x in args], capture_output=True, text=True, timeout=120, **kw)
    assert result.returncode == 0, result.stdout + result.stderr
    return result.stdout

parser = argparse.ArgumentParser()
parser.add_argument('--baseline-dmg', type=Path, help='Test the updater from a real previously published package')
parser.add_argument('--candidate-dmg', type=Path, help='Install the exact release candidate, without rebuilding it')
parser.add_argument('--speech', action='store_true', help='Verify all four voices using only the installed runtime')
args = parser.parse_args()

def copy_app(dmg, destination, mount):
    run(['hdiutil', 'attach', '-nobrowse', '-noautoopen', '-readonly', '-mountpoint', mount, dmg.resolve()])
    try:
        destination.parent.mkdir(parents=True, exist_ok=True)
        run(['ditto', mount / 'WordPaper.app', destination])
        ext_digest = mount / '.wordpaper-bundle-sha256.json'
        if ext_digest.is_file():
            shutil.copy2(ext_digest, destination.parent / '.wordpaper-bundle-sha256.json')
    finally:
        run(['hdiutil', 'detach', mount, '-force'])

def verify_tcc_signature(app_dir, expected_id='cc.cd.wordpaper.companion'):
    run(['/usr/bin/codesign', '--verify', '--strict', '--verbose=4', app_dir])
    meta = subprocess.run(['/usr/bin/codesign', '-dvvv', str(app_dir)], capture_output=True, text=True, timeout=30)
    assert meta.returncode == 0, meta.stdout + meta.stderr
    info = (meta.stdout or '') + '\n' + (meta.stderr or '')
    assert f'Identifier={expected_id}' in info, info
    assert 'linker-signed' not in info, info
    assert 'Info.plist=not bound' not in info and 'Info.plist entries=' in info, info
    assert 'Sealed Resources=none' not in info and 'Sealed Resources' in info, info
    req = subprocess.run(['/usr/bin/codesign', '-d', '-r-', str(app_dir)], capture_output=True, text=True, timeout=30)
    assert req.returncode == 0 and 'designated =>' in ((req.stdout or '') + (req.stderr or '')), req.stdout + req.stderr
    for line in info.splitlines():
        if line.startswith('CDHash='):
            return line.split('=', 1)[1].strip()
    raise AssertionError('Missing CDHash in codesign -dvvv output:\n' + info)

def snapshot_bundle_digests(app_dir):
    snap = {}
    for fp in sorted(app_dir.rglob('*')):
        if fp.is_symlink():
            snap[str(fp.relative_to(app_dir))] = 'symlink:' + os.readlink(fp)
        elif fp.is_file():
            snap[str(fp.relative_to(app_dir))] = hashlib.sha256(fp.read_bytes()).hexdigest()
    return snap

with tempfile.TemporaryDirectory(prefix='wordpaper-package-update-') as folder:
    temp = Path(folder)
    package.BUILD = str(temp / 'build'); Path(package.BUILD).mkdir()
    source = temp / 'image/WordPaper.app'
    if args.candidate_dmg:
        copy_app(args.candidate_dmg, source, temp / 'candidate-mount')
    else:
        package.build_app(str(source), None)
    res = source / 'Contents/Resources'
    manifest = json.loads((res / 'RELEASE_SHA256.json').read_text())
    assert (res / 'assets/favicon-32.png').is_file()
    for name, digest in manifest['files'].items():
        assert hashlib.sha256((res / name).read_bytes()).hexdigest() == digest
    for name, digest in manifest['bundleFiles'].items():
        assert hashlib.sha256((source / 'Contents' / name).read_bytes()).hexdigest() == digest
    assert {'arm64', 'x86_64'} <= set(run(['lipo', '-archs', source / 'Contents/MacOS/WordPaper']).split())
    for helper in ('shazam-align', 'media-pause'):
        assert {'arm64', 'x86_64'} <= set(run(['lipo', '-archs', res / 'bin' / helper]).split())
        assert {'arm64', 'x86_64'} <= set(run(['lipo', '-archs', res / 'lib/native-bin' / helper]).split())
    assert (res / 'desktop-live-wallpaper.html').is_file()
    assert (res / 'assets/desktop-live-wallpaper.html').is_file()
    assert len(manifest.get('nativePreSignSha256', '')) == 64
    source_cdhash = verify_tcc_signature(source)
    print(f'PASS built app contains assets, complete manifest, universal binaries and valid TCC signature (CDHash={source_cdhash})', flush=True)
    dmg = args.candidate_dmg.resolve() if args.candidate_dmg else temp / 'candidate.dmg'
    if not args.candidate_dmg:
        run(['hdiutil', 'create', '-srcfolder', source.parent, '-fs', 'HFS+', '-format', 'UDZO', dmg])
    installed = temp / 'installed/WordPaper.app/Contents'
    oldres = installed / 'Resources'
    if args.baseline_dmg:
        copy_app(args.baseline_dmg, installed.parent, temp / 'baseline-mount')
        current = (oldres / 'VERSION').read_text().strip()
        updater_root = oldres
        assert tuple(map(int, current.split('.'))) < tuple(map(int, package.VERSION.split('.'))), 'Baseline must be older than the candidate'
        print('PASS using released updater from v' + current, flush=True)
    else:
        oldres.mkdir(parents=True); (installed / 'MacOS').mkdir()
        (installed / 'MacOS/launcher.sh').write_text('#!/bin/bash\necho old\n')
        (installed / 'MacOS/WordPaper').write_text('old native binary')
        (installed / 'MacOS/WordPaper').chmod(0o755)
        (installed / 'Info.plist').write_bytes(plistlib.dumps({'CFBundleVersion': '0.0.1'}))
        (oldres / 'VERSION').write_text('0.0.1')
        (oldres / 'server.js').write_text('old server')
        (oldres / 'RELEASE_SHA256.json').write_text('{"version":"0.0.1","files":{}}')
        current = '0.0.1'; updater_root = ROOT
    state = temp / 'state'; state.mkdir()
    (state / 'user-data.txt').write_text('keep user data')
    runner = temp / 'apply.cjs'
    runner.write_text('''
const fs=require('fs'),{EventEmitter}=require('events'),{Readable}=require('stream'),crypto=require('crypto');
const u=require(process.env.WP_PACKAGE_ROOT+'/lib/updater.js');
u.__setRunningFrom(process.env.WP_PACKAGE_DEST);
u.__setHttpsGet((url, cb)=>{
  const req=new EventEmitter(); let stream; req.destroy=()=>stream?.destroy();
  process.nextTick(()=>{
    const size=fs.statSync(process.env.WP_PACKAGE_DMG).size;
    if(url.startsWith('https://api.github.com/')) {
      const tag='companion-v'+process.env.WP_PACKAGE_VERSION;
      const body=JSON.stringify({tag_name:tag,draft:false,prerelease:false,assets:[{name:u.assetForArch(),state:'uploaded',size,
        digest:'sha256:'+crypto.createHash('sha256').update(fs.readFileSync(process.env.WP_PACKAGE_DMG)).digest('hex'),
        browser_download_url:'https://github.com/shangchaovo/wordpaper/releases/download/'+tag+'/'+u.assetForArch()}]});
      stream=Readable.from([body]);stream.headers={'content-length':Buffer.byteLength(body)};
    } else {stream=fs.createReadStream(process.env.WP_PACKAGE_DMG);stream.headers={'content-length':size};}
    stream.statusCode=200;cb(stream);
  });return req;
});
u.applyUpdate(process.env.WP_PACKAGE_CURRENT,process.env.WP_PACKAGE_VERSION,()=>{}).then(()=>console.log('PASS real hdiutil + rsync install')).catch(e=>{console.error(e);process.exitCode=1;});
''')
    env = {**os.environ, 'WORDPAPER_DATA_DIR': str(state), 'WP_PACKAGE_ROOT': str(updater_root), 'WP_PACKAGE_CURRENT': current,
           'WP_PACKAGE_DEST': str(oldres), 'WP_PACKAGE_DMG': str(dmg), 'WP_PACKAGE_VERSION': package.VERSION}
    print(run(['node', runner], env=env).strip(), flush=True)
    assert (installed / 'MacOS/launcher.sh').read_text() == package.LAUNCHER
    assert (installed / 'MacOS/WordPaper').read_bytes() == (source / 'Contents/MacOS/WordPaper').read_bytes()
    assert (installed / 'MacOS/WordPaper').stat().st_mode & 0o111
    assert plistlib.loads((installed / 'Info.plist').read_bytes())['CFBundleVersion'] == package.VERSION
    assert json.loads((oldres / 'RELEASE_SHA256.json').read_text()) == manifest
    assert (state / 'user-data.txt').read_text() == 'keep user data'
    flag = json.loads((state / 'update-pending.json').read_text())
    assert flag['to'] == package.VERSION and flag['nativeReplaced'] is True
    assert flag['appPath'] == str(installed.parent.resolve())
    for name, digest in manifest['files'].items():
        assert hashlib.sha256((oldres / name).read_bytes()).hexdigest() == digest
    installed_cdhash = verify_tcc_signature(installed.parent)
    print(f'PASS Mode B bundle install preserved valid TCC signature (CDHash={installed_cdhash})', flush=True)

    # ── Mode A (CDHash-preserving external payload/ hot-update) verification ──
    tree_before_hot = snapshot_bundle_digests(installed.parent)
    ver_parts = [int(x) for x in package.VERSION.split('.')]
    hot_version = f'{ver_parts[0]}.{ver_parts[1]}.{ver_parts[2] + 1}'
    hot_source = temp / 'hot-image/WordPaper.app'
    hot_source.parent.mkdir(parents=True, exist_ok=True)
    run(['ditto', source, hot_source])
    hot_res = hot_source / 'Contents/Resources'
    (hot_res / 'VERSION').write_text(hot_version)
    hot_plist_path = hot_source / 'Contents/Info.plist'
    hot_plist = plistlib.loads(hot_plist_path.read_bytes())
    hot_plist['CFBundleShortVersionString'] = hot_version
    hot_plist['CFBundleVersion'] = hot_version
    hot_plist_path.write_bytes(plistlib.dumps(hot_plist))
    hot_marker = '\n/* mode-a-cdhash-preserved-hot-update */\n'
    (hot_res / 'js/app.js').write_text((hot_res / 'js/app.js').read_text(encoding='utf-8') + hot_marker, encoding='utf-8')
    hot_manifest = json.loads((hot_res / 'RELEASE_SHA256.json').read_text())
    hot_manifest['version'] = hot_version
    hot_manifest['files']['VERSION'] = hashlib.sha256((hot_res / 'VERSION').read_bytes()).hexdigest()
    hot_manifest['files']['js/app.js'] = hashlib.sha256((hot_res / 'js/app.js').read_bytes()).hexdigest()
    hot_manifest['bundleFiles']['Info.plist'] = hashlib.sha256(hot_plist_path.read_bytes()).hexdigest()
    (hot_res / 'RELEASE_SHA256.json').write_text(json.dumps(hot_manifest, ensure_ascii=False, indent=1, sort_keys=True), encoding='utf-8')
    package.sign_and_verify_app_bundle(str(hot_source))
    hot_dmg = temp / 'hot-candidate.dmg'
    run(['hdiutil', 'create', '-srcfolder', hot_source.parent, '-fs', 'HFS+', '-format', 'UDZO', hot_dmg])
    (state / 'update-pending.json').unlink(missing_ok=True)
    hot_env = {**os.environ, 'WORDPAPER_DATA_DIR': str(state), 'WP_PACKAGE_ROOT': str(oldres), 'WP_PACKAGE_CURRENT': package.VERSION,
               'WP_PACKAGE_DEST': str(oldres), 'WP_PACKAGE_DMG': str(hot_dmg), 'WP_PACKAGE_VERSION': hot_version}
    print(run(['node', runner], env=hot_env).strip(), flush=True)
    cdhash_after_hot = verify_tcc_signature(installed.parent)
    assert cdhash_after_hot == installed_cdhash, f'CDHash changed during Mode A update: {installed_cdhash} -> {cdhash_after_hot}'
    assert snapshot_bundle_digests(installed.parent) == tree_before_hot, 'Mode A touched files inside WordPaper.app!'
    payload_dir = state / 'payload'
    assert (payload_dir / 'VERSION').read_text().strip() == hot_version
    assert hot_marker in (payload_dir / 'js/app.js').read_text(encoding='utf-8')
    assert (payload_dir / 'bin/shazam-align').is_file() and (payload_dir / 'bin/media-pause').is_file()
    hot_flag = json.loads((state / 'update-pending.json').read_text())
    assert hot_flag['to'] == hot_version and hot_flag['nativeReplaced'] is False and hot_flag.get('mode') == 'payload', hot_flag
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0)); hot_port = sock.getsockname()[1]
    hot_launch_env = {**os.environ, 'PORT': str(hot_port), 'WORDPAPER_DATA_DIR': str(state),
                      'WORDPAPER_LOG_DIR': str(temp / 'hot-logs'), 'WORDPAPER_SKIP_COMPANION': '1',
                      'WORDPAPER_COMPANION_AUTOSTART': '0', 'NODE_ENV': 'test'}
    hot_launch_env.pop('WORDPAPER_PAYLOAD_DIR', None)
    hot_proc = subprocess.Popen(['/bin/bash', str(installed / 'MacOS/launcher.sh')], env=hot_launch_env,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    hot_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        for _ in range(80):
            try:
                hot_health = json.load(hot_opener.open(f'http://127.0.0.1:{hot_port}/healthz', timeout=1)); break
            except OSError:
                time.sleep(.1)
        else:
            raise AssertionError('launcher did not start hot-updated payload server')
        assert hot_health['version'] == hot_version and hot_health.get('desktopCloud') is True, hot_health
        with hot_opener.open(f'http://127.0.0.1:{hot_port}/js/app.js') as resp:
            assert hot_marker.encode('utf-8') in resp.read()
        print(f'PASS Mode A external payload hot-update served v{hot_version} with 100% frozen CDHash ({cdhash_after_hot})', flush=True)
    finally:
        if hot_proc.poll() is None:
            os.killpg(hot_proc.pid, signal.SIGTERM)
            try: hot_proc.wait(timeout=8)
            except subprocess.TimeoutExpired: os.killpg(hot_proc.pid, signal.SIGKILL); hot_proc.wait()
    shutil.rmtree(payload_dir, ignore_errors=True)
    (state / 'update-pending.json').unlink(missing_ok=True)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]
    env.update(PORT=str(port), HOST='127.0.0.1', WORDPAPER_MODE='public', NODE_ENV='test', WORDPAPER_COMPANION_AUTOSTART='0')
    proc = subprocess.Popen(['node', str(oldres / 'server.js')], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        for _ in range(80):
            try:
                health = json.load(opener.open(f'http://127.0.0.1:{port}/healthz', timeout=1)); break
            except OSError: time.sleep(.1)
        else: raise AssertionError('installed server did not start')
        assert health['version'] == package.VERSION
        with opener.open(f'http://127.0.0.1:{port}/assets/favicon-32.png') as response:
            assert response.status == 200 and response.read() == (ROOT / 'assets/favicon-32.png').read_bytes()
        for route, file in [('pet-voices.html', 'assets/pet-voices.html'), ('desktop-live-wallpaper.html', 'desktop-live-wallpaper.html'), ('css/pet-voices.css', 'css/pet-voices.css'), ('js/pet-voices.js', 'js/pet-voices.js'),
                            ('css/library.css', 'css/library.css'), ('js/learning-activity.js', 'js/learning-activity.js'), ('js/srs-policy.js', 'js/srs-policy.js')]:
            with opener.open(f'http://127.0.0.1:{port}/' + route) as response:
                assert response.status == 200 and response.read() == (res / file).read_bytes()
        print('PASS installed server, favicon, launcher, Info.plist, manifest and user-data preservation', flush=True)
    finally:
        proc.terminate()
        try: proc.wait(timeout=8)
        except subprocess.TimeoutExpired: proc.kill(); proc.wait()
    if args.baseline_dmg:
        print(run(['python3', ROOT / 'scripts/test_native_app.py'], env={**os.environ, 'WORDPAPER_TEST_APP': str(installed.parent)}).strip(), flush=True)
    if args.speech:
        speech = temp / 'speech.cjs'
        speech.write_text('''
const {createSpeechService,VOICES,SAMPLE}=require(process.env.WP_SPEECH_ROOT+'/lib/speech');
const service=createSpeechService({cacheDir:process.env.WP_SPEECH_CACHE,edgeBin:'/nonexistent/developer/edge-tts',execFile:require('child_process').execFile});
if(!service.available())throw new Error('Installed speech runtime unavailable');
(async()=>{for(const voice of VOICES){
  const audio=await new Promise((resolve,reject)=>service.prepare(SAMPLE,voice.id,(err,value)=>err?reject(err):resolve(value)));
  if(audio.fallback || audio.cues.length!==9)throw new Error('Installed voice failed: '+voice.id);
  console.log('PASS installed '+voice.name+' audio and nine real word boundaries');
}})().catch(error=>{console.error(error);process.exitCode=1});
''')
        print(run(['node', speech], env={**os.environ, 'WP_SPEECH_ROOT': str(oldres), 'WP_SPEECH_CACHE': str(temp / 'speech-cache')}).strip(), flush=True)
