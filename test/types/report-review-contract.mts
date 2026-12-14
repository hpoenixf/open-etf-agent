// The review interface makes advisory findings distinct from publication authority.
import {
  createReviewFixtureGateway,
  executeReportReview,
  prepareReportReview,
  submitReportReview,
  validateReportReviewRequest,
  validateReportReviewResponse,
  type ReportReviewFindings,
  type ReportReviewRecord,
  type ReportReviewRequest
} from '../../src/artifacts/review.mts';

declare const raw: unknown;
declare const directory: string;
declare const revisionId: string;
const request: ReportReviewRequest = validateReportReviewRequest(raw);
const revised: ReportReviewRequest = await prepareReportReview({
  sourceDirectory: directory,
  revisionId,
  requestId: 'r'
});
const checked: ReportReviewFindings = validateReportReviewResponse(raw, request);
const revision: 'open-etf-artifact-revision@1' = revised.packet.revision.schemaVersion;
const quote: string = checked.findings[0].evidence[0].quote;
const prepared = await submitReportReview({ directory, request });
const runId: string = prepared.runId;
const record: ReportReviewRecord = await executeReportReview({
  directory,
  runId,
  gateway: createReviewFixtureGateway()
});
const authority: 'advisory-only' = record.authority;
const status: 'unreviewed' = record.semanticStatus;
// @ts-expect-error a reviewed record has no publication receipt
void record.publication;
// @ts-expect-error review advice cannot be passed as the original packet
validateReportReviewResponse(raw, record);
// @ts-expect-error a model binding cannot execute a run
await executeReportReview({ directory, runId, gateway: record.gatewayBinding });
void [revision, quote, authority, status];
