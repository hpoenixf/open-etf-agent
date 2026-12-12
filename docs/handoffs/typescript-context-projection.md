# Runtime context and working-note TypeScript boundary

The Runtime's existing [projection](../../src/runtime/context.mts) and
[persisted derived-note codec](../../src/runtime/working-note.mts) now run as
strict TypeScript. Existing JavaScript imports still reach those same functions.

The projection accepts a bounded original question and paired tool history,
redacts private control-proof basis from model-visible context, and keeps
the same Host-owned source identity and byte-budget checks. The derived-note
codec preserves original JSON key order, note hashes and legacy parsing; it
does not elevate a note into a verified source or establish that a legacy
hash was a string. Neither operation writes Session state or calls a provider.

This scope does not claim the entire Runtime, storage, or browser assets are
migrated. The compile-only contract cases stay outside the release package.
