# Local Skill packages, exact version locks and rollback

Candidate 1.0.39 manages local Skill package bytes and activation through the existing Skill catalog/extension interface. Installation stores a content-locked copy. A separate `enable` action selects that exact installed version for discovery. Explicit upgrades and rollbacks move one durable version selection atomically; disabling removes it from new catalog reads without changing previous answers.

The package manager never runs `npm install`, installation scripts, JavaScript modules, hooks, shell commands, or package-supplied MCP configuration. Skills remain method text and resources. Existing host permissions and source grants still govern execution.

## Package format

The supported profile is `local-npm-skill-package@1`: an ordinary `package.json` containing `name`, `version`, optional `description` and `license`, followed by the existing `skills/<skill-id>/SKILL.md` layout. No new Skill frontmatter format is introduced. The original `createSkillCatalog` validates the same `name`/`description` frontmatter and reads resources.

```text
package.json
skills/review-evidence/SKILL.md
skills/review-evidence/checklist.txt
```

Names use lowercase letters, digits and hyphens (up to 64 characters). This version supports exact stable `major.minor.patch` versions. Scoped npm names, prerelease versions, tar archives, remote registries, executable plugins, dependency installation and full Agent Plugins dialect compatibility are outside this profile. Other `package.json` fields remain in the locked bytes but receive no behavior; an `install` script is inert data. A license field is only recorded metadata.

File names must be bounded, ordinary relative path segments. Symlinks, hardlinked files, special files, traversal, hidden entries, excessive depth, overlapping source/store roots and oversized packages are rejected. Limits are 128 files, 64 KiB per file, 2 MiB total bytes, eight directory levels, and 16 Skills. The independent store holds at most 64 packages and 32 immutable versions per package.

## Discovery and checking

```sh
node src/skill-package-cli.mjs inspect --source fixtures/skill-packages/v1
node src/skill-package-cli.mjs check --source fixtures/skill-packages/v1
```

`inspect` reads only `package.json`, returns normalized metadata and explicitly reports `contentStatus: "not-checked"`, `bodyLoaded: false`, and `execution: "not-executed"`. It does not open `SKILL.md` or resource files. Discovery is not acceptance of package content.

`check` is an explicit, read-only full validation. It reads and hashes all bounded package files, validates Skills using the existing loader, and returns the content digest and file inventory. It executes no package code and creates no store. `install` repeats this validation so a successful earlier check cannot authorize changed bytes.

## Reproducible lifecycle

Run the following from a full checkout with Node 26.8.1 or later within the declared 26.x engine range. The two fixture versions contain no real financial data. Both contain an installation sentinel that would create a file if executed; the tests verify that it is never run.

```sh
node src/skill-package-cli.mjs install --store test-output/skill-package-demo --source fixtures/skill-packages/v1
node src/skill-package-cli.mjs list --store test-output/skill-package-demo
node src/skill-package-cli.mjs enable --store test-output/skill-package-demo --id synthetic-research --version 1.0.0
node src/skill-package-cli.mjs catalog --store test-output/skill-package-demo
node src/skill-package-cli.mjs read --store test-output/skill-package-demo --skill synthetic-research/review-evidence
node src/skill-package-cli.mjs upgrade --store test-output/skill-package-demo --source fixtures/skill-packages/v2 --expected-version 1.0.0
node src/skill-package-cli.mjs lock --store test-output/skill-package-demo
node src/skill-package-cli.mjs rollback --store test-output/skill-package-demo --id synthetic-research --version 1.0.0
node src/skill-package-cli.mjs disable --store test-output/skill-package-demo --id synthetic-research
node src/skill-package-cli.mjs list --store test-output/skill-package-demo
```

The first install is disabled. Enabling requires an exact version. Upgrading requires the expected current version and a greater stable version, and preserves the enabled/disabled choice. Rollback selects an already installed immutable version; omit `--version` to use the previous selected version. Disable also works if the currently selected package bytes have become unreadable.

Every mutation accepts optional `--expected-generation N`. A stale generation is a conflict, with no partial state change. Enable rechecks both the requested version and its verified digest inside the SQLite transaction; a concurrent upgrade cannot cause an approval of v1 to enable v2. All errors return bounded JSON codes, and failed commands exit 1. `list` reports unavailable packages individually so one corrupt package does not hide healthy installed packages.

`read --resource checklist.txt` reads a selected resource as data. It reuses the original catalog's path and size checks. The package manager never transforms resource text into a command.

## Lock and storage contract

The content digest binds the sorted file inventory, exact bytes, lengths and paths, including `package.json`. Reusing a package name and version with different bytes is rejected. A path is never the version identity. Editing the original source directory after installation does not alter installed bytes.

Each version is staged in an isolated directory, copied and fsynced, checked with the original Skill loader, and published under its digest before a durable selection is committed. A SQLite transaction changes the generation, exact selected version, previous version and enabled state together. Process failure before activation can leave an unreferenced content object; it cannot select half a package. No garbage collector or automatic cleanup of historical package versions is included.

Catalog reads reopen and rehash selected content. Unknown or modified bytes are unavailable, with no fallback to another version. After disable or a version change, an older catalog cannot deliver the old method to a new read. Already committed outputs and old version objects remain intact. Restart reopens the same SQLite lock and exact package bytes. The tests cover clean process restart and concurrent state changes; they do not claim physical power-loss qualification or protection against an administrator rewriting the database directly.

Use a separate operator-owned store directory for each account/workspace. The host supplies that directory; a model cannot select a path, install, enable, upgrade or grant source permissions through this interface. No ambient credentials or user-account files are consulted.

## Host integration through the existing registry

```js
import {openSkillPackageStore} from './src/skill-packages.mjs';
import {prepareSkillMcpExtensions} from './src/extensions.mjs';

const store = await openSkillPackageStore({directory: ownedStorePath, readOnly: true});
const catalog = await store.catalog();
const prepared = await prepareSkillMcpExtensions({catalog, connect: existingHostMcpConnector});
// Pass prepared.extensions through the existing host's explicit assembly.
// Close prepared and store when the host is done.
```

The catalog implements the original `list`, `read`, and `resource` methods. Skill IDs are namespaced as `package-id/skill-id`; body hashes and the existing `sha256:` method version remain intact. Each loaded method also carries its installed package version/digest. The package manager does not change the existing on-demand tool menu or install a new model-facing tool system.

Only enabled, validated packages appear in a newly opened catalog. Invalid packages receive individual diagnostics. `list_skills` returns metadata without body text; `read_skill` and `read_skill_resource` use currentness checks before and after the bounded read. This candidate supplies the host integration API, not automatic global activation in every research project or a GUI package marketplace.

## Actual verification

```sh
node --test test/skill-packages.test.mjs test/skill-packages-e2e.test.mjs
```

Nine focused tests pass: eight core scenarios and one end-to-end scenario. The end-to-end test uses fresh CLI processes for install, enable, upgrade, rollback, disable and final readback. Between enable and upgrade it passes the package catalog to the original `prepareSkillMcpExtensions`, opens the existing local stdio MCP fixture, and runs the ordinary Runtime to read the installed method and resource. No package executable is invoked. It also proves that a malformed upgrade leaves the prior lock and method usable.

Core tests cover metadata-only discovery with an invalid body, explicit full checking, disabled installation, fixed byte locks, read-after-source-edit, symlinks/traversal/size boundaries, package corruption isolation, stale catalog rejection, generation conflicts, and the enable-versus-upgrade race. No production deployment, live external service, network package installation or private GUI is claimed.
