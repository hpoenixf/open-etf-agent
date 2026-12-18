import { execFileSync } from 'node:child_process';

// Inspect built modules without evaluating them or asking the running Workspace
// for a list. A faulty deployment must not choose which assets we check.
const entry = '/gui.mjs';
const base = 'https://workspace-smoke.invalid';
const assetPath = /^\/(?:[a-z0-9_-]+\/){0,3}[a-z0-9][a-z0-9._-]{0,110}\.mjs$/;
const mime = (response) => response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
const parseModule = [
  'import { readFileSync } from "node:fs";',
  'import { SourceTextModule } from "node:vm";',
  'const module = new SourceTextModule(readFileSync(0, "utf8"));',
  'console.log(JSON.stringify(module.moduleRequests?.map(r => r.specifier) ?? module.dependencySpecifiers));'
].join('\n');

export class WorkspaceBrowserAssetFailure extends Error {
  constructor(code, asset) {
    super(code + ': ' + asset);
    this.code = code;
    this.asset = asset;
  }
}

function fail(kind, path) {
  throw new WorkspaceBrowserAssetFailure('browser-asset-' + kind, path);
}

function findImports(source, path) {
  try {
    return JSON.parse(
      execFileSync(
        process.execPath,
        ['--experimental-vm-modules', '--input-type=module', '-e', parseModule],
        {
          input: source,
          encoding: 'utf8',
          maxBuffer: 64 * 1024,
          timeout: 5000,
          env: {},
          stdio: ['pipe', 'pipe', 'pipe']
        }
      )
    );
  } catch {
    fail('graph', path);
  }
}

export async function planWorkspaceBrowserModules(readBuiltAsset) {
  const modules = new Map();
  async function visit(path) {
    if (modules.has(path)) return;
    if (modules.size >= 64) fail('graph', path);
    let expected;
    try {
      expected = Buffer.from(await readBuiltAsset(path));
    } catch {
      fail('graph', path);
    }
    modules.set(path, expected);
    for (const specifier of findImports(expected, path)) {
      if (!specifier.startsWith('./') && !specifier.startsWith('../'))
        fail('graph', path);
      let target;
      try {
        target = new URL(specifier, base + path);
      } catch {
        fail('graph', path);
      }
      if (target.origin !== base || target.search || target.hash || !assetPath.test(target.pathname))
        fail('graph', path);
      await visit(target.pathname);
    }
  }
  await visit(entry);
  return modules;
}

export async function assertWorkspaceBrowserModules(get, modules) {
  const shell = await get('/');
  if (shell.status !== 200) fail('status', '/');
  if (mime(shell) !== 'text/html') fail('mime', '/');
  await shell.arrayBuffer();

  for (const [path, expected] of modules) {
    const response = await get(path);
    if (response.status !== 200) fail('status', path);
    if (!['text/javascript', 'application/javascript'].includes(mime(response)))
      fail('mime', path);
    if (!Buffer.from(await response.arrayBuffer()).equals(expected)) fail('bytes', path);
  }
}
