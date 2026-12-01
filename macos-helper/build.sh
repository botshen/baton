#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "${SCRIPT_DIR}/bin"

swiftc -O \
  -target arm64-apple-macosx14.0 \
  "${SCRIPT_DIR}/baton-voice.swift" \
  -Xlinker -sectcreate \
  -Xlinker __TEXT \
  -Xlinker __info_plist \
  -Xlinker "${SCRIPT_DIR}/Info.plist" \
  -framework AVFoundation \
  -framework Speech \
  -framework CoreAudio \
  -o "${SCRIPT_DIR}/bin/baton-voice"

codesign --force --sign - --identifier dev.baton.app.voice-helper "${SCRIPT_DIR}/bin/baton-voice" >/dev/null 2>&1 || true
chmod +x "${SCRIPT_DIR}/bin/baton-voice"
echo "Built ${SCRIPT_DIR}/bin/baton-voice"
