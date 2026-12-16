# Read-only Owner timeline API

The first slice of [issue #251](https://github.com/hpoenixf/open-etf-agent/issues/251) lists ordinary conversation turns across the **server-resolved Owner Workspace**. It is available on an existing PostgreSQL Workspace mounted behind account authentication. The standalone loopback Workspace and guest listener do not expose it.

`GET /api/owner-timeline?limit=20&cursor=…` returns `{ items, nextCursor }`. The default limit is 20; accepted limits are 1–50. Send only the returned cursor for the next older page; a null cursor is the end. Each item has:

- `conversationId` and `messageId`: the original address pair. Neither the message ID alone nor the cursor identifies a Run.
- `submittedAt`: the submission time in UTC. Ordering uses its original nanosecond precision, then both IDs, newest first.
- `question`: original user-visible text, not the framed model prompt. Treat it as plain text.
- `status` and `working`: read-only state from the original turn, not a promise of a readable answer. An active, failed or pending turn does not become answer context.
- `detailHref` and `answerHref`: existing original read endpoints. Open the answer only on expansion; its endpoint may return not-yet-published. Use the same original address pair for the existing actions and downloads. The timeline response itself includes no report, answer body, source, attachment, or internal model fields.

The cursor is a strict position within one Workspace, not an authorization token. Requests do not select accounts, projects, or topics. An invalid shape returns 400; a cursor from another Workspace or a missing anchor returns 404; an unreadable store returns 503 rather than an empty page. An authenticated, readable Workspace with no eligible turns returns an empty successful page. Responses are private and not cacheable.

The read walks bounded immutable intent metadata and revalidates eligible intents and binds only the selected rows to their original Runs; it does not read report exports, send or resume a request, or start a provider. The current local metadata guards are 128 conversation entries, 4,096 message directory entries, and at most 256 original intents examined per page. Exceeding a guard gives `OWNER_TIMELINE_SCAN_LIMIT` (503), not silent truncation. Only visible rows hydrate original Run status, at four concurrent reads at most. No additional HTTP request is required to render a page of questions and states. Newer inserts do not shift previously issued older-page positions. Daily scheduled work and attached-document turns do not enter the timeline.

This slice does not choose a topic, build model context, add a background worker or introduce a new index. It does not modify the existing conversation-detail or submission behavior.

## Read-only Workspace page

An authenticated Owner Workspace can open **对话时间线** from the sidebar. The page loads one list of up to 20 turns, shows original questions as plain text, and appends older turns only when requested. Expanding a turn reads its original published body, if available; opening the original conversation keeps the original stop, retry, source and download address. The page never submits, resumes turns, or injects history into a new prompt. It does not retain the list or answer body in browser storage. Unavailable storage, stale paging and sign-out are distinct from an empty timeline.

The timeline response carries an opaque `X-Owner-Timeline-Workspace` binding. The browser sends it on older-page and original-body reads. The authenticated Workspace checks the binding before reading, so changing accounts in another tab cannot display a new account's answer beside the old account's question, even if both original address pairs match. A mismatch returns 412 and clears the page. The binding does not grant access; existing original-conversation body reads without this optional header behave as before.

The timeline's original-conversation link carries the same opaque binding when navigating to the full Workspace. The server checks it before serving the destination and before its existing conversation reads or actions. A link from a previous login therefore cannot open controls for the same address in another Workspace. Ordinary bookmarks without the binding continue to work for the current authorized Workspace.
