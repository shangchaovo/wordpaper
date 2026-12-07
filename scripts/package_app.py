#!/usr/bin/env python3
"""Build WordPaper.app (zero-install Mac companion) and package it as DMGs.

Variants (uploaded to GitHub Releases, linked from the site's download modal):
  WordPaper-macOS-AppleSilicon.dmg  — bundled node-arm64, ~79MB, bundled speech runtime
  WordPaper-macOS-Intel.dmg         — bundled node-x64,   ~80MB, bundled speech runtime
  WordPaper-macOS-Slim.dmg          — no Node, ~65MB; includes both speech runtimes; launcher downloads Node
                                      on first launch (npmmirror CDN first,
                                      nodejs.org fallback, SHA256-verified)

CFBundleExecutable is a UNIVERSAL (arm64+x86_64) Cocoa + WKWebView app.
It owns a native workspace window and starts MacOS/launcher.sh for local
services. Google/GitHub authorization opens the system browser; a private
device grant connects the App to the shared account server.

DMG window is dressed like a real installer: assets/dmg-background.png baked
background (arrow + Gatekeeper hint), icons pinned to fixed positions, custom
volume icon. dmgbuild writes the Finder layout metadata directly without
opening Finder windows or sending Finder AppleEvents during packaging.

Prereqs:
  - assets/icon.icns            (python3 scripts/make_icon.py)
  - assets/dmg-background.png   (python3 scripts/make_dmg_bg.py)
  - scripts/node-dist/node-arm64|node-x64  (official v24.19.0 bin/node; only
    needed for the full variants — slim builds without them)
  - clang (Xcode CLT) with Cocoa/WebKit for the universal application

Output: scripts/dist/*.dmg

Launcher runtime resolution order (Contents/MacOS/launcher.sh):
  1. Resources/bin/node-<arch>          (bundled — full variants)
  2. ~/.wordpaper/runtime/node-<arch>   (cached from a previous slim download)
  3. system Node 22–24 with node:sqlite (dev machines)
  4. download tarball, verify SHA256, cache under ~/.wordpaper/runtime
Self-test hooks (used by CI-ish checks, harmless for users):
  WORDPAPER_SELFTEST=1       resolve runtime, print it, exit before serving
  WORDPAPER_FORCE_DOWNLOAD=1 skip steps 1–3 to exercise the download path
  WORDPAPER_SKIP_COMPANION=1 start server only (no pet/wallpaper)
  WORDPAPER_RUNTIME_DIR      override the runtime cache location

The app is UNSIGNED: first launch needs 系统设置→隐私与安全性→仍要打开 once
(documented in 使用说明.txt on the DMG and in the site's download modal).
Developer-ID signing + notarization can be layered on later without changing
the bundle layout.
"""
import os
import plistlib
import re
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
BUILD = os.path.join(HERE, "build")
DIST = os.path.join(HERE, "dist")
NODE_DIST = os.path.join(HERE, "node-dist")
SPEECH_DIST = os.path.join(HERE, "speech-dist")
ICON = os.path.join(ROOT, "assets", "icon.icns")
DMG_BG = os.path.join(ROOT, "assets", "dmg-background.png")

APP_NAME = "WordPaper.app"
EXEC_NAME = "WordPaper"
BUNDLE_ID = "cc.cd.wordpaper.companion"
# VERSION is the build source; update discovery only uses complete stable releases.
VERSION = open(os.path.join(ROOT, "VERSION"), encoding="utf-8").read().strip()
VOLNAME = "WordPaper 每日壁纸"

PAYLOAD_FILES = ["server.js", "companion.js", "package.json", "index.html", "login.html", "connect.html", "pet-chat.html", "pet-sentence.html", "desktop-live-wallpaper.html", "VERSION"]
PAYLOAD_DIRS = ["lib", "css", "js", "data", "assets"]
NATIVE_SWIFT_HELPERS = [
    ("shazam-align", os.path.join(HERE, "shazam-align.swift")),
    ("media-pause", os.path.join(HERE, "media-pause.swift")),
]

# Native Cocoa workspace; launcher.sh retains runtime/service lifecycle logic.
# Single source of truth: read directly from scripts/macos-launcher.sh so tests and builds never drift.
LAUNCHER = open(os.path.join(HERE, "macos-launcher.sh"), encoding="utf-8").read()

