// Reproducible synthetic local example. Requires the full source/test checkout.
// It uses the existing PDF fixture builder and Project source importer.
import {mkdtemp, mkdir, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createResearchProject} from '../src/research-project.mjs';
import {importProjectSources} from '../src/project-sources.mjs';
import {verifyProjectFinancialClaims} from '../src/financial-claim-sources.mjs';
import {financialReportPdf, financialClaimsFor, fixtureSha256} from '../test/fixtures/financial-claims.mjs';

if (process.argv.length !== 2) throw new Error('This synthetic demo takes no arguments. It creates an isolated test-output directory.');
const root = resolve(fileURLToPath(new URL('../test-output/', import.meta.url)));
await mkdir(root, {recursive: true});
const directory = await mkdtemp(join(root, 'financial-verification-demo-'));
const projectDir = join(directory, 'project'), pdfFile = join(directory, 'mini-report.pdf');
await createResearchProject({directory: projectDir, config: {schemaVersion: 'research-project@1',
  gateway: {mode: 'fixture', provider: 'synthetic', protocol: 'fixture@1', model: 'no-provider'}, capabilities: ['pdf', 'report']}});
const pdf = financialReportPdf();
await writeFile(pdfFile, pdf);
const {manifestSha256} = await importProjectSources({projectDir, files: [pdfFile]});
const claims = financialClaimsFor(fixtureSha256(pdf)), claimsFile = join(directory, 'claims.json');
await writeFile(claimsFile, JSON.stringify({schemaVersion: 'financial-claims@1', claims}, null, 2) + '\n');
const verification = await verifyProjectFinancialClaims({projectDir, manifestSha256, claims});
await writeFile(join(directory, 'verification.json'), JSON.stringify(verification, null, 2) + '\n');
process.stdout.write(JSON.stringify({synthetic: true, directory, projectDir, manifestSha256, claimsFile,
  counts: verification.counts, pointCounts: verification.pointCounts,
  commands: [
    [process.execPath, 'src/financial-verify-cli.mjs', 'cells', '--project', projectDir, '--manifest', manifestSha256],
    [process.execPath, 'src/financial-verify-cli.mjs', 'verify', '--project', projectDir, '--manifest', manifestSha256, '--claims', claimsFile]
  ]}) + '\n');
