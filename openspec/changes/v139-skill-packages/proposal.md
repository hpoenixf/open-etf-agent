# 1.0.39 — Local Skill package lifecycle

## Scope and baseline

Common base: `7f2c9676e4505493617a1d62719f165d14b841f3` (main v1.0.23). Independent branch: `wip/main-agent-v139-skill-packages`. Requested 1.0.38 shifted to 1.0.39 when the already occupied 1.0.34 slot moved this batch to 1.0.35–1.0.39.

Existing Open owners are `createSkillCatalog` and `prepareSkillMcpExtensions({catalog})`. Reuse their Skill schema, body/resource reads and registry. The reference principles are separate metadata discovery/activation, exact content locks, generation-bound registration, isolated component failures and withdrawal. No private GUI or implementation metadata is included.

## Requirements

1. Inspect only ordinary package metadata, without opening Skill bodies, running modules, scripts or installers.
2. An explicit full check and installation validate bounded local bytes using the existing Skill catalog.
3. Installation stays disabled. Explicit enable names an exact installed version. Every active selection is byte-locked.
4. Upgrading and rolling back commit one durable selection atomically. A failed package never moves another package's lock or disrupts its catalog.
5. Namespace enabled Skills through the supplied-catalog seam. Existing tool injection and source permissions are unchanged.
6. Disable fences future metadata/body/resource use from stale catalogs. Stored historical results remain untouched.
7. Restart returns the same version and package/body hashes. Unknown or modified content is unavailable; no implicit fallback or reinstallation occurs.

## Allowed writes

Only new `src/skill-packages*`, `src/skill-package-cli.mjs`, synthetic package versions, focused tests, and dedicated documentation/spec/handoff. No shared runtime, package dependency, GUI, release version, main, tag or deployment modification.

## Verification

Core tests plus one cold-process end-to-end lifecycle using two synthetic versions. The end-to-end case invokes the original extension registry and Runtime to read the enabled method. Adversarial cases cover metadata/body separation, path escapes, changed same-version bytes, malformed upgrade, corrupt package isolation, stale generation and an intervening upgrade during enable validation. No broad unrelated test suite is required.

## Boundaries

This is a data-only local package profile with stable unscoped npm-style name/version metadata and existing Skill directory layout. No remote installation, executable plugins, general plugin dialect compatibility, archive unpacking, GUI, automatic global bootstrap, live provider or power-loss qualification is claimed.