README_COMMON = """每日壁纸 WordPaper · Mac 桌面伴侣
================================

安装(10 秒):
  1. 把「WordPaper」拖到右边的「应用程序」文件夹。
  2. 到「应用程序」里双击 WordPaper 的图标。

★ 第一次打开会被 macOS 拦一下(所有没交苹果年费的免费软件都会,
  不是病毒,放心):
  1. 弹窗里点「完成」——千万别点「移到废纸篓」!
  2. 打开「系统设置」→「隐私与安全性」,拉到最下面,
     会看到「已阻止 WordPaper…」,点右边的「仍要打开」。
  3. 再点「打开」(可能要按指纹或输开机密码)。
  这一步只需要做一次,以后双击直接用,永远不再拦。

★ 如果提示「需要安装 Rosetta」:点「以后」就好。
  那是下错了芯片版本(Intel 版装到了 Apple 芯片电脑上),
  伴侣会自动换成适合的运行环境,不影响使用;
  更省事的做法是回下载页改选「Apple 芯片版」。

{extra}
跑起来之后:
  • Mac 屏幕上方菜单栏会出现一个「词」小图标 —— 它亮着就说明 WordPaper
    正在正常运行。点开它:
      召唤/隐藏小词灵 · 换一组词 · 记忆复习本 · 打开控制面板 ·
      音色选择 / 试听 · 检查更新 / 一键更新 · 退出 WordPaper
  • 自动把桌面壁纸换成今天的单词,每 30 分钟换一组。
  • 屏幕角落有常驻的「小词灵」窗,点词卡就是学习;关掉后随时从菜单栏召回。
  • 工作区在独立的 WordPaper 窗口打开，Dock、⌘Q、关闭/重新显示窗口均按 Mac App 使用。
  • 词卡「记忆本」与菜单「控制面板」会唤回同一个 App 窗口；升级到此版请完整替换应用程序里的 WordPaper。
  • 完整安装此版后，应用内更新会同时更新主窗口程序，并在成功后自动重新打开 App；更新失败会保留当前服务。
  • 在登录页选择 Google、GitHub 或原云账号，在系统浏览器核对账号和连接码并允许同步。
  • 两台 Mac 登录同一个 WordPaper 云账号即可同步。选择「以游客身份继续」会将学习记录保存在本机。
  • 已经在运行时再次双击图标，会回到 WordPaper 窗口。关闭窗口不退出，⌘Q 退出。

退出:点菜单栏「词」图标 → 「退出 WordPaper」。(主服务与桌面小词灵
  会一起干净退出;再次双击 App 即可重新打开。)

不想自动换桌面壁纸?
  编辑 ~/Library/Application Support/WordPaper/companion/companion-config.json,
  把 "autoSetWallpaper": true 改成 false,重新打开 App 即可。
"""

README_SLIM_EXTRA = """★ 这个「国内加速版」第一次打开时会自动下载运行环境(约 40MB,
  走国内高速镜像,一般 10~30 秒),只下载这一次,之后离线可用。

"""

VARIANTS = [
    # (key, dmg name, bundled arch or None)
    ("arm64", "WordPaper-macOS-AppleSilicon.dmg", "arm64"),
    ("x64", "WordPaper-macOS-Intel.dmg", "x64"),
    ("slim", "WordPaper-macOS-Slim.dmg", None),
]

# DMG 窗口排版(逻辑坐标,窗口 660x420):app 左、Applications 右、说明书左下。
# 背景图里已画好箭头与提示文字,与这些坐标对齐(make_dmg_bg.py)。
DMG_WINDOW_RECT = ((400, 100), (660, 420))
DMG_ICON_LOCATIONS = {
    "WordPaper.app": (170, 160),
    "Applications": (490, 160),
    "使用说明.txt": (80, 385),
}


def log(msg):
    print(msg, flush=True)


def run(cmd, **kw):
    return subprocess.run(cmd, check=True, capture_output=True, text=True, **kw)


