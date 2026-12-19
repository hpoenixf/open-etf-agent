// Editor/build utility only. The Workspace and release archive do not run this compiler.
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const browserAssets = new Map(
  [
    'brand-mark',
    'financial-chart-view',
    'answer-feedback',
    'clarification',
    'answer-image',
    'markdown',
    'owner-memory',
    'owner-timeline',
    'request-usage',
    'home-recommendations',
    'schedule-management-page',
    'saved-research',
    'planning-panel',
    'portfolio-intent',
    'public-pdf-navigation',
    'guest',
    'gui'
  ].map((name) => [
    name,
    {
      typed: new URL('../src/gui/' + name + '.mts', import.meta.url),
      legacy: new URL(
        name === 'guest' ? '../src/guest-ui/guest.mjs' : '../src/gui/' + name + '.mjs',
        import.meta.url
      )
    }
  ])
);
browserAssets.set('login', {
  typed: new URL('../src/account-ui/login.mts', import.meta.url),
  legacy: new URL('../src/account-ui/login.mjs', import.meta.url)
});
const dist = new URL('../dist/', import.meta.url);
export const browserOutput = new URL('./browser/', dist);
const vendor = 'vendor/marked-16.4.2.mjs';
const vendorSource = new URL('../src/gui/' + vendor, import.meta.url);
// Markdown is also a server dependency (citation identities) and remains in
// dist/src as native TypeScript with its pinned vendored dependency.
export const browserOnlyTypeSources = new Set(
  [...browserAssets]
    .filter(([name]) => name !== 'markdown' && name !== 'portfolio-intent')
    .map(([, { typed }]) => fileURLToPath(typed))
);

function assetByName(name) {
  const asset = browserAssets.get(name);
  if (!asset) throw new Error('Unknown typed browser asset: ' + name);
  return asset;
}

async function readAsset(url, hint = '') {
  const file = await lstat(url).catch((error) => {
    if (error.code === 'ENOENT') throw new Error('Missing browser asset: ' + url.pathname + hint);
    throw error;
  });
  if (!file.isFile()) throw new Error('Browser asset requires an ordinary file: ' + url.pathname);
  return readFile(url);
}

async function outputDirectory(url) {
  const stat = await lstat(url).catch((error) => {
    if (error.code === 'ENOENT')
      throw new Error('Missing browser build directory; run npm run build');
    throw error;
  });
  if (!stat.isDirectory()) throw new Error('Browser output must be an ordinary directory');
}

async function directory(url) {
  await mkdir(url, { recursive: true });
  await outputDirectory(url);
}

async function refuseLegacyCopies() {
  const source = new URL('../', import.meta.url);
  for (const { legacy } of browserAssets.values()) {
    const packaged = new URL(legacy.href.slice(source.href.length), dist);
    for (const file of [legacy, packaged]) {
      const stale = await lstat(file).catch((error) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (stale)
        throw new Error('Obsolete browser artifact: ' + file.pathname + '; remove it and rebuild');
    }
  }
}

// Use the repository's pinned dev compiler, not cross-version raw bytes from
// Node's experimental stripTypeScriptTypes. No bundler or runtime compiler.
export function renderBrowserAsset(name, source) {
  assetByName(name);
  const header =
    '// Generated from ' +
    name +
    '.mts. Change the TypeScript and run node scripts/browser-assets.mjs --write.\n';
  const result = ts.transpileModule(source, {
    fileName: name + '.mts',
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
      newLine: ts.NewLineKind.LineFeed,
      verbatimModuleSyntax: true,
      rewriteRelativeImportExtensions: true
    }
  });
  const errors = result.diagnostics.filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (errors.length)
    throw new Error(
      errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n')
    );
  return header + result.outputText;
}

export function assertBrowserAssetCurrent(name, source, generated) {
  if (generated !== renderBrowserAsset(name, source))
    throw new Error(
      'Stale browser asset ' + name + '; run node scripts/browser-assets.mjs --write'
    );
}

const buildHint = '; run npm run build';
export async function verifyBrowserAssets(output = browserOutput) {
  await refuseLegacyCopies();
  if (output === browserOutput) await outputDirectory(dist);
  await outputDirectory(output);
  const vendorDir = new URL('./vendor/', output);
  await outputDirectory(vendorDir);
  for (const [name, { typed }] of browserAssets) {
    assertBrowserAssetCurrent(
      name,
      (await readAsset(typed)).toString('utf8'),
      (await readAsset(new URL(name + '.mjs', output), buildHint)).toString('utf8')
    );
  }
  if (!(await readAsset(vendorSource)).equals(await readAsset(new URL(vendor, output), buildHint)))
    throw new Error('Stale browser vendor; run npm run build');
  const expected = new Set([...browserAssets.keys()].map((name) => name + '.mjs').concat('vendor'));
  if (
    (await readdir(output)).some((name) => !expected.has(name)) ||
    (await readdir(vendorDir)).some((name) => 'vendor/' + name !== vendor)
  )
    throw new Error('Unexpected browser build file; remove the stale browser output and rebuild');
}

async function writeAsset(url, bytes) {
  const file = await lstat(url).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (file && !file.isFile())
    throw new Error('Browser output must be an ordinary file: ' + url.pathname);
  await writeFile(url, bytes);
}

export async function writeBrowserAssets() {
  await refuseLegacyCopies();
  await directory(dist);
  await directory(browserOutput);
  await directory(new URL('./vendor/', browserOutput));
  for (const [name, { typed }] of browserAssets)
    await writeAsset(
      new URL(name + '.mjs', browserOutput),
      renderBrowserAsset(name, (await readAsset(typed)).toString('utf8'))
    );
  await writeAsset(new URL(vendor, browserOutput), await readAsset(vendorSource));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 0 || (args.length === 1 && args[0] === '--check'))
    await verifyBrowserAssets();
  else if (args.length === 1 && args[0] === '--write') await writeBrowserAssets();
  else throw new Error('Usage: node scripts/browser-assets.mjs [--check|--write]');
}
