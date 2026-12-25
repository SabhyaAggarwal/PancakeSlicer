configure() {
  local linker=()
  if command -v ld.lld >/dev/null; then
    linker=(-DCMAKE_EXE_LINKER_FLAGS=-fuse-ld=lld -DCMAKE_SHARED_LINKER_FLAGS=-fuse-ld=lld)
  fi
  cmake -S engine -B build-native -G 'Ninja Multi-Config' "${common[@]}" "${launcher[@]}" "${linker[@]}"
}