def build_universal_swift_helper(name, src_swift, out_bin):
    """Compile a universal (arm64 + x86_64) Swift helper binary, reusing BUILD cache when available."""
    os.makedirs(os.path.dirname(out_bin), exist_ok=True)
    cache_dir = os.path.join(BUILD, "swift-helpers") if os.path.isdir(BUILD) else None
    cached = os.path.join(cache_dir, name) if cache_dir else None
    if cached and os.path.isfile(cached) and os.path.getmtime(cached) >= os.path.getmtime(src_swift):
        shutil.copy2(cached, out_bin)
        os.chmod(out_bin, 0o755)
        return
    arm_out = out_bin + ".arm64"
    x64_out = out_bin + ".x86_64"
    try:
        run(["swiftc", "-O", "-target", "arm64-apple-macos13.0", src_swift, "-o", arm_out])
        run(["swiftc", "-O", "-target", "x86_64-apple-macos13.0", src_swift, "-o", x64_out])
        run(["lipo", "-create", "-output", out_bin, arm_out, x64_out])
        os.chmod(out_bin, 0o755)
        if cached:
            os.makedirs(cache_dir, exist_ok=True)
            shutil.copy2(out_bin, cached)
            os.chmod(cached, 0o755)
    finally:
        for p in (arm_out, x64_out):
            if os.path.exists(p):
                os.remove(p)


def build_app(dest, bundled_arch, include_speech=True):
    """Create WordPaper.app at dest; bundled_arch='arm64'|'x64'|None."""
    if os.path.exists(dest):
        shutil.rmtree(dest)
    macos = os.path.join(dest, "Contents", "MacOS")
    res = os.path.join(dest, "Contents", "Resources")
    os.makedirs(macos)
    os.makedirs(res)

    # Info.plist
    plist = {
        "CFBundleDevelopmentRegion": "zh_CN",
        "CFBundleDisplayName": "每日壁纸 WordPaper",
        "CFBundleExecutable": EXEC_NAME,
        "CFBundleIconFile": "icon",
        "CFBundleIdentifier": BUNDLE_ID,
        "CFBundleInfoDictionaryVersion": "6.0",
        "CFBundleName": "WordPaper",
        "CFBundlePackageType": "APPL",
        "CFBundleShortVersionString": VERSION,
        "CFBundleVersion": VERSION,
        "LSMinimumSystemVersion": "13.0",
        "NSHighResolutionCapable": True,
        "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
        "CFBundleURLTypes": [{"CFBundleURLName": "WordPaper window", "CFBundleURLSchemes": ["wordpaper"]}],
    }
    with open(os.path.join(dest, "Contents", "Info.plist"), "wb") as f:
        plistlib.dump(plist, f)

    # Native workspace window owns the existing service launcher. OAuth always
    # uses the system browser, then the App receives a private device grant.
    run(["clang", "-arch", "arm64", "-arch", "x86_64", "-O2", "-fobjc-arc",
         "-mmacosx-version-min=13.0", "-framework", "Cocoa", "-framework", "WebKit",
         "-o", os.path.join(macos, EXEC_NAME), os.path.join(HERE, "native_app.m")])
    launcher = os.path.join(macos, "launcher.sh")
    with open(launcher, "w") as f:
        f.write(LAUNCHER)
    os.chmod(launcher, 0o755)

    # payload
    for name in PAYLOAD_FILES:
        shutil.copy2(os.path.join(ROOT, name), os.path.join(res, name))
    for d in PAYLOAD_DIRS:
        shutil.copytree(
            os.path.join(ROOT, d), os.path.join(res, d),
            ignore=shutil.ignore_patterns(".*", "__pycache__"),
        )
    shutil.copy2(ICON, os.path.join(res, "icon.icns"))
    # Keep a copy of desktop-live-wallpaper.html under assets/ as well so already-released
    # 2.6.2–2.6.12 updaters (whose fixed PAYLOAD_FILES lacked it, while rsyncing assets/ and lib/)
    # still deliver the live wallpaper page seamlessly during a one-click in-app upgrade.
    shutil.copy2(
        os.path.join(ROOT, "desktop-live-wallpaper.html"),
        os.path.join(res, "assets", "desktop-live-wallpaper.html"),
    )

    # Compile universal (arm64 + x86_64) Swift helpers (shazam-align & media-pause) into
    # Contents/Resources/bin/ AND mirror into Contents/Resources/lib/native-bin/ so both
    # fresh installs/2.7+ updaters (bundleFiles) and 2.6.2+ in-app updaters (rsync lib/) receive them.
    bin_dir = os.path.join(res, "bin")
    lib_native_bin = os.path.join(res, "lib", "native-bin")
    os.makedirs(bin_dir, exist_ok=True)
    os.makedirs(lib_native_bin, exist_ok=True)
    for helper_name, helper_src in NATIVE_SWIFT_HELPERS:
        helper_dest = os.path.join(bin_dir, helper_name)
        build_universal_swift_helper(helper_name, helper_src, helper_dest)
        lib_mirror = os.path.join(lib_native_bin, helper_name)
        shutil.copy2(helper_dest, lib_mirror)
        os.chmod(lib_mirror, 0o755)

    # This lives under lib/, which even the released 2.6.2 updater copies. A
    # root-level new payload file would be omitted by its fixed allowlist.
    if include_speech:
        for arch in ([bundled_arch] if bundled_arch else ["arm64", "x64"]):
            source = os.path.join(SPEECH_DIST, arch)
            if not os.path.isfile(os.path.join(source, "WORDPAPER_RUNTIME.json")):
                raise SystemExit("缺语音运行时，请先运行 python3 scripts/build_speech_runtime.py")
            shutil.copytree(source, os.path.join(res, "lib", "tts-runtime", arch),
                            symlinks=True, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))

    # RELEASE_SHA256.json — 应用内自更新(/api/update/apply)用它在 rsync 后
    # 校验各文件完整落地。逐文件记录「刚拷进本 bundle 的那一份」的摘要。
    import hashlib, json as _json
    manifest = {"version": VERSION, "files": {}, "bundleFiles": {}}
    bundle_entries = [
        "MacOS/launcher.sh",
        "MacOS/WordPaper",
        "Info.plist",
        *(f"Resources/bin/{helper_name}" for helper_name, _ in NATIVE_SWIFT_HELPERS),
    ]
    for rel in bundle_entries:
        with open(os.path.join(dest, "Contents", rel), "rb") as f:
            manifest["bundleFiles"][rel] = hashlib.sha256(f.read()).hexdigest()
    for name in PAYLOAD_FILES:
        digest = hashlib.sha256(open(os.path.join(res, name), "rb").read()).hexdigest()
        manifest["files"][name] = digest
    for d in PAYLOAD_DIRS:
        base = os.path.join(res, d)
        for root_dir, _dirs, names in os.walk(base):
            for fn in sorted(names):
                if fn.startswith("."):
                    continue
                fp = os.path.join(root_dir, fn)
                rel = os.path.relpath(fp, res)
                manifest["files"][rel] = hashlib.sha256(open(fp, "rb").read()).hexdigest()
    with open(os.path.join(res, "RELEASE_SHA256.json"), "w", encoding="utf-8") as f:
        _json.dump(manifest, f, ensure_ascii=False, indent=1, sort_keys=True)

    # bundled runtime
    if bundled_arch:
        src = os.path.join(NODE_DIST, f"node-{bundled_arch}")
        if not os.path.exists(src):
            raise SystemExit(f"缺自带运行时: {src}(见 scripts/node-dist/README)")
        os.makedirs(bin_dir, exist_ok=True)
        node_name = "node-x86_64" if bundled_arch == "x64" else f"node-{bundled_arch}"
        shutil.copy2(src, os.path.join(bin_dir, node_name))
        os.chmod(os.path.join(bin_dir, node_name), 0o755)


