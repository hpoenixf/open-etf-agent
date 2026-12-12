// Editor/build utility only. The Workspace and the release archive do not load this file.
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const brandMarkTypeSource = fileURLToPath(
  new URL('../src/gui/brand-mark.mts', import.meta.url)
);
const browserAsset = new URL('../src/gui/brand-mark.mjs', import.meta.url);
const header =
  '// Generated from brand-mark.mts. Change the TypeScript and run node scripts/browser-brand-mark.mjs --write.\n';

async function ordinaryFile(path) {
  if (!(await lstat(path)).isFile())
    throw new Error('Browser brand asset requires an ordinary file');
}

// Use the repository's pinned dev compiler, not cross-version raw bytes from
// Node's experimental stripTypeScriptTypes. No bundler or runtime compiler.
export function renderBrowserBrandMark(source) {
  const result = ts.transpileModule(source, {
    fileName: 'brand-mark.mts',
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

export function assertBrowserBrandMarkCurrent(source, generated) {
  if (generated !== renderBrowserBrandMark(source))
    throw new Error('Stale browser brand asset; run node scripts/browser-brand-mark.mjs --write');
}

export async function verifyBrowserBrandMark() {
  await ordinaryFile(brandMarkTypeSource);
  await ordinaryFile(browserAsset);
  assertBrowserBrandMarkCurrent(
    await readFile(brandMarkTypeSource, 'utf8'),
    await readFile(browserAsset, 'utf8')
  );
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 0 || (args.length === 1 && args[0] === '--check'))
    await verifyBrowserBrandMark();
  else if (args.length === 1 && args[0] === '--write') {
    await ordinaryFile(brandMarkTypeSource);
    await ordinaryFile(browserAsset);
    const generated = renderBrowserBrandMark(await readFile(brandMarkTypeSource, 'utf8'));
    await writeFile(browserAsset, generated, 'utf8');
  } else throw new Error('Usage: node scripts/browser-brand-mark.mjs [--check|--write]');
}
