# v1.0.16 candidate: explicit action confirmation

The public research CLI supports an explicit reminder draft, decision and durable receipt. Confirmation needs the displayed revision; cancelling, expiry and repeated confirmations cannot re-dispatch. After interruption, inspect again to reconcile a matching native receipt. An unconfirmed effect is not replayed because its acknowledgement was lost. The one-time scheduling adapter remains separate from hosted GUI wiring.

- Fixed candidate source: [a03b351](https://github.com/hpoenixf/open-etf-agent/tree/a03b351cedee48dcb18dbf6d8434065cf503a291).
- [Runtime Verify 46919423929](https://github.com/hpoenixf/open-etf-agent/actions/runs/46919423929) passed on `f900c59`. The next commit changed only package-version metadata; [Verify 46935732557](https://github.com/hpoenixf/open-etf-agent/actions/runs/46935732557) stopped at the stale map version before Runtime.
- [CLI and adapter guide](../action-confirmation.md).

This evidence covers the public provider-free action path, not a hosted GUI, production, live-model behavior, recurring delivery, or mail.
