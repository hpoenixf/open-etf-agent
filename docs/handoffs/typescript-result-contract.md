# TypeScript ResultRef and evidence boundaries

The pure [ResultRef contract](../../src/artifacts/result-contract.mts) validates
source and child-derived identity, bounded comparison rows, and the frozen
report reference basis. The old [Result store](../../src/results.mjs) exports
and filesystem ownership stay unchanged. Records, archive hashes, source ordering,
scope checks and the refusal of derived references as original evidence remain
unchanged. Cold readback only verifies persisted data; it does not dispatch tools.
