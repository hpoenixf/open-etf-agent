// Source and packaged servers resolve the same output relative to their package.
// Do not search src or compile TypeScript when starting a server.
import { readFile } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { pathToFileURL } from 'node:url';

const packageFile = findPackageJSON(import.meta.url);

export function browserAssetUrl(file: string): URL {
  if (!/^(?:[a-z-]+\.mjs|vendor\/marked-16\.4\.2\.mjs)$/.test(file))
    throw new Error('Invalid browser build asset');
  if (!packageFile) throw new Error('Workspace package metadata is missing');
  return new URL('./dist/browser/' + file, pathToFileURL(packageFile));
}

export async function readBrowserAsset(file: string): Promise<Buffer> {
  return await readFile(browserAssetUrl(file)).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(
      'Missing browser build asset ' +
        file +
        '; run npm run build in the source checkout or reinstall the complete release archive',
      { cause: error }
    );
  });
}
