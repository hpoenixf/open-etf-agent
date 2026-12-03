# 1.0.39 Skill packages handoff

Base: `7f2c9676e4505493617a1d62719f165d14b841f3`. Branch: `wip/main-agent-v139-skill-packages`.

## Delivered

Local package inspect/check/install, separate exact-version enable, immutable version/content locks, explicit upgrade, rollback, disable, list/lock/catalog/read CLI, and a supplied-catalog API compatible with the existing extension registration. SQLite commits version/enabled state together; package bytes are validated and published before activation. Unknown or changed bytes are rejected locally, while other valid packages remain usable.

## Reproduce

```sh
npm ci
node --test test/skill-packages.test.mjs test/skill-packages-e2e.test.mjs
node src/skill-package-cli.mjs inspect --source fixtures/skill-packages/v1
node src/skill-package-cli.mjs check --source fixtures/skill-packages/v1
```

Use the declared Node 26.x runtime. `docs/skill-packages.md` contains the complete two-version CLI lifecycle. All fixture bytes are synthetic, including an inert script sentinel used to detect accidental execution.

## Actual acceptance

9/9 focused tests pass on Node 26.11.1: eight core scenarios and one end-to-end lifecycle. The latter executes independent CLI processes and then the existing Runtime/extension registry against the installed method/resource. Install is disabled; enabled v1 loads; upgrade loads v2; rollback restores the exact v1 body hash and package digest; disable remains effective after process restart. Malformed upgrades do not move the lock. A corrupted enabled package is isolated from a separate healthy enabled package. Script sentinels never run.

The concurrency regression specifically reproduces a committed version change while enable awaits byte verification, with a deliberately matching future generation. Enable rechecks the exact verified version/digest inside the transaction and cannot enable the other version.

## Not covered

No network registry, tarball unpacking, package dependency installer, executable extension/hook, prerelease/scoped package names, GUI marketplace, automatic project bootstrap, external provider, hostile database administrator or physical power-loss test. Catalog integration is an explicit host API; this candidate does not widen permissions or change the existing tool menu.

Only this independent WIP may be pushed non-forcibly and read back. No main merge, tag, release or deployment was performed.