def eject_stale(extra_paths):
    """弹出所有挂着同名卷或来自我们镜像的残留挂载。

    曾经挂过同卷名镜像(比如验证时忘了 detach)时,Finder 的
    `tell disk "<volname>"` 会解析到旧卷,排版打在那上面直接 AppleEvent 超时。
    """
    info = subprocess.run(["hdiutil", "info"], capture_output=True, text=True).stdout
    for block in re.split(r"={10,}", info):
        if any(p in block for p in extra_paths) or f"/Volumes/{VOLNAME}" in block:
            for dev in sorted(set(re.findall(r"/dev/disk\d+(?!s)", block)), reverse=True):
                subprocess.run(["hdiutil", "detach", dev, "-force"], capture_output=True)


def make_dmg(stage, out_path):
    """stage → 排版好的只读 UDZO DMG(背景图 + 图标定位 + 卷标图标)。

    用 dmgbuild 程序化写 .DS_Store,不走 Finder AppleScript——本机实测
    所有碰 Finder 窗口的 AppleEvent 都会超时(macOS 26 的窗口事件异常)。
    """
    import dmgbuild
    eject_stale([out_path])
    if os.path.exists(out_path):
        os.remove(out_path)
    dmgbuild.build_dmg(
        out_path,
        VOLNAME,
        settings={
            "files": [
                (os.path.join(stage, APP_NAME), APP_NAME),
                (os.path.join(stage, "使用说明.txt"), "使用说明.txt"),
            ],
            "symlinks": {"Applications": "/Applications"},
            "icon": ICON,
            "background": DMG_BG,
            "window_rect": DMG_WINDOW_RECT,
            "default_view": "icon-view",
            "icon_size": 96,
            "icon_locations": DMG_ICON_LOCATIONS,
            "show_status_bar": False,
            "show_toolbar": False,
            "format": "UDZO",
        },
        lookForHiDPI=False,
    )


