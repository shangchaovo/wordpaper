#!/bin/bash
# WordPaper 每日壁纸 · Mac 桌面伴侣启动器(由 Contents/MacOS/WordPaper stub 拉起)。
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
BUNDLE_RES="$(cd "$HERE/../Resources" && pwd)"
APP_BUNDLE="$(cd "$HERE/../.." && pwd -P)"
RES="$BUNDLE_RES"
wp_alert() {  # 纯提示弹窗(消息经环境变量传入,避免引号地狱)
  WP_MSG="$1" /usr/bin/osascript -e 'display dialog (system attribute "WP_MSG") buttons {"好"} default button 1 with title "WordPaper 每日壁纸" with icon note' >/dev/null 2>&1 || true
}
wp_confirm() { # 取消/继续:选「继续」返回 0
  WP_MSG="$1" /usr/bin/osascript -e 'display dialog (system attribute "WP_MSG") buttons {"取消","继续"} default button 2 with title "WordPaper 每日壁纸" with icon note' >/dev/null 2>&1
}
# App Translocation 检测:直接从挂载的 DMG 里双击运行时,macOS 会把 App 拷到只读
# 的随机临时目录运行 —— 应用内更新(rsync 替换 Resources)在那没有写权限,必然失败。
# 明确提示用户先拖进「应用程序」再运行,比静默半残体验好得多。
case "$HERE" in
  *AppTranslocation/*)
    wp_alert "$(printf '这个 WordPaper 是直接从安装盘(DMG)里打开的。\n\n请先把左侧的 WordPaper 拖到右边的「应用程序」文件夹,\n然后从「应用程序」里打开 —— 之后应用内一键更新才能正常工作。')"
    exit 1
    ;;
esac
cd "$RES"

ARCH="$(uname -m)"   # arm64 | x86_64
NODE_VER="v24.19.0"
NODE_DIST="darwin-arm64"; [ "$ARCH" = "x86_64" ] && NODE_DIST="darwin-x64"
SHA_EXPECT="8294b7aa9b03997481c06babf1e8b270c859358f27da57a11509afe537ac381d"
[ "$ARCH" = "x86_64" ] && SHA_EXPECT="d1b5e999db158c62fe8f7267a4476b035d8bd93b1a605bac24a3f0dd166e3316"
RUNTIME_DIR="${WORDPAPER_RUNTIME_DIR:-$HOME/.wordpaper/runtime}"
LOG_DIR="${WORDPAPER_LOG_DIR:-$HOME/Library/Logs/wordpaper}"
mkdir -p "$LOG_DIR"
SELFTEST="${WORDPAPER_SELFTEST:-0}"

ok_sqlite() { "$1" -e "require('node:sqlite')" >/dev/null 2>&1; }

# ── 运行时解析:包内 → 缓存 → 系统 → 下载 ──────────────────────
NODE=""
if [ -x "$RES/bin/node-$ARCH" ] && ok_sqlite "$RES/bin/node-$ARCH"; then NODE="$RES/bin/node-$ARCH"; fi
if [ -z "$NODE" ] && [ -x "$RUNTIME_DIR/node-$ARCH" ] && ok_sqlite "$RUNTIME_DIR/node-$ARCH"; then NODE="$RUNTIME_DIR/node-$ARCH"; fi
if [ -z "$NODE" ]; then
  for c in node /usr/local/bin/node /opt/homebrew/bin/node "$HOME/.nvm/versions/node"/*/bin/node; do
    { [ -x "$(command -v "$c" 2>/dev/null)" ] || [ -x "$c" ]; } || continue
    maj="$("$c" -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)"
    if [ "$maj" -ge 22 ] 2>/dev/null && [ "$maj" -le 24 ] 2>/dev/null && ok_sqlite "$c"; then NODE="$c"; break; fi
  done
fi
[ "${WORDPAPER_FORCE_DOWNLOAD:-0}" = "1" ] && NODE=""   # 测试钩子:强制走下载

