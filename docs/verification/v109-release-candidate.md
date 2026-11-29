# v1.0.9 candidate: clarify and resume the same research Run

[简体中文](v109-release-candidate.zh-CN.md) · [Fixed source](https://github.com/hpoenixf/open-etf-agent/commit/8e9191c159eb621f72efeca0e9adf5247474d07f) · [Scope and acceptance](../../openspec/changes/owner-chat-clarification/proposal.md)

The ordinary-response protocol now supports one typed clarification in eligible authenticated research chat. The question can survive a reload, and the reply binds to the original conversation, message, question and stable response identity. The existing worker adopts the reply into the original Run. A duplicate send does not start new research, and waiting does not make a provider call.

Direct, guest and scheduled runs do not gain this path. Chart selection is not required. Clarification does not grant new provider permissions. This version does not add multi-part publication, evidence-route correction, or an approval engine.

| Evidence | Result and boundary |
| --- | --- |
| Local deterministic tests on the fixed source | 5/5 in `test/owner-chat-clarification.test.mjs`. The tests cover original-run adoption and answer readback with charts off/on, no-question behavior, the committed-publication deadline boundary, and independently authorized fallback composition. No paid model was called. |
| Hosted Stage, explicit Deep research | The typed question survived reload and one reply was adopted in the original Run. Subsequent research hit a dispatched public-web read failure and no answer was published. This verifies the observed question/reply handoff, not hosted end-to-end delivery. |
| Hosted Stage, explicit Deep, supplied data only | The typed question survived refresh, one reply was adopted by the same original Run, the browser displayed the final calculation (+10%), and durable readback showed one original completed Run, one ordinary response and one publication version. This verifies that clarification and final delivery work without external data; it does not qualify arbitrary website reads. |

This record does not claim a live-model cohort qualification, model quality, or production deployment.
