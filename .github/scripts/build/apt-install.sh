#!/usr/bin/env bash
set -euo pipefail
pkgs=()
for arg in "$@"; do
  case "$arg" in
    --engine-libs)
      pkgs+=(libcurl4-openssl-dev libssl-dev libgl-dev libdbus-1-dev libfontconfig1-dev libfreetype-dev libx11-dev
        libudev-dev libva-dev libjpeg-turbo8-dev liblzma-dev libxkbcommon-dev libwayland-dev libegl-dev) ;;
    --deps-tools)
      pkgs+=(autoconf automake libtool texinfo nasm yasm gettext) ;;
    *) pkgs+=("$arg") ;;
  esac
done
opts=(-o Acquire::Retries=5 -o Acquire::http::Timeout=30)
for attempt in 1 2 3; do
  if sudo apt-get "${opts[@]}" update && sudo apt-get "${opts[@]}" install -y --no-install-recommends "${pkgs[@]}"; then exit 0; fi
  echo "apt attempt $attempt failed; retrying in $((attempt * 20)) s" >&2
  sleep $((attempt * 20))
done
exit 1
