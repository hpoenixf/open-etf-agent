#!/usr/bin/env bash
set -euo pipefail
umask 022
[[ $# == 4 ]] || { printf 'usage: %s GIT_CHECKOUT FULL_COMMIT EXPECTED_TREE EMPTY_OUTPUT_DIRECTORY\n' "$0" >&2; exit 2; }
repo=$(realpath "$1"); commit=$2; tree=$3; out=$(realpath -m "$4")
[[ "$commit" =~ ^[0-9a-f]{40}$ && "$tree" =~ ^[0-9a-f]{40}$ ]]
[[ $(git -C "$repo" rev-parse "$commit^{commit}") == "$commit" ]]
[[ $(git -C "$repo" rev-parse "$commit^{tree}") == "$tree" ]]
mkdir "$out" # fail rather than mixing old artifacts with this build
mkdir "$out/source"
git -C "$repo" archive "$commit" | tar xf - -C "$out/source"
(
  cd "$out/source"
  node_version=$(node -p 'process.versions.node')
  [[ "$node_version" == '26.15.1' ]]
  npm_version=$(npm --version)
  version=$(node -p 'require("./package.json").version')
  npm ci --ignore-scripts --no-audit --no-fund
  npm run build
  node scripts/browser-assets.mjs --check
  npm prune --omit=dev --ignore-scripts --no-audit --no-fund
  node dist/src/cli.mjs --case document-compare --output "$out/smoke-runs" > "$out/cli-smoke.txt" 2>&1
  node --input-type=module -e 'import { readFileSync } from "node:fs"; const r = JSON.parse(readFileSync(process.argv[1], "utf8")); if (r.mode !== "fixture" || !r.cases?.length || r.cases.some(c => c.status !== "completed")) process.exit(1);' "$out/cli-smoke.txt"
  lock=$(sha256sum package-lock.json | cut -d' ' -f1)
  printf 'version=%s\ncommit=%s\ntree=%s\nnode=%s\nnpm=%s\nplatform=%s\nlock_sha256=%s\n' \
     "$version" "$commit" "$tree" "$node_version" "$npm_version" "$(node -p 'process.platform + "/" + process.arch')" "$lock" > release.receipt
  # Evaluation replay is a source-checkout command. Keep runtime/demo fixtures
  # and the low-level evaluate command; omit evaluation-only tooling and input.
  evaluation_only=(
    --exclude=dist/src/public-eval-cli.mjs
    --exclude=dist/src/eval-replay.mjs
    --exclude=dist/src/eval-observation.mjs
    --exclude=dist/src/live-evaluation-export.mjs
    --exclude=dist/fixtures/report-review-cases.json
  )
  # Rewrite only the staged manifest. Source-only developer commands and
  # evaluation replay are not advertised by an archive without those files.
  node --input-type=module <<'JS'
import { readFileSync, statSync, writeFileSync } from 'node:fs';
const file = 'package.json';
const manifest = JSON.parse(readFileSync(file, 'utf8'));
const runtime = {};
for (const [alias, command] of Object.entries(manifest.scripts)) {
  if (alias === 'eval') continue; // source-only evaluation replay
  const source = /^node (src\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:mjs|mts))$/i.exec(command)?.[1];
  if (!source) continue;
  const target = 'dist/' + source;
  if (!statSync(target).isFile()) throw new Error('Missing archive CLI target: ' + alias);
  runtime[alias] = 'node ' + target;
}
for (const required of ['agent', 'research', 'workspace', 'gui']) {
  if (!Object.hasOwn(runtime, required)) throw new Error('Missing archive CLI alias: ' + required);
}
manifest.scripts = runtime;
writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
JS
  # Ship only build outputs, runtime dependencies, and required package metadata.
  tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner "${evaluation_only[@]}" -cf - \
    dist node_modules package.json package-lock.json release.receipt | gzip -n > "$out/open-etf-agent.tar.gz"
  cp release.receipt "$out/"
)
(cd "$out" && sha256sum open-etf-agent.tar.gz > SHA256SUMS)
