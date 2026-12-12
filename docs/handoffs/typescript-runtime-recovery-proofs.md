# Runtime recovery and reservation proof typing

The [strict proof boundary](../../src/runtime/recovery-proof.mts) checks the
original Run binding and retained Host correction evidence. It also projects
the same model reservation receipt from a durable Session view. The real
Runtime owns the one authority that can recognize its receipts: a clone or a
receipt from another authority cannot be used for Admission.

Runtime still checks the original Host version and checkpoint before comparing
bindings. Authority, durable transitions, correction allowances, published
receipts, unknown-outcome behavior and all public Runtime imports stay the same.
No PostgreSQL selector, scheduling behavior, stored shape or deployment changes.
