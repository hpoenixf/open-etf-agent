import { sync } from './sync-module-map.mjs';
// Refresh the reviewed module presentation during normal release builds.
await sync();
import { mkdir, readdir, copyFile, lstat, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { openSyntaxChecker } from './build-syntax.mjs';
import { safeDirectory } from '../src/tools/host.mts';
import { browserOnlyTypeSources, browserOutput, verifyBrowserAssets, writeBrowserAssets } from './browser-assets.mjs';
await writeBrowserAssets();
await verifyBrowserAssets();

const syntax = openSyntaxChecker();
async function copyTree(folder, targetDirectory) {
  await mkdir(targetDirectory, { recursive: true }); await safeDirectory(targetDirectory);
  for (const filename of await readdir(folder)) {
    const source = join(folder, filename); const target = join(targetDirectory, filename);
    const stat = await lstat(source);
    if (stat.isSymbolicLink()) throw new Error('Build refuses symlink source');
    try { if ((await lstat(target)).isSymbolicLink()) throw new Error('Refuse symlink build target'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (stat.isDirectory()) { await copyTree(source, target); continue; }
    if (!stat.isFile()) throw new Error('Build accepts ordinary files only');
    // Browser-only authoring sources are not needed by the Node program.
    if (browserOnlyTypeSources.has(resolve(source))) continue;
    if (filename.endsWith('.mjs') || filename.endsWith('.mts')) {
      await syntax.check(source, await readFile(source, 'utf8'));
    }
    await copyFile(source, target);
  }
}
async function checkBrowserTree(directory) {
  for (const name of await readdir(directory)) {
    const entry = new URL(name, directory);
    if ((await lstat(entry)).isDirectory()) await checkBrowserTree(new URL(name + '/', directory));
    else await syntax.check(fileURLToPath(entry), await readFile(entry, 'utf8'));
  }
}
await mkdir('dist', { recursive: true }); await safeDirectory('dist');
try {
  await checkBrowserTree(browserOutput);
  for (const folder of ['src', 'fixtures']) await copyTree(folder, join('dist', folder));
  // Legacy SEC CLI re-exports the portable package's only reader implementation.
  const secSource = 'packages/fundlix-data/src/sec-edgar-annual-revenue.mts';
  const secTarget = join('dist', secSource);
  await mkdir(dirname(secTarget), { recursive: true });
  await safeDirectory(dirname(secTarget));
  const bytes = await readFile(secSource, 'utf8');
  if (!(await lstat(secSource)).isFile()) throw new Error('Build accepts an ordinary SEC reader only');
  try { if ((await lstat(secTarget)).isSymbolicLink()) throw new Error('Refuse symlink SEC reader target'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await syntax.check(secSource, bytes);
  await copyFile(secSource, secTarget);
} finally {
  await syntax.close();
}
// The local-only query encoder is an explicit runtime asset, not a model download.
const workerDirectory=join('dist','scripts');await mkdir(workerDirectory,{recursive:true});await safeDirectory(workerDirectory);
const workerSource=join('scripts','local-embedding-worker.py'),workerTarget=join(workerDirectory,'local-embedding-worker.py');
if(!(await lstat(workerSource)).isFile())throw new Error('Build accepts an ordinary embedding worker only');
try{if((await lstat(workerTarget)).isSymbolicLink())throw new Error('Refuse symlink build worker');}catch(error){if(error.code!=='ENOENT')throw error;}
await copyFile(workerSource,workerTarget);
// Bundle the offline portfolio CLI alongside its checked dist/src modules.
const previewSource=join('scripts','owner-portfolio-preview.mjs');
const previewTarget=join(workerDirectory,'owner-portfolio-preview.mjs');
if(!(await lstat(previewSource)).isFile())throw new Error('Build accepts an ordinary portfolio preview entry');
try{if((await lstat(previewTarget)).isSymbolicLink())throw new Error('Refuse symlink portfolio preview target');}catch(error){if(error.code!=='ENOENT')throw error;}
if(spawnSync(process.execPath,['--check',previewSource],{timeout:5000}).status!==0)throw new Error('Invalid portfolio preview entry');
await copyFile(previewSource,previewTarget);
// Package the explicit PostgreSQL migration without altering the portfolio preview or worker.
const deployDirectory = join(workerDirectory, 'deploy');
await mkdir(deployDirectory, {recursive:true}); await safeDirectory(deployDirectory);
for (const migration of ['postgres-runtime.sql', 'postgres-research-delivery.sql', 'postgres-daily-watch.sql', 'postgres-jaeger-receipts.sql', 'postgres-research-follow-ups.sql', 'postgres-request-usage.sql', 'postgres-answer-feedback.sql']) {
const migrationSource = join('scripts','deploy',migration);
const migrationTarget = join(deployDirectory,migration);
if (!(await lstat(migrationSource)).isFile()) throw new Error('Build accepts an ordinary PostgreSQL migration only');
try { if ((await lstat(migrationTarget)).isSymbolicLink()) throw new Error('Refuse symlink migration target'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
await copyFile(migrationSource, migrationTarget);
}
process.stdout.write(JSON.stringify({ build: 'syntax-checked native ESM copy', directory: resolve('dist'), typescript: 'native type stripping' }) + '\n');
