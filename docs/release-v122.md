# v1.0.22: research inputs and evaluation replay

This candidate combines three independently developed slices on `0138a73`:

- Versioned local knowledge: repeat import, update, remove, retrieve, and read PDF evidence by physical page. See [Local knowledge](local-knowledge.md).
- Original-source read outcomes: distinguish a verified read from a link-only or incomplete result, preserve readable PDF pages, and keep existing access policies intact. See [verification scope](../engineering/v121-original-read-outcomes.md).
- Recorded evaluation replay: compare saved answers, charts, citations, tools and failure categories without new model calls. See [Evaluation CLI](evaluation-cli.md).

This release does not activate scheduling, alternate model routes, or private GUI changes. Candidate-specific validation is recorded by the repository Verify workflow; offline verification is not live provider or hosted deployment qualification.
