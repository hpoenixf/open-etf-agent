import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createSkillCatalog } from '../skills/catalog.mts';
export const FINANCIAL_ANALYSIS_METHOD_TOOL = 'read_research_skill';
export const FINANCIAL_METHODS_REVISION = 'financial-methods@1';
const ids = Object.freeze(['market-hotspot-analysis', 'long-horizon-analysis'] as const);
type FinancialSkill = (typeof ids)[number];
type Catalog = Awaited<ReturnType<typeof createSkillCatalog>>;
type Method = Readonly<Awaited<ReturnType<Catalog['read']>>>;

export const isFinancialSkill = (id: unknown): id is FinancialSkill =>
  ids.some((candidate) => candidate === id);
export const isResearchSkillChoice = (id: unknown): id is FinancialSkill | 'auto' =>
  id === 'auto' || isFinancialSkill(id);
export async function openFinancialAnalysisMethods() {
  const catalog = await createSkillCatalog({
    root: fileURLToPath(new URL('../owner-skills/', import.meta.url)),
    maxBytes: 3000
  });
  const methods = new Map<FinancialSkill, Method>(
    await Promise.all(ids.map(async (id) => [id, Object.freeze(await catalog.read(id))] as const))
  );
  const byId = (id: FinancialSkill) => {
    const method = methods.get(id);
    if (!method) throw new Error('Unknown financial analysis method');
    return method;
  };
  const version = FINANCIAL_METHODS_REVISION;
  const contentSha256 = createHash('sha256')
    .update(ids.map((id) => byId(id).sha256).join(':'))
    .digest('hex');
  function read(args: unknown) {
    if (
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args) ||
      Object.keys(args).length !== 1 ||
      !('skillId' in args) ||
      !isFinancialSkill(args.skillId)
    )
      throw new Error('Unknown financial analysis method');
    return byId(args.skillId);
  }
  return {
    version,
    contentSha256,
    read,
    extension: {
      name: FINANCIAL_ANALYSIS_METHOD_TOOL,
      recoveryVersion: version,
      methodResult: true,
      description:
        'Choose a bundled Skill by intent, only if useful: market-hotspot-analysis for an event or catalyst; long-horizon-analysis for durable thesis or risk. Skip if neither fits. This does not change research depth or access.',
      parameters: {
        type: 'object',
        properties: { skillId: { type: 'string', enum: [...ids] } },
        required: ['skillId'],
        additionalProperties: false
      },
      validate: read,
      execute: async (args: unknown) => read(args),
      reconcile: async (args: unknown) => read(args),
      verifyResult: async (value: unknown, { call }: { call: { arguments: unknown } }) => {
        if (!isDeepStrictEqual(read(call.arguments), value))
          throw new Error('Financial analysis method receipt changed');
      }
    }
  };
}
