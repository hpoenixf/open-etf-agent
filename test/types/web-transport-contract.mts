import {
  acquireWebPage,
  acquireApprovedWebPdf,
  originalDirectGetTimeoutProof
} from '../../src/web/transport.mts';
async function transportContract(url: string, reason: unknown) {
  const page = await acquireWebPage({ url, allowedUrls: [url] });
  const contents: readonly string[] = page.pages;
  const pdf = await acquireApprovedWebPdf({ url });
  const original: Buffer = pdf.body;
  const proof: 'direct-original-get-close@1' | 'direct-original-robots-close@1' | undefined =
    originalDirectGetTimeoutProof(reason);
  // @ts-expect-error a PDF transport fact does not contain extracted pages
  const invalid = pdf.pages;
  // @ts-expect-error approval for a linked PDF does not permit redirects
  await acquireApprovedWebPdf({ url, allowedUrls: [url] });
  // @ts-expect-error explicit URL scope is required
  await acquireWebPage({ url });
  void [contents, original, proof, invalid];
}
void transportContract;
