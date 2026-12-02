# Owner memory contract (candidate only)
The trusted host supplies a PostgreSQL query port and a scoped session resolver. Provision the vector extension and apply ownerMemorySchema with the normal migration owner before mounting. Supply an explicitly local embedding adapter and a stable model/revision embeddingSpace. The adapter does not make network calls itself. Changing embedding spaces requires re-indexing; recall excludes incompatible spaces.

Mount GET/POST /api/owner/memories and GET/PATCH/DELETE /api/owner/memories/:id. Sends and edits use {body}, or {body,version} for edits; deletes use {version}. Writes require trusted Origin. Never accept a client-supplied workspace. Deletion clears both text and vector in the same versioned write. No database or provider errors are returned in HTTP.

This candidate has no hosted mount, sidebar, background extractor, or conversation injection by itself. Host wiring must bind the authenticated owner workspace and enforce deletion freshness before injecting recall into a new turn. Guest and unauthenticated requests must not meet the owner boundary. Tests use synthetic requests and a query spy, not a live database.
