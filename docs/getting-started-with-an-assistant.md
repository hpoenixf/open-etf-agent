# Start Fundlix with Codex or Claude Code

Start with the [product guide](https://hpoenixf.com/fundlix/) to see what Fundlix does without installing anything. For a runnable local example, use the [v1.4.0 release](https://github.com/hpoenixf/fundlix/releases/tag/v1.4.0) and a supported Node.js version: 22.23.2+ in 22.x, 24.12.0+ in 24.x, or 26.8.1+ in 26.x. Other profiles, including self-hosting, require Node 26.

```bash
git clone https://github.com/hpoenixf/fundlix.git
cd fundlix
git checkout --detach v1.4.0
npm ci --ignore-scripts --no-audit --no-fund
npm run agent -- --case document-compare
```

Installation downloads dependencies; the demo then runs without a model key. Use bundled documents only. Read the generated report and evidence locally. No account, live request, or payment is needed.

## Copy this prompt into your coding assistant

> Help me try Fundlix locally. Start with the official v1.4.0 release and the commands in this guide. Check Node and show the exact release commit. Use a fresh folder or preserve my existing changes; do not install globally, deploy, or start a public service. Run the offline document-compare case first, then show the report and evidence paths and explain any failure. Do not use private material.
>
> If I separately ask for a live setup, show me the matching [official project configuration](https://github.com/hpoenixf/fundlix/blob/v1.4.0/docs/local-gui-live.md) and verify the provider, endpoint, model, permission and cost before anything is sent. Prepare only non-secret settings and tell me exactly which environment variable to set myself via my local secrets manager. Never ask me to paste a key into this chat; do not read, echo, log, commit or upload it. Do not use Yahoo, an unapproved API, or a fallback provider. Do not make a real request, subscribe or spend until I approve the exact request and cost. Stop at a blocked prerequisite and report it instead of rerouting.

Guided onboarding and additional integrations are planned, not part of this walkthrough: [#314](https://github.com/hpoenixf/fundlix/issues/314), [#417](https://github.com/hpoenixf/fundlix/issues/417), [#418](https://github.com/hpoenixf/fundlix/issues/418), [#419](https://github.com/hpoenixf/fundlix/issues/419), [#420](https://github.com/hpoenixf/fundlix/issues/420).
