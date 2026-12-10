#!/bin/bash
# Deploy the working tree to the local WordPaper.app WITHOUT touching the signed bundle.
# Code goes to ~/Library/Application Support/WordPaper/payload (picked up by the launcher),
# so macOS privacy grants (Full Disk Access) survive every deploy.
set -euo pipefail
cd "$(dirname "$0")/.."
APP="/Applications/WordPaper.app"
PAYLOAD="${WORDPAPER_PAYLOAD_DIR:-$HOME/Library/Application Support/WordPaper/payload}"
mkdir -p "$PAYLOAD/bin"
MANIFEST_FILES=$(node -e "const m=JSON.parse(require('fs').readFileSync('lib/payload-manifest.json','utf8'));console.log(m.payloadFiles.filter(f=>f!=='VERSION').join(' '))" 2>/dev/null || echo "server.js companion.js package.json index.html login.html connect.html pet-chat.html pet-sentence.html desktop-live-wallpaper.html")
MANIFEST_DIRS=$(node -e "const m=JSON.parse(require('fs').readFileSync('lib/payload-manifest.json','utf8'));console.log(m.payloadDirs.join(' '))" 2>/dev/null || echo "lib css js data assets")
for f in $MANIFEST_FILES; do
  [ -f "$f" ] && cp -f "$f" "$PAYLOAD/$f"
done
cp -f "$APP/Contents/Resources/VERSION" "$PAYLOAD/VERSION"   # must match bundle VERSION
for d in $MANIFEST_DIRS; do
  [ -d "$d" ] && rsync -a --delete "$d/" "$PAYLOAD/$d/"
done
if [ ! -x "$PAYLOAD/bin/shazam-align" ] || [ scripts/shazam-align.swift -nt "$PAYLOAD/bin/shazam-align" ]; then
  swiftc -O scripts/shazam-align.swift -o "$PAYLOAD/bin/shazam-align"
fi
if [ ! -x "$PAYLOAD/bin/media-pause" ] || [ scripts/media-pause.swift -nt "$PAYLOAD/bin/media-pause" ]; then
  swiftc -O scripts/media-pause.swift -o "$PAYLOAD/bin/media-pause"
fi
osascript -e 'tell application "WordPaper" to quit' >/dev/null 2>&1 || true
sleep 1
pkill -f '/Applications/WordPaper\.app/Contents/(MacOS|Resources)' >/dev/null 2>&1 || true
sleep 0.6
open -a "$APP"
echo "Deployed to $PAYLOAD (bundle untouched)"
