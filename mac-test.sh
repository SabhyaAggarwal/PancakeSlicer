#!/bin/bash
set -euo pipefail
dir="$HOME/pancake-mac-test"
base=https://github.com/ZimengXiong/PancakeSlicer/releases/download/v0.5.11
kit=https://raw.githubusercontent.com/SabhyaAggarwal/PancakeSlicer/mac-test-kit/kit.tar.gz
rm -rf "$dir"; mkdir -p "$dir/kit"; cd "$dir"
echo "Downloading the patch..."
curl -fL --progress-bar "$kit" | tar xz -C kit
for arch in arm64 x64; do
  echo "Downloading PancakeSlicer 0.5.11 for $arch..."
  curl -fL --progress-bar -o "$arch.zip" "$base/PancakeSlicer-0.5.11-mac-$arch.zip"
  mkdir "$arch"; ditto -x -k "$arch.zip" "$arch"; rm "$arch.zip"
  res="$arch/PancakeSlicer.app/Contents/Resources"
  cp kit/app.asar "$res/app.asar"
  rm -rf "$res/web"; cp -R kit/web "$res/web"
  xattr -cr "$arch/PancakeSlicer.app"
  codesign --force --deep --sign - "$arch/PancakeSlicer.app" 2>/dev/null
done
echo
echo "Ready in $dir. Quit PancakeSlicer if it is open, then test one app at a time:"
echo "  open $dir/x64/PancakeSlicer.app"
echo "  open $dir/arm64/PancakeSlicer.app"
