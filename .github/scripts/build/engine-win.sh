configure() {
  export PATH="$(dirname "$(command -v cl)"):$PATH"
  local linker=()
  if ! command -v lld-link >/dev/null; then
    for d in "/c/Program Files/LLVM/bin" "${VCToolsInstallDir:+$(cygpath -u "$VCToolsInstallDir")/../../Llvm/x64/bin}"; do
      if [ -n "$d" ] && [ -x "$d/lld-link.exe" ]; then export PATH="$d:$PATH"; break; fi
    done
  fi
  if command -v lld-link >/dev/null; then
    linker=(-DCMAKE_LINKER=lld-link)
  fi
  cmake -S engine -B build-native -G 'Ninja Multi-Config' -DCMAKE_C_COMPILER=cl -DCMAKE_CXX_COMPILER=cl \
    "${common[@]}" "${launcher[@]}" "${linker[@]}" -DSLIC3R_PCH=OFF -DSLIC3R_MSVC_PDB=OFF -DSLIC3R_MSVC_LTCG=OFF
}
