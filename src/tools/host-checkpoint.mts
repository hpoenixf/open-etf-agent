import { isDeepStrictEqual } from 'node:util';
import {
  encodeCsv,
  validateArtifactProtection,
  validateProtectedArtifactDescriptor
} from '../artifacts/store.mts';
import { validateProtectedReportReceipt } from '../artifacts/report.mts';
import { validateSourceDescriptor } from '../artifacts/result-store.mts';
import { sha256 } from '../artifacts/source.mts';

type UnknownRecord = Record<string, unknown>;

type ProtectedHostSnapshot = {
  readonly schemaVersion: 'tool-host-protected@1';
  readonly protection: ReturnType<typeof validateArtifactProtection>;
  readonly definitionsHash: string;
  readonly results: readonly UnknownRecord[];
  readonly methods: readonly [];
  readonly saveAttempted: boolean;
  readonly receipt: UnknownRecord | null;
};

function isRecord(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Identity of the submitted JSON call only, not source qualification or authority.
export function requestIdentity(original: unknown, effective: unknown, hookUsed: boolean): string {
  const canonical = JSON.stringify(
    ['tool-request@1', original, hookUsed, effective],
    (_key, value: unknown) =>
      isRecord(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]])
          )
        : value
  );
  return sha256(canonical);
}

export function recoveryFail(message: string): never {
  throw Object.assign(new Error(message), { code: 'RECOVERY_CHECKPOINT_MISMATCH' });
}

export function checkpointJsonStable(value: unknown): boolean {
  try {
    return isDeepStrictEqual(value, JSON.parse(JSON.stringify(value)));
  } catch {
    return false;
  }
}

export function validateProtectedHostSnapshot(
  snapshot: unknown,
  protection: unknown
): ProtectedHostSnapshot {
  const p = validateArtifactProtection(protection);
  if (
    !isRecord(snapshot) ||
    Object.keys(snapshot).sort().join(',') !==
      'definitionsHash,methods,protection,receipt,results,saveAttempted,schemaVersion' ||
    snapshot.schemaVersion !== 'tool-host-protected@1' ||
    !isDeepStrictEqual(snapshot.protection, p) ||
    typeof snapshot.definitionsHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(snapshot.definitionsHash) ||
    !Array.isArray(snapshot.results) ||
    snapshot.results.length > 4 ||
    Object.keys(snapshot.results).length !== snapshot.results.length ||
    !Array.isArray(snapshot.methods) ||
    snapshot.methods.length ||
    Object.keys(snapshot.methods).length ||
    typeof snapshot.saveAttempted !== 'boolean' ||
    (snapshot.receipt !== null && (!isRecord(snapshot.receipt) || !snapshot.saveAttempted))
  ) {
    recoveryFail('Invalid protected Host snapshot');
  }
  if (snapshot.receipt !== null) validateProtectedReportReceipt(snapshot.receipt);
  const seen = new Set<string>();
  const refs: readonly unknown[] = snapshot.results;
  for (const ref of refs) {
    validateSourceDescriptor(ref);
    // The existing source validator checks both the string reference and its linked identity.
    const { resultRef } = ref as { readonly resultRef: string };
    if (seen.has(resultRef)) recoveryFail('Invalid protected Host result set');
    seen.add(resultRef);
  }
  // Preserve the checkpoint wire shape, including canonical source and receipt payloads.
  return structuredClone(snapshot) as ProtectedHostSnapshot;
}

function invalidProtectedCsvResult(): never {
  throw Object.assign(new Error('INVALID_PROTECTED_CSV_RESULT'), {
    code: 'INVALID_PROTECTED_CSV_RESULT'
  });
}

export function validateProtectedCsvResult(
  call: unknown,
  result: unknown,
  protection: unknown
): unknown {
  if (
    !isRecord(call) ||
    Object.keys(call).sort().join(',') !== 'arguments,id,name' ||
    call.name !== 'create_csv' ||
    typeof call.id !== 'string' ||
    !call.id ||
    call.id.length > 200 ||
    /[\u0000-\u001f]/.test(call.id) ||
    !isRecord(call.arguments) ||
    Object.keys(call.arguments).join(',') !== 'rows' ||
    !isRecord(result) ||
    Object.keys(result).sort().join(',') !==
      'callId,dispatched,durationMs,requestHash,status,value' ||
    result.callId !== call.id ||
    result.status !== 'succeeded' ||
    result.dispatched !== true ||
    typeof result.durationMs !== 'number' ||
    !Number.isFinite(result.durationMs) ||
    result.durationMs < 0 ||
    result.requestHash !== requestIdentity(call, call, false)
  ) {
    invalidProtectedCsvResult();
  }

  // The existing artifact validator owns the descriptor fields; check the bytes of this call.
  const descriptor: { readonly sha256: string; readonly bytes: number } =
    validateProtectedArtifactDescriptor(result.value, protection, 'csv');
  const bytes = Buffer.from(encodeCsv(call.arguments.rows));
  if (descriptor.sha256 !== sha256(bytes) || descriptor.bytes !== bytes.length) {
    invalidProtectedCsvResult();
  }
  return descriptor;
}

export function assertHostSnapshotVersion(snapshot: unknown, protection?: unknown): void {
  if (protection !== undefined) {
    validateProtectedHostSnapshot(snapshot, protection);
    return;
  }
  const versioned = snapshot as { readonly schemaVersion?: unknown } | null | undefined;
  if (versioned?.schemaVersion !== 'tool-host@2') {
    throw Object.assign(
      new Error(
        'UNSUPPORTED_HOST_SNAPSHOT_VERSION: finish old Runs before upgrading; stored results and artifacts remain readable'
      ),
      { code: 'UNSUPPORTED_HOST_SNAPSHOT_VERSION' }
    );
  }
}
