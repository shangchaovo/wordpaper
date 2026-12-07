#!/bin/bash
# Deploy the working tree to the local WordPaper.app WITHOUT touching the signed bundle.
# Code goes to ~/Library/Application Support/WordPaper/payload (picked up by the launcher),
# so macOS privacy grants (Full Disk Access) survive every deploy.
set -euo pipefail
cd "$(dirname "$0")/.."
APP="/Applications/WordPaper.app"
PAYLOAD="${WORDPAPER_PAYLOAD_DIR:-$HOME/Library/Application Support/WordPaper/payload}"
mkdir -p "$PAYLOAD/bin"
for f in server.js companion.js package.json index.html login.html connect.html pet-chat.html pet-sentence.html desktop-live-wallpaper.html; do
  [ -f "$f" ] && cp -f "$f" "$PAYLOAD/$f"
done
cp -f "$APP/Contents/Resources/VERSION" "$PAYLOAD/VERSION"   # must match bundle VERSION
for d in lib css js data assets; do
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
