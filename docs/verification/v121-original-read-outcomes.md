# v1.0.21: original-read outcomes

For the opt-in Owner CLI workflow, supported new Runs record whether a cited webpage or linked PDF excerpt was read, only linked, incomplete, temporarily unavailable, or blocked by existing rules. Committed answer text remains readable even when an original cannot be checked again. See the [configuration and readback example](../../engineering/v121-original-read-outcomes.md).

The focused regression covers fixed synthetic originals, physical PDF page identity, partial results, and durable readback. It does not certify live access to any particular site, model citation quality, scanned PDF/OCR, or a GUI evidence panel. The existing project and host authorization rules still apply.
