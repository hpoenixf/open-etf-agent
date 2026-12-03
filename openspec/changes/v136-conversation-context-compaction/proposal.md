# v1.0.36: pressure-driven completed conversation input

Common baseline: `7f2c9676e4505493617a1d62719f165d14b841f3` (Open v1.0.23).
The requested temporary v1.0.35 number moved to v1.0.36 because the preceding
v1.0.34 slot was already occupied; this candidate does not change release metadata.

Existing `compaction.mjs` already compresses approved complete Main tool groups,
with exact source references and request-pressure gating. Reuse that mechanism.
The gap is previous completed conversational answers: the default followup
projection always truncates at 600/1400 bytes and four turns, without observing
the current input capacity or retaining per-turn identities.

Add an opt-in history-reference contract to Conversation and Task, a compact
Session hash binding, and an answer-only working-input projection in Runtime.
Resolve original conversation/publication bytes read-only. Reuse current result
fitting and final raw/encoded capacity admission. Keep all original user requests
and citation IDs exact; never remove current protocol groups. Summaries are
verbatim excerpts with recoverable offsets and fingerprints, not a new source.

Private Main Run behavior was consulted for capacity provenance, exact protocol
groups, unchanged source owners and derived-summary authority. No private GUI,
private implementation source, actual holdings, provider credential or raw log
is included. Work is independent of v1.0.24 recovery and the other candidates.
