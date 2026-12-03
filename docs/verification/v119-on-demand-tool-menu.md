# v1.0.19 candidate · On-demand research tools

Fixed public base `0138a73d9b6643bbdb3f4f3416bb73119c234536`.

Ordinary questions can run without a full research menu, while a request for an original source receives the relevant tools early enough to read and cite it.

## Entry and rollback

Set `"toolMenu": "on-demand@1"` in the existing Project config JSON. New admissions use the staged menu when this field is present. Omitting the field retains the legacy phase-filtered menu, including on new Projects. This candidate starts opt-in so an existing question pattern, an operator-selected tool, or a provider route can be compared before changing its behavior.

Apply the setting and inspect it through the existing CLI:

```sh
node src/research-cli.mjs project inspect --project "$PROJECT"
node src/research-cli.mjs project update --project "$PROJECT" --config "$CONFIG" --expected-config "$CONFIG_SHA"
```

Remove the field and apply another config revision to roll back new admissions. Resume earlier Runs using their original frozen config. An operator on the existing owner-only Go profile can use `run submit --manifest none` for a source-free question. It still requires the normal provider, data and cost approvals. An attached file still uses the immutable source manifest returned by `source import`.

## Projection and authority

The existing Runtime stage filters run first. The new menu can only retain members of that set. Initial selection uses the current user request and admitted document facts. Attached PDF readers are visible immediately. A known HTTPS page can be read on the first turn. An explicit online PDF keeps the authorized search route available for discovering its publisher page. At dispatch, a linked PDF reader still requires the existing consumed-HTML link identity. An admitted link from a successful, paired HTML result can add that reader to later turns without a menu-only call. The same rule exposes an excerpt continuation only after a retained cursor. Successful free search can make already configured search alternates visible. The existing provider, budget and execution rules remain authoritative for those calls.

Before any tool in a settled proposal can dispatch, the Runtime refuses the entire proposal if a tool is outside the turn's menu. A refusal uses zero tool budget, and the typed timeline reports its round through the existing read-only observer. The menu is reconstructed from original paired results after compaction or worker restart. Protected Runtime, schedule, child, and hook/plugin compositions retain their existing policy.

## Fixed acceptance run

```sh
PRINT_RESEARCH_TOOL_MENU_RECEIPT=1 node --test test/research-tool-menu.test.mjs
```

Node 26.11.1, four paired synthetic questions. The actual Chat Completions encoder and original source readers ran with fixture transports. The three prior full-menu sizes 0, 8 and 30 were not replayed. Each pair uses the exact same question and source inputs.

| Question | Bytes of the serialized tools array by model turn, legacy → on-demand | Whole-run fixture tokens, legacy → on-demand | Extra model turns | First body with evidence, legacy → on-demand |
| --- | --- | ---: | ---: | --- |
| Ordinary CLI question | `2078` → `2` | 703 → 184 | 0 | General explanation, no source requested |
| Explicit HTTPS original | `2785, 2785` → `941, 941` | 2,083 → 1,161 | 0 | Turn 2 → 2 |
| Explicit supplied PDF | `3875, 3875, 3875` → `2475, 3875, 3875` | 5,347 → 4,995 | 0 | Turn 2 → 2, persisted report |
| PDF discovered in HTML | `2785, 2785, 2785` → `941, 1522, 1522` | 3,599 → 2,510 | 0 | Turn 3 → 3 |

The fixture token counter rounds UTF-8 bytes divided by four for the messages, tools array and reply. The fixture returns these counters using provider usage fields, and the test verifies the Runtime reads them back. Tool receipt timings can move the synthetic totals by a few units; schema sizes and model turn counts are fixed. These are synthetic token observations. Provider tokenization, model routing quality, and real billing are still unverified. A rollback Run restored the ordinary case to 2,078 schema-array bytes on its first and only model turn.

The fixed failure cases verify that an omitted tool and an ungranted tool in a mixed proposal never reach a tool transport. The linked PDF test reopens the worker after HTML consumption, verifies no original refetch in that Run, and reads the published citation back. The compaction case reads the exact original through its retained reference.

This candidate integrates against the fixed base independently. Its scope is the public research CLI and Runtime. Existing Web/PDF source grants, fallback authorities, and storage protocols are shared unchanged.

Build passed. The selected regression suite passed 79 tests across Project admission, CLI, compaction, PDF parser, and Host tools. The existing Reader listener smoke is excluded in the local sandbox because it denies loopback listener binding.
