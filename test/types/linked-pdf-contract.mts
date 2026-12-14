import {
  openLinkedWebPdfOwner,
  LINKED_PDF_NATIVE_TABLES,
  type LinkedPdfOptions
} from '../../src/pdf/linked.mts';
import {
  webTextProfile,
  webTextPageSizes,
  validWebTextPage
} from '../../src/artifacts/web-text-pages.mts';
declare const input: LinkedPdfOptions;
declare const wire: unknown;
const profile: string = webTextProfile('text/html');
if (validWebTextPage(wire, profile)) {
  const [raw, quoted, double] = webTextPageSizes(wire);
  const sum: number = raw + quoted + double;
  void sum;
}
const reader = openLinkedWebPdfOwner({ ...input, tableRevision: LINKED_PDF_NATIVE_TABLES });
const outcome = await reader.acquire('link', { attempt: 1 });
if (outcome.status === 'saved') {
  const count: number = outcome.pages;
  void count;
}
const page = await reader.readPage('link', 1);
if (page.kind === 'web-pdf-original-page') {
  const digest: string = page.sha256;
  void digest;
}
// @ts-expect-error An acquisition alone does not deliver page text
const text: string = outcome.text;
// @ts-expect-error Only indexed cells may be requested
await reader.readCell?.('link', { page: 1, column: 2 });
void text;
