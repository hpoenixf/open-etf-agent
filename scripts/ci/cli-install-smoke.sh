#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# == 1 ]] || { echo 'Usage: cli-install-smoke.sh VERIFIED_RELEASE_BUILD' >&2; exit 2; }
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
build=$(realpath -- "$1")
home=$(mktemp -d -- "$PWD/.fundlix-cli-test.XXXXXXXX")
trap 'rm -rf -- "$home"' EXIT
mkdir -- "$home/user-home" "$home/work" "$home/install" "$home/missing" "$home/rejected" "$home/corrupt" "$home/stubs" "$home/downloaded"
bash "$repo/scripts/deploy/stage-cli-download.sh" "$build" "$home/assets"
version="v$(sed -n 's/^version=//p' "$build/release.receipt")"
asset=fundlix-linux-x64.tar.gz
(cd "$home/assets" && sha256sum --check SHA256SUMS)
printf 'unchanged shell profile\n' > "$home/user-home/.bashrc"
mkdir -- "$home/install/v0.0.0"
printf 'retained version\n' > "$home/install/v0.0.0/sentinel"
install() { env -i PATH="$PATH" HOME="$home/user-home" LANG=C bash "$repo/install.sh" --version "$version" "$@"; }
must_fail() {
  local message=$1
  shift
  if "$@" > "$home/failure.stdout" 2> "$home/failure.stderr"; then
    echo 'Expected installer to stop.' >&2
    exit 1
  fi
  grep -Fq "$message" "$home/failure.stderr"
}
install --prefix "$home/install" --from-local "$home/assets"
dest="$home/install/$version"
test -x "$dest/bin/fundlix"
test ! -e "$dest/src"
test ! -e "$dest/node_modules/typescript"
test "$(cat "$home/user-home/.bashrc")" = 'unchanged shell profile'
test "$(cat "$home/install/v0.0.0/sentinel")" = 'retained version'
test "$("$dest/bin/fundlix" --version)" = "Fundlix ${version#v}"
cmp "$dest/install.sha256" "$home/assets/SHA256SUMS"
must_fail 'Version already installed' install --prefix "$home/install" --from-local "$home/assets"
cmp "$dest/install.sha256" "$home/assets/SHA256SUMS"
(
  cd "$home/work"
  run() {
    env -i PATH="$PATH" HOME="$home/user-home" LANG=C NODE_OPTIONS=--no-experimental-sqlite \
      "$dest/bin/fundlix" "$@"
  }
  run agent --case document-compare --output "$home/runs" > "$home/demo.json"
  run research --help | grep -Fq 'run ask --project DIR'
  run cashfloor --json --input "$dest/dist/fixtures/wealth-life/cashfloor-opening-funding.v1.json" > "$home/cashfloor.json"
  node --input-type=module -e '
    import assert from "node:assert/strict";
    import { createHash } from "node:crypto";
    import { readFileSync } from "node:fs";
    import { join } from "node:path";
    const forecast = JSON.parse(readFileSync(process.argv[2], "utf8"));
    assert.equal(forecast.monthlyAdditional, "1500.00");
    assert.equal(forecast.months.length, 12);
    const report = JSON.parse(readFileSync(process.argv[1], "utf8"));
    assert.equal(report.mode, "fixture");
    assert.equal(report.cases.length, 4);
    for (const result of report.cases) {
      assert.equal(result.status, "completed");
      const data = readFileSync(join(result.directory, "report.md"));
      assert.equal(createHash("sha256").update(data).digest("hex"), result.receipt.sha256);
    }
  ' "$home/demo.json" "$home/cashfloor.json"
)
cp -- "$home/assets/$asset" "$home/corrupt/$asset"
printf '%064d  %s\n' 0 "$asset" > "$home/corrupt/SHA256SUMS"
must_fail 'SHA-256 mismatch' install --prefix "$home/rejected" --from-local "$home/corrupt"
test -z "$(ls -A -- "$home/rejected")"
cat > "$home/stubs/curl" <<'CURL'
#!/usr/bin/env bash
set -euo pipefail
url=${!#}
printf '%s\n' "$url" >> "$REQUEST_LOG"
[[ -n "${MOCK_ASSETS:-}" ]] || exit 22
while (( $# )); do
  if [[ "$1" == --output ]]; then
    cp -- "$MOCK_ASSETS/${url##*/}" "$2"
    exit 0
  fi
  shift
done
exit 22
CURL
chmod u+x -- "$home/stubs/curl"
must_fail 'Verified assets are unavailable' env -i PATH="$home/stubs:$PATH" \
  HOME="$home/user-home" REQUEST_LOG="$home/remote-url" bash "$repo/install.sh" \
  --version "$version" --prefix "$home/missing"
test "$(cat "$home/remote-url")" = "https://github.com/hpoenixf/fundlix/releases/download/$version/SHA256SUMS"
test -z "$(ls -A -- "$home/missing")"
env -i PATH="$home/stubs:$PATH" HOME="$home/user-home" REQUEST_LOG="$home/download-urls" \
  MOCK_ASSETS="$home/assets" bash "$repo/install.sh" --version "$version" --prefix "$home/downloaded"
printf '%s\n' "https://github.com/hpoenixf/fundlix/releases/download/$version/SHA256SUMS" \
  "https://github.com/hpoenixf/fundlix/releases/download/$version/$asset" | cmp - "$home/download-urls"
cmp "$home/assets/SHA256SUMS" "$home/downloaded/$version/install.sha256"
must_fail 'Set an exact release tag' bash "$repo/install.sh" --version latest
printf 'Installed offline CLI: 4 verified reports, Research help and a 12-month cashfloor; fixed HTTPS URLs passed with simulated delivery. Checksum mismatch, missing release assets, latest, and version overwrite refused. No keys, updates, or registry calls.\n'
