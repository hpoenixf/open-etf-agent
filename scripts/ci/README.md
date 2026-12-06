# Runtime Verify shards

The hosted Verify workflow partitions exactly `test/*.test.mjs`, the same
top-level glob as `npm test`. Each shard has a fresh checkout and keeps Node's
file concurrency at 1 because several CLI tests rebuild the shared `dist/`
tree. The `runtime` check succeeds only when every shard succeeds. Ordinary
`npm test` remains serial and unchanged.

The weight file contains observed wall time per file, rounded in milliseconds.
Slow files are assigned first to the lightest shard. New files still run using
a fallback weight. Deleted files' weights do not schedule a test.

To refresh the weights, collect one complete run on the pinned Node release
after installing and building, with no real provider or database configured:

```sh
node --test --test-concurrency=1 \
  --test-reporter=./scripts/ci/runtime-suite-timing.mjs --test-reporter-destination=runtime-timing.jsonl \
  --test-reporter=spec --test-reporter-destination=stdout test/*.test.mjs
```

Create `runtime-suite-weights.json` from the timing rows' `path` and
`milliseconds` fields, sorted by path. Verify that the rows list the same test
files as the complete suite with no duplicates. Compare actual GitHub job
durations and test totals to the previous serial run; predicted shard loads
and one-machine pilot timings do not measure hosted CI wall time.
