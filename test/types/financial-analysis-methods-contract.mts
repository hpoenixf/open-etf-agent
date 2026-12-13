import {
  isFinancialSkill,
  isResearchSkillChoice,
  openFinancialAnalysisMethods
} from '../../src/finance/financial-analysis-methods.mts';

declare const selected: unknown;
if (isFinancialSkill(selected)) {
  const id: 'market-hotspot-analysis' | 'long-horizon-analysis' = selected;
  void id;
}
if (isResearchSkillChoice(selected)) {
  const id: 'auto' | 'market-hotspot-analysis' | 'long-horizon-analysis' = selected;
  void id;
}
const catalog = await openFinancialAnalysisMethods();
const receipt = await catalog.extension.execute({ skillId: 'long-horizon-analysis' });
const fingerprint: string = receipt.sha256;
void fingerprint;
// @ts-expect-error Receipt verification must be bound to the original call.
await catalog.extension.verifyResult(receipt, {});
