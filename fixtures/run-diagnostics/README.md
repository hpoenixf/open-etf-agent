# Synthetic diagnostic inputs

`fixed-events.json` is constructed public metadata, not an original user log.
It models intent selection, evidence lookup, model spans, a committed first
section and finalization. `scenarios.mjs` also produces queued and unknown
outcome cases. Every identity, timestamp and duration is synthetic.

```bash
node src/run-diagnostics-cli.mjs replay --input fixtures/run-diagnostics/fixed-events.json
node scripts/acceptance/v144-run-diagnostics.mjs
```

The acceptance script uses `project.mjs` to create an actual local original
Project/Session/Worker, with a fixture gateway and synthetic source text. The
generated project and its logs remain in the temporary directory; they are not
committed. Only a redacted receipt is exported. An existing production store
environment causes the synthetic creator to refuse before creating a project.
