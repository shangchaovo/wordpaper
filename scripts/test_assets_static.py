#!/usr/bin/env python3
import os, socket, subprocess, tempfile, time, shutil, urllib.request
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p
port = free_port()
data_dir = tempfile.mkdtemp(prefix="wp-ast-")
env = dict(os.environ, PORT=str(port), HOST="127.0.0.1", WORDPAPER_MODE="public",
           WORDPAPER_DATA_DIR=data_dir, NODE_ENV="test")
server = subprocess.Popen(["node", "server.js"], cwd=ROOT,
                          env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
try:
    base = f"http://127.0.0.1:{port}"
    for _ in range(50):
        try: urllib.request.urlopen(base + "/login.html", timeout=1); break
        except Exception: time.sleep(0.2)
    r = urllib.request.urlopen(base + "/assets/favicon-32.png", timeout=5)
    print("PASS favicon-32 served:", r.status, r.headers['Content-Type'], len(r.read()), "bytes")
    # Wave 2: weak ETag + 304 Not Modified on static JS/CSS/HTML/PNG assets
    for asset_path in ("/assets/favicon-32.png", "/js/app.js", "/css/styles.css", "/login.html"):
        r1 = urllib.request.urlopen(base + asset_path, timeout=5)
        etag = r1.headers.get("ETag")
        assert etag and etag.startswith('W/"'), f"{asset_path} missing weak ETag: {etag!r}"
        r1.read()
        req304 = urllib.request.Request(base + asset_path, headers={"If-None-Match": etag})
        try:
            urllib.request.urlopen(req304, timeout=5)
            raise AssertionError(f"{asset_path} should return 304 on matching If-None-Match")
        except urllib.error.HTTPError as e304:
            assert e304.code == 304, f"{asset_path} expected 304, got {e304.code}"
            assert e304.headers.get("ETag") == etag, f"{asset_path} 304 ETag mismatch"
        req200 = urllib.request.Request(base + asset_path, headers={"If-None-Match": 'W/"stale-etag"'})
        r2 = urllib.request.urlopen(req200, timeout=5)
        assert r2.status == 200, f"{asset_path} expected 200 on stale ETag, got {r2.status}"
        r2.read()
    print("PASS static ETag + 304 Not Modified (PNG/JS/CSS/HTML)")
    try:
        urllib.request.urlopen(base + "/assets/icon.icns", timeout=5)
        raise AssertionError("icns should be rejected")
    except urllib.error.HTTPError as e:
        print("PASS icns rejected:", e.code)
    # trailing-dot / traversal still blocked
    try:
        urllib.request.urlopen(base + "/assets/../server.js", timeout=5)
        raise AssertionError("traversal should be rejected")
    except urllib.error.HTTPError as e:
        print("PASS traversal blocked:", e.code)

finally:
    server.terminate()
    try: server.wait(timeout=5)
    except Exception: server.kill()
    shutil.rmtree(data_dir, ignore_errors=True)
