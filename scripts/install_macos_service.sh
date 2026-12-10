#!/bin/zsh
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd)"
project_dir="$(cd "$script_dir/.." && pwd)"
node_path="$(command -v node || true)"

if [[ -z "$node_path" ]]; then
  echo "没有找到 Node.js，请先安装 Node >= 22.23.2（支持内置 node:sqlite）。" >&2
  exit 1
fi

if ! "$node_path" -e '
  const [maj, min, pat] = process.versions.node.split(".").map(Number);
  const ok = maj > 22 || (maj === 22 && (min > 23 || (min === 23 && pat >= 2)));
  process.exit(ok ? 0 : 1);
' >/dev/null 2>&1; then
  echo "当前 Node 版本过低：$($node_path --version)（需要 Node >= 22.23.2 且支持 node:sqlite）" >&2
  exit 1
fi
if ! "$node_path" -e "require('node:sqlite')" >/dev/null 2>&1; then
  echo "当前 Node 未提供 node:sqlite，请升级到支持内置 SQLite 的 Node >= 22.23.2。" >&2
  exit 1
fi

data_dir="${WORDPAPER_DATA_DIR:-$HOME/.wordpaper}"
log_dir="$HOME/Library/Logs/wordpaper"
log_path="$log_dir/server.log"
template="$project_dir/launchd/com.daily-wallpaper.server.plist"
target="$HOME/Library/LaunchAgents/com.wordpaper.server.plist"

mkdir -p "$data_dir" "$log_dir" "$(dirname "$target")"

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/|/\\|/g'
}

node_xml="$(xml_escape "$node_path")"
node_dir_xml="$(xml_escape "$(dirname "$node_path")")"
project_xml="$(xml_escape "$project_dir")"
data_xml="$(xml_escape "$data_dir")"
log_xml="$(xml_escape "$log_path")"

if [[ -f "$template" ]]; then
  sed \
    -e "s|__NODE_PATH__|$node_xml|g" \
    -e "s|__NODE_DIR__|$node_dir_xml|g" \
    -e "s|__PROJECT_DIR__|$project_xml|g" \
    -e "s|__DATA_DIR__|$data_xml|g" \
    -e "s|__LOG_PATH__|$log_xml|g" \
    "$template" > "$target"
else
  cat > "$target" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.wordpaper.server</string>
    <key>ProgramArguments</key>
    <array>
        <string>${node_xml}</string>
        <string>${project_xml}/server.js</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PORT</key><string>8770</string>
        <key>HOST</key><string>127.0.0.1</string>
        <key>WORDPAPER_MODE</key><string>local</string>
        <key>WORDPAPER_DATA_DIR</key><string>${data_xml}</string>
        <key>WORDPAPER_COMPANION_AUTOSTART</key><string>1</string>
        <key>PATH</key><string>${node_dir_xml}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    </dict>
    <key>WorkingDirectory</key>
    <string>${project_xml}</string>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key>
    <dict><key>SuccessfulExit</key><false/><key>Crashed</key><true/></dict>
    <key>ThrottleInterval</key><integer>10</integer>
    <key>StandardOutPath</key><string>${log_xml}</string>
    <key>StandardErrorPath</key><string>${log_xml}</string>
</dict>
</plist>
PLIST
fi

plutil -lint "$target"
launchctl bootout "gui/$UID" "$target" 2>/dev/null || true
launchctl bootstrap "gui/$UID" "$target"
launchctl enable "gui/$UID/com.wordpaper.server"

echo "WordPaper 已安装为当前用户的登录服务。"
echo "地址：http://localhost:8770"
echo "数据：$data_dir"
echo "日志：$log_path"
