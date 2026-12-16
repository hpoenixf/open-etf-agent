import { isDeepStrictEqual } from 'node:util';
import {
  assessmentCanonical,
  assessmentHash,
  prepareReportAssessment
} from '../artifacts/assessment.mts';
import type { createResultStore } from '../artifacts/result-store.mts';
import { reportReferenceIssue } from '../artifacts/result-store.mts';
import type { ResultReferenceBasis } from '../artifacts/result-contract.mts';
import {
  REPORT_TEXT_MAX_BYTES,
  saveReport,
  verifyRecoveredReport,
  verifyReportProjection
} from '../artifacts/report.mts';
import { sha256 } from '../artifacts/source.mts';
import type { openArtifactStore } from '../artifacts/store.mts';
import { webOriginalArtifactId } from '../artifacts/web-source.mts';
import type { RuntimeToolCall as Call } from '../runtime/proposal.mts';
import type {
  Correction,
  HostSnapshot,
  Method,
  Receipt,
  ReplayResult,
  Source,
  SourceAccess,
  ToolBinding,
  ToolHostOptions
} from './host-contract.mts';
import { checkpointJsonStable, recoveryFail } from './host-checkpoint.mts';
import { fail, fields, object } from './host-input.mts';

type ReportState = Pick<HostSnapshot, 'receipt' | 'saveAttempted'>;
type ReportRefusal =
  | { error: string; validation: Correction }
  | { error: 'REPORT_CITATIONS_DEGRADED'; deliveryAssessment: unknown };
type ReportScope = {
  directory: string;
  results: Awaited<ReturnType<typeof createResultStore>>;
  artifacts: Awaited<ReturnType<typeof openArtifactStore>>;
  readSource(ref: string): Promise<Source>;
  verifyOriginal(source: Source): Promise<void>;
  readMethods(): Method[];
  scopeHash(): string;
  hooks: boolean;
  protectedAccess?: SourceAccess;
  answerDelivery: boolean;
  runIdentity: ToolHostOptions['runIdentity'];
  canOfferReferenceCorrection: ToolHostOptions['canOfferReferenceCorrection'];
};

const inputRejection = 'builtin-report-input-validation@1';
const referenceRejection = 'builtin-report-reference-validation@1';
const reportRefusal = Symbol('original-report-refusal');
type Refusal =
  | { kind: 'input'; code: string }
  | { kind: 'references'; code: string; basis: readonly ResultReferenceBasis[] }
  | {
      kind: 'degraded';
      basis: Parameters<typeof prepareReportAssessment>[0]['basis'];
      scopeHash: string;
    };
type ReportError = Error & { [reportRefusal]?: Refusal };
function refuse(evidence: Refusal): never {
  const error: ReportError = new Error(
    evidence.kind === 'degraded' ? 'REPORT_CITATIONS_DEGRADED' : evidence.code
  );
  error[reportRefusal] = evidence;
  throw error;
}
type ReportInput = { text: string; sourceIds: string[]; attachmentIds?: unknown[] };

function reportInputFail(code: string): never {
  return refuse({ kind: 'input', code });
}
function validateReportInputShape(args: unknown): asserts args is ReportInput {
  const names = Object.hasOwn(args || {}, 'attachmentIds')
    ? ['text', 'sourceIds', 'attachmentIds']
    : ['text', 'sourceIds'];
  if (
    !object(args) ||
    Object.keys(args).length !== names.length ||
    names.some((k) => !Object.hasOwn(args, k))
  )
    reportInputFail('REPORT_ARGUMENT_FIELDS');
  if (
    typeof args.text !== 'string' ||
    !args.text.trim() ||
    Buffer.byteLength(args.text) > REPORT_TEXT_MAX_BYTES
  )
    reportInputFail('REPORT_TEXT_INVALID');
  if (
    !Array.isArray(args.sourceIds) ||
    !args.sourceIds.length ||
    args.sourceIds.length > 64 ||
    new Set(args.sourceIds).size !== args.sourceIds.length ||
    args.sourceIds.some((id) => typeof id !== 'string')
  )
    reportInputFail('REPORT_SOURCE_IDS_INVALID');
  if (
    args.attachmentIds !== undefined &&
    (!Array.isArray(args.attachmentIds) ||
      args.attachmentIds.length > 16 ||
      new Set(args.attachmentIds).size !== args.attachmentIds.length)
  )
    reportInputFail('REPORT_ATTACHMENT_IDS_INVALID');
}

