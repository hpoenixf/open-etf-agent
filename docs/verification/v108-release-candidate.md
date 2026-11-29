# v1.0.8 candidate: preserve final filing delivery

[简体中文](v108-release-candidate.zh-CN.md) · [Fixed code and complete CI](https://github.com/hpoenixf/open-etf-agent/commit/483abd422117a53c980190caa7a53342c20f740a)

- A settled acquisition batch uses only the remaining evidence allowance. Undispatched overflow is recorded as such; it no longer consumes the reserved answer turn.
- Only finalization decides whether an answer can be delivered in full. A citation displayed literally in code is not evidence of a linked citation. When a filing answer lacks a usable original-PDF marker but verified excerpts are available, finalization publishes those excerpts as a clearly marked partial answer without making another model call or attributing unsupported claims.
- The full Runtime suite passed on the fixed code. A separate clean, hosted evaluation on the same runtime bytes used an existing authorized DeepSeek route. One public-filing task completed with a 9,336-character body, two saved charts with source links, and references to physical pages 1, 2 and 3 of the original issuer PDF. Body, chart fingerprints and cited pages matched after an isolated restart.
- This is a delivery check, not independent financial fact-checking or proof of every chart value. It does not certify other providers, private services, or shared Stage or production deployment. A partial answer is useful delivery, not a full filing-quality pass.
