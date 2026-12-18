# Fundlix 2.0: Architecture roadmap

[Overview](v1-to-v2.md) · [简体中文](v2-architecture.zh-CN.md) · [2.0](https://github.com/hpoenixf/fundlix/milestone/5) · Tracking [#428](https://github.com/hpoenixf/fundlix/issues/428)

## User outcome

One real CLI entry produces a saved, readable answer; evaluation can resume without replaying the original request and permission boundaries remain explicit.

## Required work and order

Start with the real CLI and an immutable result. Qualify Eval interruption, resume and usage reconciliation [#398](https://github.com/hpoenixf/fundlix/issues/398) against that result. Record applicable side effects, concurrency, approval and entry permissions [#401](https://github.com/hpoenixf/fundlix/issues/401) before advertising enabled capabilities. Neither mock successes nor a completed HTTP request certify the live path.

## 2.0 exit evidence

Interrupt and resume the Eval flow, verify same result identity and no unauthorized redispatch; distinguish unknown usage from zero; test denial and explicit grants for supported entry points. Record tested versions and unmet scenarios.

## Non-blocking / external-friendly candidates

Independent follow-ups: synthetic usage example [#423](https://github.com/hpoenixf/fundlix/issues/423) and memory fixtures [#424](https://github.com/hpoenixf/fundlix/issues/424). Both carry `help wanted` and `future`; neither blocks 2.0 nor counts in the newcomer pool. Core SEC intake remains internal [#417](https://github.com/hpoenixf/fundlix/issues/417); Alpaca/FRED are optional with documented terms [#418](https://github.com/hpoenixf/fundlix/issues/418) [#419](https://github.com/hpoenixf/fundlix/issues/419); Yahoo is feasibility only [#420](https://github.com/hpoenixf/fundlix/issues/420).

## Status

These are targets, not release claims. Record evidence against exact revisions. Check new candidates for duplicates; an external-friendly label is additive and does not consume the existing newcomer pool: simple [#385](https://github.com/hpoenixf/fundlix/issues/385) / [#408](https://github.com/hpoenixf/fundlix/issues/408) / [#409](https://github.com/hpoenixf/fundlix/issues/409); medium [#357](https://github.com/hpoenixf/fundlix/issues/357) / [#386](https://github.com/hpoenixf/fundlix/issues/386) / [#405](https://github.com/hpoenixf/fundlix/issues/405) / [#406](https://github.com/hpoenixf/fundlix/issues/406); functional [#387](https://github.com/hpoenixf/fundlix/issues/387) / [#388](https://github.com/hpoenixf/fundlix/issues/388) / [#407](https://github.com/hpoenixf/fundlix/issues/407).
