# Cross-market close alignment fixture

All instruments, values, feed identities and calendar rows here are synthetic.
`SYNTH-US` models an overnight US session and `SYNTH-CN` models a following-day
China session. A closed US row demonstrates a cross-market holiday. These rows
are test inputs, not an authoritative exchange calendar.

The fictional China-listed ETF is deliberately USD-denominated so the happy
path can isolate time alignment. A separate CNY variant must return
`currency-mismatch`; no FX rate or currency conversion is invented.

The four cutoffs are 2026-11-24 through 2026-11-27 at 08:00 UTC. Both feeds use
price return. Expected endpoint returns are 2% for the index and 2.5% for the
ETF, a qualified difference of -0.5 percentage points. The last US quote is
still the 2026-11-25 close. This is not a synchronized tracking-error estimate.

Run the complete offline scenario:

```bash
node scripts/acceptance/v141-market-alignment.mjs
```
