// Compile-only checks for the public receipt and artifact read/write boundaries.
import {
  openArtifactStore,
  validateProtectedArtifactDescriptor,
  type ArtifactDescriptor,
  type OutputProof
} from '../../src/artifacts/store.mts';
import {
  saveReport,
  validateProtectedReportReceipt,
  type ReportReceipt
} from '../../src/artifacts/report.mts';
declare const raw: unknown;
declare const directory: string;
declare const body: Parameters<typeof saveReport>[0];
const store = await openArtifactStore({ directory, protection: raw });
const record: ArtifactDescriptor<'markdown'> = await store.put({
  format: 'markdown',
  content: '# title'
});
const size: number = record.bytes;
const bytes: Buffer = (await store.read(record.artifactId)).bytes;
const receipt: ReportReceipt = await saveReport(body);
const proof: OutputProof = await store.protectedOutputProof(
  validateProtectedReportReceipt(receipt)
);
const attachment = validateProtectedArtifactDescriptor(raw, store.protection, 'csv');
const csv: 'csv' = attachment.format;
const path: 'report.md' = proof.output.reportReceipt.path;
const revision = await store.readRevision(receipt.revisionId);
if (revision.schemaVersion === 'protected-artifact-revision@2') {
  const owner: string = revision.protection.authorityId;
  const refs: string[] = revision.dependencies.map((item) => item.resultRef);
  void [owner, refs];
}
// @ts-expect-error PDF originals require bytes, never a local filename
await store.put({ format: 'pdf', content: 'local.pdf' });
// @ts-expect-error a wire descriptor exposes a byte count, not the original bytes
const contents: Buffer = record.bytes;
// @ts-expect-error a report receipt cannot be inferred from an unvalidated wire input
await store.protectedOutputProof(raw);
// @ts-expect-error only the protected CSV/Markdown descriptors are supported
validateProtectedArtifactDescriptor(raw, store.protection, 'html');
void [size, bytes, csv, path, contents];
