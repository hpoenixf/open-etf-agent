import {
  type AcquiredSource,
  type ProtectedSourceBinding,
  bindProtectedSource,
  normalizeDocumentCatalog,
  readCatalogPage,
  readFixturePage,
  validateSource
} from '../../src/artifacts/source.mts';
import { publishImmutable } from '../../src/storage/files.mts';
import { validateWebPage } from '../../src/artifacts/web-source.mts';
declare const raw: unknown;
const catalog = normalizeDocumentCatalog(raw);
const selected: AcquiredSource = readCatalogPage(catalog, {
  documentId: catalog.documents[0].id,
  page: 1
});
const source = validateSource(raw);
const media: 'text/plain; charset=utf-8' = source.mediaType;
const binding: ProtectedSourceBinding = bindProtectedSource({
  authority: raw,
  manifest: raw,
  source,
  resultRef: raw
});
const ref: string = binding.resultRef;
const web = validateWebPage(selected);
const count: number = web.pageMap[0].bytes;
await publishImmutable('folder', 'sample', source.text);
// @ts-expect-error a catalog page number is not a string
await readFixturePage({ documentId: 'atlas-a', page: '1' });
// @ts-expect-error a frozen catalog cannot be rewritten
catalog.documents[0].pages[0] = 'replacement';
// @ts-expect-error publication accepts serialized data, not the document descriptor
await publishImmutable('folder', 'sample', source);
void [media, ref, count];
