import type { SkillCatalog } from '../../src/skills/catalog.mts';
import type { preflightSkill, SkillPreflightResult } from '../../src/skills/preflight.mts';
declare const catalog: SkillCatalog;
declare const preflight: typeof preflightSkill;
declare const result: SkillPreflightResult;
const method = await catalog.read('sample');
const body: string = method.text;
const markdown: 'text/markdown; charset=utf-8' = method.mediaType;
void body;
void markdown;
void preflight({ root: 'fixtures', skillId: 'sample' });
// @ts-expect-error A directory ID is not a numeric index.
void catalog.read(1);
// @ts-expect-error The caller must select a resource path.
void catalog.resource('sample');
// @ts-expect-error Directory metadata does not include body text.
void catalog.list()[0].text;
// @ts-expect-error Catalog preview requires a root.
void preflight({ skillId: 'sample' });
const injection: false = result.selection.automaticInjection;
void injection;
if (result.tools) {
  const authority: 'host' = result.tools.authority;
  void authority;
  // @ts-expect-error Suggested tools are never a list of granted tools.
  result.tools.declared.push('read_page');
}
