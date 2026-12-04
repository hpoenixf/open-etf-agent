# D — Off-exchange mutual fund and share-class diligence (WIP)

This is a structured public-source/synthetic **fund identity and cost** comparison. A Fund and its A/C share classes are distinct identities; disclosure versions are effective-date scoped. It does not read holdings, simulate allocations, align market series, calculate returns or submit subscriptions.

Input is `offexchange-fund-dd@1`: each class carries `{fundId,shareClassId,code,name,managerId,revisions}`; every revision freezes source reference, original hash, publication/effective dates, fee schedules, benchmark, currency, dividend policy, and purchase constraints. Historical disclosure intervals may not overlap, and an as-of comparison refuses a disclosure published after that date (no future-information look-ahead). Each fee tier explicitly states amount/holding period and channel. Identity lookup can return `identified`, `ambiguous`, or `not-found`.

```sh
node src/offexchange-fund-dd-cli.mjs identify --catalog /path/to/synthetic-catalog.json --code 000001
node src/offexchange-fund-dd-cli.mjs compare --catalog /path/to/synthetic-catalog.json --scenario /path/to/synthetic-scenario.json
node --test test/offexchange-fund-dd.test.mjs
```

A comparison scenario specifies two explicit identities, historical `asOf`, purchase amount in CNY, assumed holding days and distribution channel. Purchase fee is estimated on gross-inclusive amount; redemption cost uses a zero-return illustrative base, ongoing management/custody fee prorates 365 days, without NAV changes/tax. **No deterministic ranking** is emitted if identity is ambiguous, constraints or fees are undisclosed, purchase is restricted, benchmark/currency differs, or conversion would be needed. The comparison is cost-only and is not investment advice.

An external evidence adapter must verify source snapshots before allowing a production diligence decision. No live API, credential or personal portfolio state is bundled.
