import { evaluateRuns } from '../../src/evaluation/evaluate.mts';

const result = await evaluateRuns({ cases: [] });
const denominator: 4 = result.denominator;
const noModels: 0 = result.modelCalls;
void [denominator, noModels];
const row = result.cases[0];
if (row.status === 'passed') {
  const count: number = row.sourceWindowsVerified;
  void count;
} else {
  // @ts-expect-error Unrun or failed cases have no artifact identity.
  void row.artifactId;
}
