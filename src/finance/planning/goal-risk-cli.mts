import { isAbsolute } from 'node:path';
import { readPrivatePortfolioJson } from '../../portfolio-ledger/statement.mts';
import { readGrant } from '../../portfolio-ledger/workspace-query.mts';
import { inspectResearchProject } from '../../research-project/project.mts';
import { goalRisk } from './goal-risk.mts';
try {
  const [file, projectDir, projectId, ...extra] = process.argv.slice(2);
  if (!isAbsolute(file) || extra.length) throw Error();
  const result = await goalRisk(await readPrivatePortfolioJson(file), async (version) => {
    if (
      !isAbsolute(projectDir) ||
      !projectId ||
      (await inspectResearchProject({ projectDir })).projectId !== projectId
    )
      throw Error();
    const data = await readGrant(projectDir, projectId, Date.now());
    const selected = data.versions.find((r) => r.versionId === version);
    if (!selected) throw Error();
    return { ...selected, identities: data.identities };
  });
  console.log(JSON.stringify(result, null, 2));
} catch {
  console.error('Check scenario, project binding and confirmed portfolio read permission.');
  process.exitCode = 1;
}
