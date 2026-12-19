#!/usr/bin/env bash
set -euo pipefail
umask 022
export LC_ALL=C
[[ $# == 2 ]] || { echo 'Usage: stage-cli-download.sh VERIFIED_RELEASE_BUILD NEW_ASSET_DIR' >&2; exit 2; }
build=$(realpath -- "$1")
out=$(realpath -m -- "$2")
archive="$build/open-etf-agent.tar.gz"
receipt="$build/release.receipt"
[[ -f "$archive" && -f "$receipt" && -f "$build/SHA256SUMS" ]]
actual=$(sha256sum -- "$archive")
digest=${actual%% *}
[[ $(cat "$build/SHA256SUMS") == "$digest  open-etf-agent.tar.gz" ]] ||
  { echo 'Release build checksum mismatch.' >&2; exit 1; }
tar -xOzf "$archive" release.receipt | cmp -s "$receipt" - ||
  { echo 'Embedded release receipt mismatch.' >&2; exit 1; }
grep -Fxq 'platform=linux/x64' "$receipt" &&
  grep -Fxq 'node=26.15.1' "$receipt" &&
  grep -Eq '^version=(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$' "$receipt" ||
  { echo 'No installer package defined for this build.' >&2; exit 1; }
mkdir -- "$out" # Refuse an existing directory, including a prior staged package.
asset=fundlix-linux-x64.tar.gz
cp -- "$archive" "$out/$asset"
printf '%s  %s\n' "$digest" "$asset" > "$out/SHA256SUMS"
printf 'Staged and checksum-verified: %s, SHA256SUMS. Nothing was published.\n' "$asset"
