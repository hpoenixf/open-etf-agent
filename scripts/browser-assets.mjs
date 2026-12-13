// Editor/build utility only. The Workspace and release archive do not run this compiler.
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const browserAssets = new Map(
  [
    'brand-mark',
    'financial-chart-view',
    'answer-image',
    'markdown',
    'owner-memory',
    'home-recommendations',
    'schedule-management-page',
    'public-pdf-navigation',
    'guest',
    'gui'
  ].map((name) => [
    name,
    {
      typed: new URL('../src/gui/' + name + '.mts', import.meta.url),
      generated: new URL(
        name === 'guest' ? '../src/guest-ui/guest.mjs' : '../src/gui/' + name + '.mjs',
        import.meta.url
      )
    }
  ])
);
browserAssets.set('login', {
  typed: new URL('../src/account-ui/login.mts', import.meta.url),
  generated: new URL('../src/account-ui/login.mjs', import.meta.url)
});
export const browserTypeSources = new Set(
  [...browserAssets.values()].map(({ typed }) => fileURLToPath(typed))
);

function assetByName(name) {
  const asset = browserAssets.get(name);
  if (!asset) throw new Error('Unknown typed browser asset: ' + name);
  return asset;
}

async function ordinaryFile(path) {
  if (!(await lstat(path)).isFile()) throw new Error('Browser asset requires an ordinary file');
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
      verbatimModuleSyntax: true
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

export async function verifyBrowserAssets() {
  for (const [name, { typed, generated }] of browserAssets) {
    await ordinaryFile(typed);
    await ordinaryFile(generated);
    assertBrowserAssetCurrent(
      name,
      await readFile(typed, 'utf8'),
      await readFile(generated, 'utf8')
    );
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 0 || (args.length === 1 && args[0] === '--check'))
    await verifyBrowserAssets();
  else if (args.length === 1 && args[0] === '--write') {
    for (const [name, { typed, generated }] of browserAssets) {
      await ordinaryFile(typed);
      await ordinaryFile(generated);
      await writeFile(generated, renderBrowserAsset(name, await readFile(typed, 'utf8')), 'utf8');
    }
  } else throw new Error('Usage: node scripts/browser-assets.mjs [--check|--write]');
}
