# Ownership and cutover

- The material registry resolves both explicit logical IDs/versions against
  one sealed Project generation. It supplies existing immutable source
  manifests; it does not grant provider access. The bounded preview discards
  contents beyond one excerpt per source and marks unavailable items.
- The source owner composes the two **existing** verified local manifests into
  its normal content-addressed mixed catalog. No new parser, acquisition,
  publication or alternate material authority. The Project owns an immutable
  selection receipt binding the two versions, the source manifest, Project
  identity and configuration. The browser sends selectors, not trusted paths,
  contents, source grants, or an authority-bearing manifest.
- Freeze checks the exact previously displayed preview and rechecks the
  registry generation before publishing. New send validates the selection
  and live removal state again; the admission boundary is this explicit
  validation and original Conversation intent. A concurrent removal can
  linearize before or after validation; no later submission takes a removed
  material. Conflicting or missing authority fails closed. After intent
  publication, retry/recovery uses its original immutable selection, Run and
  source manifest, not the latest registry state. A valid accepted result is
  never rewritten.
- The trusted loopback Workspace is the only initial host. Same-origin
  rules and the existing consent path apply; freeze never starts a Run.
  Withdraw the feature by hiding the new-entry control on a later profile
  while retaining the receipt reader for admitted work. Do not migrate older
  reports or force a second dispatch to fill unknown state.
