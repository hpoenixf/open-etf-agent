# Independent semantic evaluator

## Fixed baseline and scope

Base: `hpoenixf/open-etf-agent` main
`7f2c9676e4505493617a1d62719f165d14b841f3`, stable package 1.0.23.
Candidate: `wip/main-agent-v138-semantic-evaluation`.
The requested provisional 1.0.37 becomes 1.0.38 because an existing owner-memory
WIP already occupied 1.0.34 and the five new candidates were shifted together.

Primary owner: offline semantic evaluation. Reuse the existing saved reports,
revision/source hashes and replay; do not rerun the Agent, add a second report
store, change publication, or make Python/framework dependencies mandatory.
The approximately ten-hour engineering plan covers frozen sample contracts,
process/protocol isolation, a real optional DeepEval adapter, CLI integration,
focused counterexamples and one end-to-end acceptance. This is a scope budget,
not a claim about elapsed work time.

## Requirements

1. Only explicitly approved frozen samples can reach the subprocess. Exact
   approved bytes and per-answer/source hashes bind every evaluation.
2. DeepEval runs as an independently installed Python process; its absence,
   crashes, timeouts and malformed responses cannot affect Agent/replay.
3. Answer relevance and grounding against cited pages have a common schema.
   Missing cases, skips, unavailable evaluators and scored failures keep their
   original identities and independently reviewable denominators.
4. Scripted acceptance is explicitly unreviewed; real judge mode needs separate
   external-export approval and an evaluator-only credential.
5. The public CLI reaches the same API; the optional worker is included by the
   existing build. Only synthetic examples are committed.

## Ownership

Own `src/semantic-evaluation*`, `src/semantic-eval-cli.mjs`,
`test/semantic-evaluation*`, this proposal and the corresponding documentation.
The only shared edit is the two opt-in subcommands in `src/public-eval-cli.mjs`.
No package/lockfile, Runtime, Session, knowledge reader or GUI edits.

## Acceptance and limits

The native four-case replay is frozen once, evaluated by the installed
DeepEval 4.3.7 metrics, then reread unchanged after missing/crashing workers.
A new native Agent case must still complete. Direct tests additionally cover
approval/hash changes, skips/denominators, timeout, invalid metrics and a
controlled HTTP judge returning below-threshold verdicts.

Live external judge semantic quality, real private data, production accounts,
Ragas and hosted deployment remain unverified/out of this candidate. Stable
README/version catalogs stay on the released version. Only this WIP can be
updated, without force; no main merge, tag, release, article publication or
deployment is authorized.
