import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exportResearchWorkspace, verifyResearchWorkspaceBackup, previewResearchWorkspaceImport, restoreResearchWorkspaceBackup, readImportedResearchOutput } from './workspace-backup.mjs';

export const WORKSPACE_BACKUP_HELP = `Portable, read-only research output backup.

Usage: node src/workspace-backup-cli.mjs <command> [options]
  export  --project DIR --out NEW_DIR [--runs ID,ID]
  verify  --bundle DIR [--expect-manifest SHA256]
  preview --bundle DIR --project EMPTY_DIR [--expect-manifest SHA256]
  restore --bundle DIR --project EMPTY_DIR --expect-preview SHA256 [--expect-manifest SHA256]
  read    --project DIR --run ID

Preview returns the exact previewId required by restore. A changed target or
bundle requires another preview. Restoring the same verified backup is a no-op;
conflicts preserve all existing content and fail the entire import.

The backup contains only previously committed report/answer outputs, citations,
charts and referenced artifact bytes. It preserves their original identities.
Credentials, project configuration, holdings/memory stores, external-send rules,
tasks, Session databases, prompts, raw logs and protected outputs are excluded.
Running tasks are counted as omitted; they cannot resume from this backup.
Delivered report and attachment contents are kept verbatim: this is an owner
backup, not a redacted public-sharing bundle. Use report-bundle for public export.
No provider, network request, database restore or deployment is performed.
`;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const specs = {
  export: ['project', 'out', 'runs?'], verify: ['bundle', 'expect-manifest?'],
  preview: ['bundle', 'project', 'expect-manifest?'], restore: ['bundle', 'project', 'expect-preview', 'expect-manifest?'],
  read: ['project', 'run'],
};

function parse(args) {
  const [command, ...input] = args, spec = specs[command], options = {};
  if (!spec) fail('WORKSPACE_BACKUP_CLI_COMMAND');
  while (input.length) {
    const key = input.shift();
    if (!key?.startsWith('--') || !spec.some(item => item.replace('?', '') === key.slice(2)) || Object.hasOwn(options, key.slice(2))) fail('WORKSPACE_BACKUP_CLI_OPTIONS');
    const value = input.shift(); if (!value || value.startsWith('--')) fail('WORKSPACE_BACKUP_CLI_OPTIONS');
    options[key.slice(2)] = value;
  }
  if (spec.some(key => !key.endsWith('?') && !options[key])) fail('WORKSPACE_BACKUP_CLI_OPTIONS');
  return { command, options };
}

export async function runWorkspaceBackupCli(args, { stdout = process.stdout, stderr = process.stderr, signals = process } = {}) {
  if (!args.length || args.length === 1 && ['--help', '-h', 'help'].includes(args[0])) { stdout.write(WORKSPACE_BACKUP_HELP); return 0; }
  const stop = new AbortController(), cancel = () => stop.abort();
  signals.on('SIGINT', cancel); signals.on('SIGTERM', cancel);
  try {
    const { command, options: o } = parse(args);
    const projectDir = o.project ? resolve(o.project) : undefined;
    const directory = o.bundle ? resolve(o.bundle) : o.out ? resolve(o.out) : undefined;
    const options = { projectDir, directory, expectedManifestSha256: o['expect-manifest'] };
    let result;
    if (command === 'export') result = await exportResearchWorkspace({ ...options, ...(o.runs ? { runIds: o.runs.split(',') } : {}), signal: stop.signal });
    else if (command === 'verify') {
      const verified = await verifyResearchWorkspaceBackup(options);
      result = { schemaVersion: verified.schemaVersion, manifestSha256: verified.manifestSha256, verified: true, outputs: verified.manifest.outputs.length, files: verified.manifest.files.length };
    } else if (command === 'preview') result = await previewResearchWorkspaceImport(options);
    else if (command === 'restore') result = await restoreResearchWorkspaceBackup({ ...options, expectedPreview: o['expect-preview'], signal: stop.signal });
    else result = await readImportedResearchOutput({ projectDir, runId: o.run });
    stdout.write(JSON.stringify(result) + '\n'); return 0;
  } catch (error) {
    const code = typeof error?.code === 'string' && /^WORKSPACE_BACKUP_[A-Z0-9_]+$/.test(error.code) ? error.code : error?.name === 'AbortError' ? 'WORKSPACE_BACKUP_CANCELLED' : 'WORKSPACE_BACKUP_FAILED';
    stderr.write(JSON.stringify({ code }) + '\n'); return 1;
  } finally { signals.off('SIGINT', cancel); signals.off('SIGTERM', cancel); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await runWorkspaceBackupCli(process.argv.slice(2));
