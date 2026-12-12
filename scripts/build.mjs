import { sync } from './sync-module-map.mjs';
// Refresh the reviewed module presentation during normal release builds.
await sync();
import { mkdir, readdir, copyFile, lstat, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { safeDirectory } from '../src/tools.mjs';
import { brandMarkTypeSource, verifyBrowserBrandMark } from './browser-brand-mark.mjs';
await verifyBrowserBrandMark();

async function copyTree(folder, targetDirectory) {
  await mkdir(targetDirectory, { recursive: true }); await safeDirectory(targetDirectory);
  for (const filename of await readdir(folder)) {
    const source = join(folder, filename); const target = join(targetDirectory, filename);
    const stat = await lstat(source);
    if (stat.isSymbolicLink()) throw new Error('Build refuses symlink source');
    try { if ((await lstat(target)).isSymbolicLink()) throw new Error('Refuse symlink build target'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (stat.isDirectory()) { await copyTree(source, target); continue; }
    if (!stat.isFile()) throw new Error('Build accepts ordinary files only');
    // The browser serves only this asset's generated .mjs; ship no authoring TS.
    if (resolve(source) === brandMarkTypeSource) continue;
    if (filename.endsWith('.mjs') || filename.endsWith('.mts')) {
      const typed = filename.endsWith('.mts');
      // Check the same stripped ESM syntax that the native loader will execute.
      // Node --check on an .mts path can parse import-free TypeScript as JS.
      const input = typed ? stripTypeScriptTypes(await readFile(source, 'utf8')) : undefined;
      const args = typed ? ['--input-type=module', '--check'] : ['--check', source];
      const checked = spawnSync(process.execPath, args, { input, encoding: 'utf8', timeout: 5000 });
      if (checked.status !== 0) throw new Error(`Syntax check failed: ${source}`);
    }
    await copyFile(source, target);
  }
}
await mkdir('dist', { recursive: true }); await safeDirectory('dist');
for (const folder of ['src', 'fixtures']) await copyTree(folder, join('dist', folder));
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
for (const migration of ['postgres-runtime.sql', 'postgres-research-delivery.sql']) {
const migrationSource = join('scripts','deploy',migration);
const migrationTarget = join(deployDirectory,migration);
if (!(await lstat(migrationSource)).isFile()) throw new Error('Build accepts an ordinary PostgreSQL migration only');
try { if ((await lstat(migrationTarget)).isSymbolicLink()) throw new Error('Refuse symlink migration target'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
await copyFile(migrationSource, migrationTarget);
}
process.stdout.write(JSON.stringify({ build: 'syntax-checked native ESM copy', directory: resolve('dist'), typescript: 'native type stripping' }) + '\n');
