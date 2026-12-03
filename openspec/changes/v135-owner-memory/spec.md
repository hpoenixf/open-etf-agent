# v1.0.35 candidate — owner memory lifecycle

Base: `7f2c9676e4505493617a1d62719f165d14b841f3`. Reuse the five-file
`wip/dot-owner-memory-contract` implementation at `81f520a9be85b74ce64de75f6f8b57cbd072a72e`.
The existing v1.0.34 alias is occupied; this candidate has its own WIP.

The trusted Host supplies authenticated owner scope, a PostgreSQL query port,
and a pinned local embedding binding. The existing table remains authoritative.
Create/update/delete atomically record revisions; forgetting scrubs all previous
revision bodies as well as the active text/vector. Source inspection returns
logical provenance, never private source text. Manual API/CLI writes cannot
claim a conversation origin. Guest/temporary/public-only contexts do not read
the store. API routes retain Origin checks and optimistic concurrency.

New conversation recall is a separate trusted model-input projection, never
concatenated into the user's question. Frozen selected identities are reread
before actual input reservation so superseded/forgotten text is not replayed.
Original conversation/history is unchanged. Memory is advisory, never financial
truth or investment authority. An unavailable memory store only withholds memory;
it does not discard an otherwise deliverable answer.

Acceptance: CRUD and source/version readback; same synthetic preference recalled
in another run, edited value replaces old value, deletion survives an independent
process; wrong owner/guest are denied; late embedding cannot resurrect deletion.
Only changed core tests plus one process/HTTP/runtime lifecycle are required.
Hosted GUI is a separate private deliverable and is incomplete unless an
authorized actual hosted source and browser CRUD flow are available.