if [ -z "$NODE" ]; then
  if [ "$SELFTEST" != "1" ]; then
    wp_confirm "$(printf '首次使用需要下载运行环境(约 40MB,只此一次,之后离线可用)。\n\n来自淘宝 NPM 镜像或 nodejs.org 的官方文件,已做完整性校验。需要联网。')" || exit 1
  fi
  mkdir -p "$RUNTIME_DIR"
  TGZ="$RUNTIME_DIR/node-$NODE_DIST.tar.gz"
  DLG=""
  if [ "$SELFTEST" != "1" ]; then
    WP_MSG="正在下载运行环境…(完成后此提示自动关闭)" /usr/bin/osascript -e 'display dialog (system attribute "WP_MSG") buttons {"请稍候"} default button 1 with title "WordPaper 每日壁纸" giving up after 1800' >/dev/null 2>&1 &
    DLG=$!
  fi
  OK=0
  for BASE in "https://registry.npmmirror.com/-/binary/node" "https://nodejs.org/dist"; do
    echo "下载运行时: $BASE/$NODE_VER/node-$NODE_VER-$NODE_DIST.tar.gz" >>"$LOG_DIR/server.log"
    if curl -fL --connect-timeout 15 --retry 2 -o "$TGZ" "$BASE/$NODE_VER/node-$NODE_VER-$NODE_DIST.tar.gz" 2>>"$LOG_DIR/server.log"; then
      GOT="$(shasum -a 256 "$TGZ" | awk '{print $1}')"
      if [ "$GOT" = "$SHA_EXPECT" ]; then OK=1; break; fi
      echo "SHA256 不匹配: $GOT" >>"$LOG_DIR/server.log"
    fi
  done
  [ -n "$DLG" ] && kill "$DLG" 2>/dev/null
  if [ "$OK" = "1" ]; then
    tar -xzf "$TGZ" -C "$RUNTIME_DIR" "node-$NODE_VER-$NODE_DIST/bin/node"
    mv "$RUNTIME_DIR/node-$NODE_VER-$NODE_DIST/bin/node" "$RUNTIME_DIR/node-$ARCH"
    rm -rf "$RUNTIME_DIR/node-$NODE_VER-$NODE_DIST" "$TGZ"
    chmod +x "$RUNTIME_DIR/node-$ARCH"
    ok_sqlite "$RUNTIME_DIR/node-$ARCH" && NODE="$RUNTIME_DIR/node-$ARCH"
  fi
fi

if [ -z "$NODE" ]; then
  wp_alert "$(printf '运行环境准备失败:请检查网络后重试。\n也可以先到 nodejs.org 免费安装 Node.js(LTS 版),再打开本 App。')"
  open "https://nodejs.org" >/dev/null 2>&1 &
  exit 1
fi

if [ "$SELFTEST" = "1" ]; then echo "SELFTEST OK: NODE=$NODE"; "$NODE" -v; exit 0; fi