export function isReportRejection(result: ReplayResult): boolean {
  const version = result?.validation?.schemaVersion;
  return version === inputRejection || version === referenceRejection;
}

// This capability uses the Host's already scoped Result/Artifact owners. It
// cannot register itself, authorize dispatch, or publish the Runtime answer.
export function createReportTool({
  directory,
  results,
  artifacts,
  readSource,
  verifyOriginal,
  readMethods,
  scopeHash,
  hooks,
  protectedAccess,
  answerDelivery,
  runIdentity,
  canOfferReferenceCorrection
}: ReportScope) {
  let receipt: Receipt | null = null;
  let saveAttempted = false;
  const protection = protectedAccess !== undefined;
  const untouched = () => !hooks && !protection && !saveAttempted && !receipt;

  function reportAttachments(args: ReportInput, sources: readonly Source[]) {
    const ids = new Set(args.attachmentIds ?? []);
    // Order is part of the immutable Revision, independent of citation order.
    for (const source of sources) if (source.pdf) ids.add(source.pdf.originalArtifactId);
    for (const source of sources) if (source.web) ids.add(webOriginalArtifactId(source.web));
    return [...ids];
  }
  async function readSelection(args: ReportInput) {
    const resultRefs = await Promise.all(args.sourceIds.map((id) => results.resolve(id)));
    const selected = await Promise.all(resultRefs.map((ref) => readSource(ref.resultRef)));
    return { resultRefs, selected };
  }
  async function assessReport(args: ReportInput, callId = 'assessment') {
    const basis = await results.referenceBasis();
    const selected = [];
    for (const ref of basis.filter((r) => r.kind === 'source')) {
      const source = await readSource(ref.resultRef);
      await verifyOriginal(source);
      if (args.sourceIds.includes(source.sourceId)) selected.push(source);
    }
    for (const id of args.attachmentIds ?? []) await artifacts.read(id);
    if (reportAttachments(args, selected).length > 16) fail('Too many original attachments');
    return prepareReportAssessment({
      call: { id: callId, name: 'save_report', arguments: args },
      basis,
      ...runIdentity!,
      scopeHash: scopeHash()
    });
  }

  async function validateReceipt(value: Receipt) {
    if (protectedAccess) {
      const output = await protectedAccess.output();
      if (!output || !isDeepStrictEqual(output.reportReceipt, value))
        recoveryFail('Protected report registration mismatch');
    }
    await verifyRecoveredReport(directory, artifacts, value, recoveryFail);
  }
  async function answerCandidate(call: Call, result: ReplayResult) {
    if (!result?.deliveryAssessment) return null;
    if (
      !answerDelivery ||
      !runIdentity ||
      !untouched() ||
      call?.name !== 'save_report' ||
      result.status !== 'rejected' ||
      result.dispatched !== false ||
      result.callId !== call.id ||
      result.error !== 'REPORT_CITATIONS_DEGRADED' ||
      typeof result.durationMs !== 'number' ||
      !Number.isFinite(result.durationMs) ||
      result.durationMs < 0 ||
      Object.keys(result).some(
        (k) =>
          !['callId', 'status', 'dispatched', 'error', 'durationMs', 'deliveryAssessment'].includes(
            k
          )
      )
    )
      recoveryFail('Report delivery scope mismatch');
    validateReportInputShape(call.arguments);
    const expected = await assessReport(call.arguments, call.id);
    if (!expected || !isDeepStrictEqual(expected, result.deliveryAssessment))
      recoveryFail('Report delivery assessment mismatch');
    return { text: call.arguments.text, assessment: expected };
  }
  const binding: ToolBinding = {
    artifactEffects: true,
    description:
      'Save evidence-backed Markdown. sourceIds must be exact original sourceId values acquired in this Run (including original text, PDF, or Child-returned sources). A documentId is not a sourceId: copy the acquired sourceId unchanged, including its version and page suffix. Never put resultRef, calculation:sha256, or artifact:sha256 references in sourceIds. Only Host-registered calculate_change results carrying a calculation:sha256 resultRef are attached automatically and may be cited as [C1], [C2] in their acquisition order. A generic plugin result is not a registered calculation: describe it as a derived tool result without a [Cn] marker and cite its acquired original input sources. Cite original sources as [1], [2] in sourceIds order. Every literal numbered citation is validated, even in examples or a sentence saying it was not used. Do not write an unregistered calculation marker merely to say there were no calculations. Path is Host-owned. Only one dispatched save is allowed; a not-dispatched rejection may receive one Host-authorized parameter correction. Never retry an executed or unknown save.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: {
          type: 'string',
          minLength: 1,
          maxLength: REPORT_TEXT_MAX_BYTES,
          description: 'Complete Markdown, at most 256 KiB of UTF-8 text.'
        },
        sourceIds: {
          type: 'array',
          minItems: 1,
          uniqueItems: true,
          description:
            'Exact acquired original sourceId values only, not calculation/result/artifact references. Keep the source IDs returned by source-reading tools unchanged, including their version/page suffix. A documentId is not a sourceId. Fix citation text without changing already-valid sourceIds. Only registered calculate_change results with calculation:sha256 resultRefs are included automatically and cited as [C1], [C2]; generic plugin outputs do not create these numbered citations.',
          items: { type: 'string' }
        },
        attachmentIds: {
          type: 'array',
          maxItems: 16,
          uniqueItems: true,
          items: { type: 'string', pattern: '^artifact:sha256:[a-f0-9]{64}$' }
        }
      },
      required: ['text', 'sourceIds']
    },
    async validate(args) {
      validateReportInputShape(args);
      for (const id of args.attachmentIds ?? []) {
        const item = await artifacts.read(id);
        if (protection && item.format !== 'csv') fail('PROTECTED_CSV_SCOPE');
      }
      if (
        answerDelivery &&
        runIdentity &&
        untouched() &&
        (await canOfferReferenceCorrection?.()) === true
      ) {
        const assessment = await assessReport(args);
        if (assessment)
          refuse({ kind: 'degraded', basis: assessment.basis, scopeHash: assessment.scopeHash });
      }
      const referenceBasis =
        runIdentity && untouched() && (await canOfferReferenceCorrection?.()) === true
          ? await results.referenceBasis()
          : null;
      const originalSources: Source[] = [];
      for (const id of args.sourceIds) {
        // Exact acquired source identity wins. Only a positively owned typed
        // ref may skip source resolution, never an unknown or denied source.
        const typed =
          referenceBasis && !referenceBasis.some((x) => x.kind === 'source' && x.sourceId === id)
            ? referenceBasis.find((x) => x.resultRef === id)
            : null;
        if (typed && typed.kind !== 'source') continue;
        const ref = typed ?? (await results.resolve(id));
        const source = await readSource(ref.resultRef);
        await verifyOriginal(source);
        originalSources.push(source);
      }
      if (reportAttachments(args, originalSources).length > 16)
        fail('Too many original attachments');
      if (referenceBasis) {
        const code = reportReferenceIssue(args, referenceBasis);
        if (code) {
          for (const item of referenceBasis)
            if (item.kind === 'source') await verifyOriginal(await readSource(item.resultRef));
          refuse({ kind: 'references', code, basis: referenceBasis });
        }
      }
      const calculations = await results.listCalculations();
      for (const marker of args.text.matchAll(/\[(C?)([0-9]+)\]/g)) {
        const n = Number(marker[2]);
        if (n < 1 || n > (marker[1] ? calculations.length : args.sourceIds.length))
          fail('Unknown numbered acquired-result citation');
      }
      if (saveAttempted) fail('Save already attempted; inspect existing artifacts, do not retry');
    },
    async execute(args: ReportInput, { callId, signal }) {
      saveAttempted = true;
      const { resultRefs, selected } = await readSelection(args);
      const calculations = await Promise.all(
        (await results.listCalculations()).map(async (ref) => ({
          ref,
          value: await results.readCalculation(ref.resultRef)
        }))
      );
      receipt = await saveReport({
        directory,
        store: artifacts,
        text: args.text,
        selected,
        resultRefs,
        calculations,
        methods: readMethods(),
        attachmentIds: reportAttachments(args, selected),
        callId,
        signal,
        ...(protection
          ? {
              protectedOutput: {
                dependencies: await protectedAccess!.dependencies(),
                register: (proof) => protectedAccess!.register!(proof)
              }
            }
          : {})
      });
      return structuredClone(receipt);
    }
  };

  function refusal(call: Call, caught: unknown): ReportRefusal | null {
    const evidence = (caught as ReportError | null)?.[reportRefusal];
    if (!evidence) return null;
    if (evidence.kind === 'degraded') {
      const deliveryAssessment = prepareReportAssessment({
        call,
        basis: evidence.basis,
        ...runIdentity!,
        scopeHash: evidence.scopeHash
      });
      return { error: 'REPORT_CITATIONS_DEGRADED', deliveryAssessment };
    }
    if (call?.name !== 'save_report' || !untouched() || !checkpointJsonStable(call)) return null;
    const reference = evidence.kind === 'references';
    if (reference && !runIdentity) return null;
    return {
      error: evidence.code,
      validation: {
        schemaVersion: reference ? referenceRejection : inputRejection,
        code: evidence.code,
        repairable: true,
        requestHash: assessmentHash(call),
        ...(reference
          ? {
              ...runIdentity,
              scopeHash: scopeHash(),
              basis: evidence.basis,
              basisHash: assessmentHash(evidence.basis)
            }
          : {})
      }
    };
  }

  function verifyRefusal(call: Call, result: ReplayResult, selected: boolean): boolean {
    const v: Record<string, unknown> | undefined = result.validation;
    const reference = v?.schemaVersion === referenceRejection;
    const label = reference ? 'Reference' : 'Report';
    if (!selected || hooks || protection || (reference && !runIdentity))
      recoveryFail(label + ' correction scope mismatch');
    try {
      if (!reference) fields(call, ['id', 'name', 'arguments']);
      fields(result, ['callId', 'status', 'dispatched', 'error', 'validation', 'durationMs']);
      fields(v, [
        'schemaVersion',
        'code',
        'repairable',
        'requestHash',
        ...(reference ? ['runId', 'grantId', 'scopeHash', 'basis', 'basisHash'] : [])
      ]);
    } catch {
      recoveryFail(label + ' correction shape mismatch');
    }
    if (
      !checkpointJsonStable(call) ||
      call.name !== 'save_report' ||
      // The persisted reference verifier has always bound the original call
      // via requestHash and the stored scope rather than re-admitting its ID.
      (!reference &&
        (typeof call.id !== 'string' ||
          !call.id ||
          call.id.length > 200 ||
          /[\u0000-\u001f]/.test(call.id))) ||
      v.schemaVersion !== (reference ? referenceRejection : inputRejection) ||
      v.repairable !== true ||
      result.callId !== call.id ||
      result.status !== 'rejected' ||
      result.dispatched !== false ||
      result.error !== v.code ||
      typeof result.durationMs !== 'number' ||
      !Number.isFinite(result.durationMs) ||
      result.durationMs < 0 ||
      v.requestHash !== assessmentHash(call)
    )
      recoveryFail(label + ' correction identity mismatch');
    if (reference) {
      if (
        v.runId !== runIdentity!.runId ||
        v.grantId !== runIdentity!.grantId ||
        v.scopeHash !== scopeHash() ||
        !Array.isArray(v.basis) ||
        v.basis.length > 64 ||
        v.basisHash !== assessmentHash(v.basis) ||
        assessmentCanonical(v.basis) !==
          assessmentCanonical(results.snapshot().slice(0, v.basis.length))
      )
        recoveryFail('Reference correction identity mismatch');
      validateReportInputShape(call.arguments);
      if (reportReferenceIssue(call.arguments, v.basis) !== v.code)
        recoveryFail('Reference correction fact mismatch');
      return true;
    }
    try {
      validateReportInputShape(call.arguments);
    } catch (caught) {
      const evidence = (caught as ReportError | null)?.[reportRefusal];
      if (evidence?.kind === 'input' && evidence.code === v.code) return true;
    }
    recoveryFail('Report correction validator mismatch');
  }

  // The ordinary correction selector is synchronous. Recovery also verifies
  // the persisted original bytes before the decision can be replayed.
  async function verifyRefusalOriginals(result: ReplayResult) {
    if (result.validation?.schemaVersion === referenceRejection)
      await results.verifyReferenceBasis(result.validation.basis);
  }

  async function restore(saved: ReportState) {
    saveAttempted = saved.saveAttempted || Boolean(protectedAccess?.pendingSave);
    receipt = structuredClone(saved.receipt);
    if (receipt) {
      if (!saveAttempted) recoveryFail('Recovered receipt without save attempt');
      await validateReceipt(receipt);
    }
  }
  async function verifyAcknowledgement(value: unknown) {
    await validateReceipt(value as Receipt);
    if (JSON.stringify(value) !== JSON.stringify(receipt))
      recoveryFail('Recovered report acknowledgement mismatch');
  }
  async function projectCall(call: Call, result: ReplayResult) {
    const saved = result.value as Receipt;
    if (result.callId !== call.id || saved.operationId !== call.id)
      recoveryFail('Report call identity mismatch');
    validateReportInputShape(call.arguments);
    const artifact = await artifacts.read(saved.artifactId);
    const { resultRefs, selected } = await readSelection(call.arguments);
    await verifyReportProjection(
      {
        directory,
        receipt: saved,
        originalBytes: artifact.bytes,
        readCalculation: results.readCalculation,
        text: call.arguments.text,
        selected,
        resultRefs,
        attachmentIds: reportAttachments(call.arguments, selected)
      },
      recoveryFail
    );
    return {
      ...structuredClone(call),
      arguments: {
        ...structuredClone(call.arguments),
        text: {
          kind: 'persisted-report-text-ref',
          artifactId: saved.artifactId,
          revisionId: saved.revisionId,
          sha256: saved.sha256,
          bytes: saved.bytes,
          requestHash: assessmentHash(call),
          textSha256: sha256(call.arguments.text),
          textBytes: Buffer.byteLength(call.arguments.text),
          meaning:
            'Complete report text remains in the original call and persisted artifact; this is a history projection, not a new tool request or proof of task completion.'
        }
      }
    };
  }

  return {
    binding,
    refusal,
    verifyRefusal,
    verifyRefusalOriginals,
    answerCandidate,
    restore,
    verifyAcknowledgement,
    projectCall,
    snapshot: (): ReportState => ({ saveAttempted, receipt: structuredClone(receipt) }),
    get receipt() {
      return receipt && structuredClone(receipt);
    }
  };
}
