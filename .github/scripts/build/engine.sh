#!/usr/bin/env bash
set -euo pipefail
os=$1 arch=$2 mode=${3:-}
common=(-DCMAKE_BUILD_TYPE=Release -DSLIC3R_GUI=OFF -DSLIC3R_CAD=OFF -DBUILD_TESTS=OFF -DSLIC3R_BUILD_SLICE_TOOL=ON -DDEP_BUILD_DIR="$PWD/engine/deps/build")
if [ "$os" = win ] && command -v sccache >/dev/null; then
  launcher=(-DCMAKE_C_COMPILER_LAUNCHER=sccache -DCMAKE_CXX_COMPILER_LAUNCHER=sccache)
elif command -v ccache >/dev/null; then
  launcher=(-DCMAKE_C_COMPILER_LAUNCHER=ccache -DCMAKE_CXX_COMPILER_LAUNCHER=ccache)
else
  launcher=()
fi
source "$(dirname "$0")/engine-$os.sh"
configure "$arch"
[ "$mode" = --configure-only ] && exit 0
if [ "$os" = win ] && command -v sccache >/dev/null; then
  sccache --zero-stats || true
elif command -v ccache >/dev/null; then
  ccache --max-size=2G
  ccache -z || true
fi
status=0
cmake --build build-native --config Release --target nonplanar_slice_tool --parallel -- -k 0 || status=$?
if [ "$os" = win ] && command -v sccache >/dev/null; then
  sccache --show-stats || true
  sccache --stop-server || true
elif command -v ccache >/dev/null; then
  ccache -s || true
fi
[ "$status" = 0 ] || exit "$status"
mkdir -p build-native/tool
find build-native/tests/fff_print -path '*Release*' -type f \( -name nonplanar_slice_tool -o -name nonplanar_slice_tool.exe \) \
  -exec cp {} build-native/tool/ \;
ls -la build-native/tool
[ -n "$(ls build-native/tool)" ]
