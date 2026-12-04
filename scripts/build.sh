#!/bin/bash
# Compile wCLAUDE, le signe (sign_app.sh, certificat stable) et l'installe dans ~/Applications/Applications Personnelles.
# NO_INSTALL=1 : s'arrête après la signature (dist/…/wCLAUDE.app).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS="/Volumes/OWC 6To/TAF/DEV/_TOOLS"
DEST="$HOME/Applications/Applications Personnelles"
cd "$ROOT"

echo "▸ Outil Trousseau (Swift)"
swiftc -O -target arm64-apple-macos13 helper/keychain.swift -o app/bin/wCLAUDE

echo "▸ Dépendances"
[ -d node_modules/electron/dist/Electron.app ] || { npm ci; node node_modules/electron/install.js; }

echo "▸ Paquet"
APP="$(node scripts/package.mjs | tail -1)"

echo "▸ Signature de l'outil Trousseau, puis de l'appli"
HELPER="$APP/Contents/Resources/app/app/bin/wCLAUDE"
SIGN_RUNTIME=1 "/Volumes/OWC 6To/TAF/DEV/_TOOLS/sign_binary.sh" "$HELPER" fr.stephan.wclaude.keychain
"$TOOLS/sign_app.sh" "$APP"

[ "${NO_INSTALL:-0}" = 1 ] && { echo "$APP"; exit 0; }

echo "▸ Installation dans $DEST"
osascript -e 'tell application id "fr.stephan.wclaude" to quit' >/dev/null 2>&1 || true
for _ in $(seq 1 40); do pgrep -f "$DEST/wCLAUDE.app/Contents/MacOS/wCLAUDE" >/dev/null || break; sleep 0.25; done
mkdir -p "$DEST"
rm -rf "$DEST/wCLAUDE.app"
ditto "$APP" "$DEST/wCLAUDE.app"
echo "✓ $DEST/wCLAUDE.app"
