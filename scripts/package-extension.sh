#!/usr/bin/env bash
# Build dist/asl-class-captions-extension.zip for judges (unzip, then Load unpacked).
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p 'require("./extension/manifest.json").version')
mkdir -p dist
out="dist/asl-class-captions-extension-${version}.zip"
rm -f "$out"
(cd extension && zip -qr "../$out" . -x '.*')
echo "wrote $out"
unzip -l "$out" | tail -1
