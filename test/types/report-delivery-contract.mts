// Compile-only checks for offline exports and the owner/public assessment boundary.
import {
  exportReportBundle,
  verifyReportBundle,
  type ReportBundleReceipt
} from '../../src/artifacts/bundle.mts';
import {
  prepareReportAssessment,
  publicReportAssessment,
  validateReportAssessment,
  validatePublicReportAssessment,
  verifyReportDeliveryState,
  type ReportAssessment,
  type PublicReportAssessment
} from '../../src/artifacts/assessment.mts';
import { reportGuidanceFor } from '../../src/artifacts/guidance.mts';

declare const raw: unknown;
declare const text: string;
declare const args: Parameters<typeof prepareReportAssessment>[0];
const receipt: ReportBundleReceipt = await exportReportBundle({
  projectDir: 'workspace',
  runId: 'r',
  directory: 'out'
});
const checked: true = (
  await verifyReportBundle({ directory: 'out', expectedManifest: receipt.manifestSha256 })
).verified;
// @ts-expect-error exported bundle has not yet been verified
const premature = receipt.verified;
// @ts-expect-error task id must be explicit
await exportReportBundle({ projectDir: 'project', directory: 'out' });
const guidance: string = reportGuidanceFor({ reportGuidance: 'source-faithful-report@2' });
const assessed: ReportAssessment | null = prepareReportAssessment(args);
const proof: ReportAssessment = validateReportAssessment(raw, text);
const published: PublicReportAssessment = publicReportAssessment(proof, text);
const publicOnly: 'published-citation-assessment@1' = validatePublicReportAssessment(
  raw,
  text
).schemaVersion;
const bound: true = verifyReportDeliveryState(raw, { content: { text, assessment: published } });
for (const citation of published.citations) {
  if (citation.status === 'verified-source') {
    const ref: `result:sha256:${string}` = citation.resultRef;
    void ref;
  } else {
    // @ts-expect-error a refused citation has no verified reference
    void citation.resultRef;
  }
}
// @ts-expect-error never expose result descriptors or private ledger information
void published.basis;
// @ts-expect-error the public projection does not contain grant credentials
void published.grantId;
void [checked, premature, guidance, assessed, publicOnly, bound];