# ── 启动时一次性 Bundle 级 ad-hoc 签名自愈(拯救 v2.6.2–v2.7.0 旧更新器升上来的存量包) ──
# 仅在可写本机 .app(排除只读 DMG /Volumes/ 与 AppTranslocation)且存在 Info.plist 时检测。
# 绝不使用 --deep，以完整保留 bin/node-* 的官方 Developer ID 签名与 V8 JIT 权限。
case "$APP_BUNDLE" in
  /Volumes/*|*AppTranslocation/*) ;;
  *.app)
    if [ -x /usr/bin/codesign ] && [ -f "$APP_BUNDLE/Contents/Info.plist" ] && [ -w "$APP_BUNDLE/Contents" ]; then
      if ! /usr/bin/codesign --verify --strict "$APP_BUNDLE" >/dev/null 2>&1; then
        BID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP_BUNDLE/Contents/Info.plist" 2>/dev/null || true)"
        [ -z "$BID" ] && BID="cc.cd.wordpaper.companion"
        for hp in "$APP_BUNDLE/Contents/MacOS/launcher.sh" "$BUNDLE_RES/bin/shazam-align" "$BUNDLE_RES/bin/media-pause" "$BUNDLE_RES/lib/native-bin/shazam-align" "$BUNDLE_RES/lib/native-bin/media-pause"; do
          [ -f "$hp" ] && /usr/bin/codesign --force --sign - "$hp" >/dev/null 2>&1 || true
        done
        /usr/bin/codesign --force --sign - --identifier "$BID" "$APP_BUNDLE" >>"$LOG_DIR/codesign.log" 2>&1 || true
      fi
    fi
    ;;
esac

# ── 包外载荷：当 semver(payload/VERSION) >= semver(bundle/VERSION) 时从包外运行。
#    常规应用内热更新(原生宿主二进制与启动器未变)直接落入 payload/，完全不改 .app 包内字节，
#    从而永久冻结 ad-hoc CDHash，使用户授予的「完全磁盘访问权限」与「自动化权限」长期有效。
#    若用户日后手动拖入更高版本的完整 DMG(bundle/VERSION > payload/VERSION)，则自动回落包内。
semver_ge() {
  local IFS=.
  local a=($1) b=($2) i av bv
  [ "${#a[@]}" -ge 1 ] && [ "${#b[@]}" -ge 1 ] || return 1
  for i in 0 1 2; do
    av="${a[$i]:-0}"; bv="${b[$i]:-0}"
    case "$av$bv" in *[!0-9]*) return 1 ;; esac
    if [ "$av" -gt "$bv" ]; then return 0; fi
    if [ "$av" -lt "$bv" ]; then return 1; fi
  done
  return 0
}
if [ -n "${WORDPAPER_PAYLOAD_DIR:-}" ]; then
  PAYLOAD="$WORDPAPER_PAYLOAD_DIR"
elif [ -n "${WORDPAPER_DATA_DIR:-}" ] && [ "$WORDPAPER_DATA_DIR" != "$HOME/.wordpaper" ]; then
  PAYLOAD="$WORDPAPER_DATA_DIR/payload"
else
  PAYLOAD="$HOME/Library/Application Support/WordPaper/payload"
fi
export WORDPAPER_APP_BUNDLE="$APP_BUNDLE"
export WORDPAPER_BUNDLE_RESOURCES="$BUNDLE_RES"
export WORDPAPER_PAYLOAD_DIR="$PAYLOAD"
PAYLOAD_VER="$(tr -d '[:space:]' < "$PAYLOAD/VERSION" 2>/dev/null || true)"
BUNDLE_VER="$(tr -d '[:space:]' < "$BUNDLE_RES/VERSION" 2>/dev/null || true)"
if [ -f "$PAYLOAD/server.js" ] && [ -f "$PAYLOAD/companion.js" ] \
   && [ -n "$PAYLOAD_VER" ] && [ -n "$BUNDLE_VER" ] \
   && semver_ge "$PAYLOAD_VER" "$BUNDLE_VER"; then
  RES="$PAYLOAD"
  cd "$RES"
fi

# ── 应用内更新旗标:server.js 的 /api/update/apply 替换完 Resources 后写下此文件
#    并自行退出;走到进程尾部的 launcher 看到它,清理后自动重启整个服务链,
#    用户全程只需点一次「一键更新」。─────────────────────────────────
APP_STATE="${WORDPAPER_DATA_DIR:-$HOME/.wordpaper}"
mkdir -p "$APP_STATE"
UPDATE_FLAG="$APP_STATE/update-pending.json"
restart_requested() { [ -f "$UPDATE_FLAG" ]; }
clear_restart_flag() { rm -f "$UPDATE_FLAG" 2>/dev/null; }
# Serialize startup only; an already-running service is reused after this lock.
START_LOCK="$APP_STATE/startup.lock"
release_start_lock() {
  if [ "$(cat "$START_LOCK/pid" 2>/dev/null)" = "$$" ]; then
    rm -f "$START_LOCK/pid"
    rmdir "$START_LOCK" 2>/dev/null || true
  fi
}
LOCKED=0
for _ in $(seq 1 80); do
  if mkdir "$START_LOCK" 2>/dev/null; then echo "$$" >"$START_LOCK/pid"; LOCKED=1; break; fi
  HOLDER="$(cat "$START_LOCK/pid" 2>/dev/null)"
  case "$HOLDER" in
    ''|*[!0-9]*) ;;
    *) if ! kill -0 "$HOLDER" 2>/dev/null; then rm -f "$START_LOCK/pid"; rmdir "$START_LOCK" 2>/dev/null || true; fi ;;
  esac
  sleep 0.25
done
if [ "$LOCKED" != "1" ]; then wp_alert "WordPaper 正在启动，请稍后重试。"; exit 1; fi
trap release_start_lock EXIT
trap 'exit 0' INT TERM

# ── 主服务 + 伴侣 ─────────────────────────────────────────────
export HOST="127.0.0.1"
# 端口挑选:优先用户显式 PORT;否则从 8770 起找可绑定的(macOS AirPlay/sharingd
# 常驻占 8770,IPv6/IPv4 都会被拒)。8771 保留给伴侣。launcher 选定后,server 仍是
# fail-fast 绑定语义(不匹配就起不来,不会静默漂移)。
# Pass "exact" to probe the companion port itself, including 8771.
pick_port() {
  /usr/bin/python3 - "$1" "${2:-main}" <<'PYPORT'
import socket, sys
start = int(sys.argv[1])
exact = sys.argv[2] == "exact"
for port in range(start, min(start + (1 if exact else 30), 65536)):
    if not exact and port == 8771:
        continue
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind(("127.0.0.1", port))
            sock.listen(1)
        except OSError:
            continue
        print(port)
        sys.exit(0)
sys.exit(1)
PYPORT
}
# 端口粘滞:上次选过的口存 ~/.wordpaper/port.json,下次优先复用 — 浏览器书签/已开
# 标签页的 localhost:PORT 在重启后仍然有效(否则每次自动换口,老标签页会 refused)。
wordpaper_up() {
  curl --noproxy '*' -fsS -m 3 "http://127.0.0.1:$1/healthz" 2>/dev/null | /usr/bin/python3 -c 'import sys,json
try:
    d=json.load(sys.stdin)
    valid=d.get("ok") is True and d.get("mode") == "local" and "version" in d
    sys.exit(0 if valid and (sys.argv[1] != "cloud" or d.get("desktopCloud") is True) else 1)
except Exception: sys.exit(1)' "${2:-any}"
}
# Keep the port when upgrading our own bundle. A separate development or
# self-hosted server must not supply the desktop login screen.
previous_bundle_up() {
  local pid cwd_out
  for pid in $(lsof -nP -ti4TCP@127.0.0.1:"$1" -sTCP:LISTEN 2>/dev/null); do
    cwd_out="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null)"
    if printf '%s\n' "$cwd_out" | grep -Fxq "n$RES" \
       || printf '%s\n' "$cwd_out" | grep -Fxq "n$BUNDLE_RES" \
       || printf '%s\n' "$cwd_out" | grep -Fxq "n$PAYLOAD"; then
      return 0
    fi
  done
  return 1
}
PORT_FILE="$APP_STATE/port.json"
if [ -z "${PORT:-}" ]; then
  SAVED="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("port",""))' "$PORT_FILE" 2>/dev/null || true)"
  if [ -n "$SAVED" ] && { wordpaper_up "$SAVED" cloud || previous_bundle_up "$SAVED" || [ "$SAVED" = "$(pick_port "$SAVED")" ]; }; then
    export PORT="$SAVED"
  else
    PICKED="$(pick_port 8770)"
    if [ -z "$PICKED" ]; then
      wp_alert "$(printf '8770~8800 之间找不到可用端口,WordPaper 无法启动。\n请保留端口空间或显式指定环境变量 PORT。')"
      exit 1
    fi
    export PORT="$PICKED"
  fi
  python3 -c 'import json,sys,os; os.makedirs(os.path.dirname(sys.argv[1]), exist_ok=True); json.dump({"port": int(sys.argv[2])}, open(sys.argv[1], "w"))' "$PORT_FILE" "$PORT" 2>/dev/null || true
fi
export WORDPAPER_MODE=local
export WORDPAPER_DESKTOP_CLOUD=1
export WORDPAPER_DATA_DIR="${WORDPAPER_DATA_DIR:-$HOME/.wordpaper}"
export WORDPAPER_COMPANION_ENABLED=1
export WORDPAPER_WEB_ORIGIN="http://localhost:$PORT"
if [ "${WORDPAPER_NATIVE_UI:-0}" = "1" ]; then
  export WORDPAPER_NATIVE_APP_PATH="$(cd "$HERE/../.." && pwd -P)"
fi
COMP_PORT="${WORDPAPER_COMPANION_PORT:-8771}"
# 钉死伴侣端口:server.js 的代理/状态探测和 companion.js 的 bind 都以它为准,
# 不受 companion-config.json 里旧配置影响——否则 launcher 探的口和伴侣绑的口可能不一致。
export WORDPAPER_COMPANION_PORT="$COMP_PORT"
export WORDPAPER_PORT="$COMP_PORT"

native_ready() {
  if [ -n "${WORDPAPER_NATIVE_READY_FILE:-}" ]; then
    local owned=false; [ -n "$SERVER_PID" ] && owned=true
    printf '{"url":"http://localhost:%s","owned":%s}' "$PORT" "$owned" >"$WORDPAPER_NATIVE_READY_FILE.tmp"
    mv "$WORDPAPER_NATIVE_READY_FILE.tmp" "$WORDPAPER_NATIVE_READY_FILE"
  fi
}

SERVER_PID=""
COMP_PID=""
cleanup() {
  [ -n "$COMP_PID" ] && kill "$COMP_PID" 2>/dev/null
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null
  release_start_lock
}
trap cleanup EXIT
trap 'exit 0' INT TERM

server_up() { wordpaper_up "$PORT" cloud; }
companion_up() { curl -fsS -m 3 "http://127.0.0.1:$COMP_PORT/status.json" >/dev/null 2>&1; }
register_native_workspace() {
  [ "${WORDPAPER_NATIVE_UI:-0}" = "1" ] || return 0
  /usr/bin/python3 -c 'import json,sys; print(json.dumps({"appPath":sys.argv[1],"webOrigin":sys.argv[2]}))' "$WORDPAPER_NATIVE_APP_PATH" "$WORDPAPER_WEB_ORIGIN" |
    curl -fsS -m 5 -X POST -H 'Content-Type: application/json' -H 'X-WordPaper-Local: 1' --data-binary @- "http://127.0.0.1:$COMP_PORT/desktop/register" |
    /usr/bin/python3 -c 'import json,sys
try:
    d=json.load(sys.stdin); sys.exit(0 if d.get("ok") is True and d.get("nativeNavigation") == 1 else 1)
except Exception: sys.exit(1)'
}
require_native_workspace() {
  if ! register_native_workspace; then
    wp_alert "桌面入口连接失败。请退出旧版 WordPaper，再重新打开当前 App。"
    exit 1
  fi
}

# Stop only the verified bundle processes bound to this service chain. A Slim
# app may use cached/system Node, so inspect cwd instead of executable paths.
bundle_process() {
  local cwd_out
  cwd_out="$(lsof -a -p "$1" -d cwd -Fn 2>/dev/null)"
  printf '%s\n' "$cwd_out" | grep -q "WordPaper.app/Contents/Resources" \
    || printf '%s\n' "$cwd_out" | grep -Fxq "n$RES" \
    || printf '%s\n' "$cwd_out" | grep -Fxq "n$BUNDLE_RES" \
    || printf '%s\n' "$cwd_out" | grep -Fxq "n$PAYLOAD"
}
# macOS can report an interface-scoped socket as *:port. Probe the address
# Node will bind, then prefer its exact IPv4 owner over coexisting wildcards.
loopback_listeners() {
  local port="$1" owners
  pick_port "$port" exact >/dev/null && return 0
  owners="$(lsof -nP -ti4TCP@127.0.0.1:"$port" -sTCP:LISTEN 2>/dev/null)"
  if [ -n "$owners" ]; then
    echo "$owners"
  elif ! pick_port "$port" exact >/dev/null; then
    lsof -nP -iTCP:"$port" -sTCP:LISTEN -Fpn 2>/dev/null |
      awk -v wildcard="n*:$port" '/^p/ { pid=substr($0,2) } $0==wildcard && !seen[pid]++ { print pid }'
  fi
}
stop_old_bundle_chain() {
  for port in "$PORT" "$COMP_PORT"; do
    for p in $(loopback_listeners "$port"); do
      bundle_process "$p" && kill "$p" 2>/dev/null
    done
  done
}
if wordpaper_up "$PORT"; then
  RUNNING_VER="$(curl -fsS -m 3 "http://127.0.0.1:$PORT/healthz" 2>/dev/null | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')"
  MY_VER="$(cat "$RES/VERSION" 2>/dev/null)"
  if ! server_up || [ "$RUNNING_VER" != "$MY_VER" ]; then
    if previous_bundle_up "$PORT"; then
      stop_old_bundle_chain
      for _ in $(seq 1 40); do wordpaper_up "$PORT" || break; sleep 0.25; done
    fi
    if wordpaper_up "$PORT"; then
      wp_alert "这个端口正由其他版本的 WordPaper 使用。请关闭该服务或让 App 自动选择端口。"
      exit 1
    fi
  fi
fi

# ── 已在运行:再次双击 = 回到应用(真·Mac 应用行为)。
#    没有这一步时,重复双击会让第二个伴侣撞 EADDRINUSE 秒退,
#    从用户看就是「双击图标毫无反应」。─────────────────────────
if server_up && companion_up; then
  require_native_workspace
  if [ "${WORDPAPER_NATIVE_UI:-0}" = "1" ]; then native_ready; else open "http://localhost:$PORT"; fi
  exit 0
fi

# ── 主服务 ──────────────────────────────────────────────────
if ! server_up; then
  clear_restart_flag
  "$NODE" server.js >>"$LOG_DIR/server.log" 2>&1 &
  SERVER_PID=$!
  for _ in $(seq 1 40); do
    server_up && break
    sleep 0.25
  done
fi
if ! server_up; then
  wp_alert "$(printf 'WordPaper 主服务启动失败。\n请把日志文件发给开发者:\n%s/server.log' "$LOG_DIR")"
  exit 1
fi
if [ "${WORDPAPER_SKIP_COMPANION:-0}" = "1" ]; then
  native_ready
  release_start_lock
  echo "server up at :$PORT (companion skipped)"
  wait "$SERVER_PID"
  exit 0
fi

# ── 伴侣端口残留清理。走到这里说明伴侣没在跑或只剩半吊子状态:
#    上次异常退出(断电/强制退出)留下的旧伴侣占着 8771 不放,
#    新伴侣会 bind 失败秒退。只清理由 companion.js 占用的进程。───
STALE="$(loopback_listeners "$COMP_PORT")"
if [ -n "$STALE" ]; then
  for p in $STALE; do
    if bundle_process "$p" && ps -p "$p" -o command= 2>/dev/null | grep -q "companion.js"; then
      kill "$p" 2>/dev/null || true
    else
      wp_alert "$(printf '端口 %s 被其它程序占用,小词灵无法启动。\n请退出占用该端口的程序后重新打开。' "$COMP_PORT")"
      exit 1
    fi
  done
  for _ in $(seq 1 20); do
    [ -z "$(loopback_listeners "$COMP_PORT")" ] && break
    sleep 0.25
  done
fi

# ── 桌面伴侣(小词灵 / 菜单栏图标 / 自动壁纸 / 热键,并打开网页) ─────
"$NODE" companion.js >>"$LOG_DIR/companion.log" 2>&1 &
COMP_PID=$!
sleep 1.5
if ! kill -0 "$COMP_PID" 2>/dev/null; then
  wp_alert "$(printf '小词灵启动失败。\n请把日志文件发给开发者:\n%s/companion.log' "$LOG_DIR")"
  exit 1
fi
require_native_workspace
native_ready
release_start_lock
# ── wait server(核心守护循环)──────────────────────────────────
# 生命周期以主 server 为准:server 正常退出(应用内更新落旗标 / 菜单栏「退出」/
# SIGTERM),伴侣靠 companion.js 的 follow-server 在数秒内跟随退出;这里
# wait 的是 SERVER_PID 而非 COMP_PID —— 旧版等伴侣,但更新后只有 server 退,
# 伴侣不死 → launcher 永远等不到 → 重启旗标永远没人处理(「点了更新没反应」
# 的根因)。server 死后最多再给伴侣 15s 收尾,超时强杀,防止孤儿图标。
if [ -n "$SERVER_PID" ]; then
  wait "$SERVER_PID"
else
  # server 已在跑(同版本、只缺伴侣的半死状态):等它退出,不要误杀新伴侣
  while server_up; do sleep 2; done
fi
echo "server exited; waiting for companion to follow" >>"$LOG_DIR/server.log"
for _ in $(seq 1 60); do
  kill -0 "$COMP_PID" 2>/dev/null || break
  sleep 0.25
done
if kill -0 "$COMP_PID" 2>/dev/null; then
  kill "$COMP_PID" 2>/dev/null
  sleep 1
  kill -9 "$COMP_PID" 2>/dev/null
fi
# 服务链退出后:若是应用内更新的预期退出(UPDATE_FLAG 在),exec 重入本脚本,
# 重新走一遍完整启动流程(含版本闸门 + 端口清理 + 小词灵复活)。
if restart_requested; then
  # Cocoa must leave its old executable image before LaunchServices starts the
  # replacement. Keep the success marker until the new App starts its service.
  if [ "${WORDPAPER_NATIVE_UI:-0}" = "1" ] && /usr/bin/python3 -c 'import json,sys
try: sys.exit(0 if json.load(open(sys.argv[1])).get("nativeReplaced") is True else 1)
except Exception: sys.exit(1)' "$UPDATE_FLAG"; then
    echo "update applied: restarting native App" >>"$LOG_DIR/server.log"
    exit 75
  fi
  clear_restart_flag
  echo "update applied: restarting service chain" >>"$LOG_DIR/server.log"
  for _ in $(seq 1 20); do server_up || break; sleep 0.25; done
  exec "$0"
fi