def ensure_dmgbuild():
    """dmgbuild 只在打包机需要,装在 scripts/.venv-build;缺了自动切过去重跑。

    注意 venv 的 bin/python 是指向基础解释器的软链,realpath 会穿透它导致
    误判「已经在 venv 里」——必须比较未解析的路径,并加环境变量防死循环。
    """
    try:
        import dmgbuild  # noqa: F401
        return
    except ImportError:
        pass
    venv_py = os.path.join(HERE, ".venv-build", "bin", "python")
    already = os.path.abspath(sys.executable) == os.path.abspath(venv_py)
    if (os.path.exists(venv_py) and not already
            and os.environ.get("WP_BUILD_VENV") != "1"):
        os.execve(venv_py, [venv_py, os.path.abspath(__file__)] + sys.argv[1:],
                  {**os.environ, "WP_BUILD_VENV": "1"})
    raise SystemExit("缺 dmgbuild:python3 -m venv scripts/.venv-build && "
                     "scripts/.venv-build/bin/pip install dmgbuild")


def write_release_checksums(artifact_names, dist_dir=DIST):
    """Write the checksums for exactly this build's completed DMG artifacts."""
    import hashlib
    lines = []
    for name in artifact_names:
        digest = hashlib.sha256()
        with open(os.path.join(dist_dir, name), "rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        lines.append(f"{digest.hexdigest()}  {name}\n")
    target = os.path.join(dist_dir, "SHA256SUMS.txt")
    pending = target + ".tmp"
    try:
        with open(pending, "w", encoding="utf-8") as output:
            output.writelines(lines)
        os.replace(pending, target)
    finally:
        if os.path.exists(pending):
            os.remove(pending)
    return target


def main():
    ensure_dmgbuild()
    if not os.path.exists(ICON):
        raise SystemExit("缺 assets/icon.icns,先跑 python3 scripts/make_icon.py")
    if not os.path.exists(DMG_BG):
        raise SystemExit("缺 assets/dmg-background.png,先跑 python3 scripts/make_dmg_bg.py")
    shutil.rmtree(BUILD, ignore_errors=True)
    os.makedirs(BUILD, exist_ok=True)
    os.makedirs(DIST, exist_ok=True)

    results = []
    for key, dmg_name, arch in VARIANTS:
        stage = os.path.join(BUILD, f"stage-{key}")
        os.makedirs(stage)
        app_dest = os.path.join(stage, APP_NAME)
        log(f"· 构建 {APP_NAME} ({key})…")
        build_app(app_dest, arch)
        os.symlink("/Applications", os.path.join(stage, "Applications"))
        extra = README_SLIM_EXTRA if arch is None else ""
        with open(os.path.join(stage, "使用说明.txt"), "w") as f:
            f.write(README_COMMON.format(extra=extra))
        out = os.path.join(DIST, dmg_name)
        log(f"· 打包排版 {dmg_name}…")
        make_dmg(stage, out)
        mb = os.path.getsize(out) / 1024 / 1024
        results.append((dmg_name, mb))
        log(f"  ✓ {dmg_name}  {mb:.1f} MB")

    write_release_checksums([name for name, _ in results])
    log(f"\n完成。gh release upload companion-v{VERSION} scripts/dist/*.dmg scripts/dist/SHA256SUMS.txt 即上传到对应 Release:")
    for name, mb in results:
        log(f"  {name}  {mb:.1f} MB")
    log("  SHA256SUMS.txt")


if __name__ == "__main__":
    sys.exit(main())
