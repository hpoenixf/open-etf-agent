import type { Checkpoint, Plan, Prepared, Published, Receipt, Version } from './contracts.mts';
import type { RunRow } from './row-view.mts';
import {
  canonical,
  digest,
  fail,
  fields,
  hash,
  json,
  parsed,
  MAX_CHECKPOINT_JSON
} from './codec.mts';
import {
  PUBLICATION_TEXT_MAX_BYTES,
  validatePublication,
  validatePublicationReceipt,
  committedPublicationEvent
} from '../artifacts/publication.mts';

// Session owns revision identity, event coherence and the replacement budget.
// No connection, lock, writer or witness crosses this boundary. The owner
// validates grants and executes the plan inside its original transaction.
const MAX_PUBLICATION_JSON = 6 * PUBLICATION_TEXT_MAX_BYTES + 393216;

export function decodePublicationFacts(
  row: Pick<RunRow, 'run_id' | 'root_id' | 'definition'>,
  versions: readonly Version[],
  slot: { event: string } | undefined,
  protectedProfile: boolean,
  protectedOutput: unknown
) {
  if (!versions.length) {
    if (slot) fail('PUBLICATION_IDENTITY_UNAVAILABLE');
    return [];
  }
  try {
    if (versions.length > 3 || !slot) fail('PUBLICATION_IDENTITY_UNAVAILABLE');
    const values = versions.map((version, index) => {
      if (version.root_id !== row.root_id || version.revision !== index + 1)
        fail('PUBLICATION_IDENTITY_UNAVAILABLE');
      const content = parsed(version.body, MAX_PUBLICATION_JSON);
      const prepared = validatePublication({
        schemaVersion: 'publication@1',
        runId: row.run_id,
        rootId: row.root_id,
        blockId: 'answer',
        content,
        payloadHash: version.payload_hash
      });
      const binding = parsed<{
        definitionHash: string;
        hostHash: string;
        protectedOutputHash?: string;
      }>(version.binding, 1024);
      fields(binding, [
        'definitionHash',
        'hostHash',
        ...(protectedProfile ? ['protectedOutputHash'] : [])
      ]);
      if (protectedProfile) {
        if (!protectedOutput || binding.protectedOutputHash !== digest(canonical(protectedOutput)))
          fail('PUBLICATION_IDENTITY_UNAVAILABLE');
      }
      if (
        binding.definitionHash !== digest(row.definition) ||
        !hash(binding.hostHash) ||
        digest(canonical(binding)) !== version.binding_hash
      )
        fail('PUBLICATION_IDENTITY_UNAVAILABLE');
      const receipt = validatePublicationReceipt({
        schemaVersion: 'publication-receipt@1',
        runId: row.run_id,
        rootId: row.root_id,
        blockId: 'answer',
        revision: version.revision,
        deliveryOrdinal: 1,
        payloadHash: prepared.payloadHash,
        bindingHash: version.binding_hash
      });
      return { receipt, content: structuredClone(prepared.content) };
    });
    if (
      canonical(parsed(slot.event, MAX_PUBLICATION_JSON)) !==
      canonical(committedPublicationEvent(values.at(-1)))
    )
      fail('PUBLICATION_IDENTITY_UNAVAILABLE');
    return values;
  } catch {
    fail('PUBLICATION_IDENTITY_UNAVAILABLE');
  }
}
export function planPublication(
  row: Pick<RunRow, 'run_id' | 'root_id' | 'definition' | 'snapshot'>,
  prepared: Prepared,
  expectedRevision: number | undefined,
  versions: readonly Published[],
  protectedOutput: unknown
): Plan {
  const replacing = expectedRevision !== undefined;
  const current = versions.at(-1);
  if (replacing && !current) fail('PUBLICATION_NOT_FOUND');
  if (replacing && current!.receipt.revision !== expectedRevision)
    fail('PUBLICATION_REVISION_MISMATCH');
  const binding = {
    definitionHash: digest(row.definition),
    hostHash: digest(canonical(parsed<Checkpoint>(row.snapshot, MAX_CHECKPOINT_JSON).host ?? null)),
    ...(protectedOutput ? { protectedOutputHash: digest(canonical(protectedOutput)) } : {})
  };
  const bindingHash = digest(canonical(binding));
  if (
    current &&
    current.receipt.payloadHash === prepared.payloadHash &&
    current.receipt.bindingHash === bindingHash
  )
    return { receipt: structuredClone(current.receipt), idempotent: true };
  if (current && !replacing) fail('PUBLICATION_REPLACE_REQUIRED');
  if (current?.receipt.revision! >= 3) fail('PUBLICATION_MODIFICATION_LIMIT');
  const receipt = validatePublicationReceipt({
    schemaVersion: 'publication-receipt@1',
    runId: row.run_id,
    rootId: row.root_id,
    blockId: 'answer',
    revision: (current?.receipt.revision ?? 0) + 1,
    deliveryOrdinal: 1,
    payloadHash: prepared.payloadHash,
    bindingHash
  });
  const event = json(
    committedPublicationEvent({ receipt, content: prepared.content }),
    MAX_PUBLICATION_JSON
  );
  return {
    receipt,
    idempotent: false,
    operations: [
      [
        'INSERT INTO publication_versions(run_id,root_id,revision,body,payload_hash,binding,binding_hash) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [
          row.run_id,
          row.root_id,
          receipt.revision,
          json(prepared.content, MAX_PUBLICATION_JSON),
          receipt.payloadHash,
          json(binding, 1024),
          bindingHash
        ],
        false
      ],
      current
        ? ['UPDATE publication_events SET event=$1 WHERE run_id=$2', [event, row.run_id], true]
        : ['INSERT INTO publication_events(run_id,event) VALUES($1,$2)', [row.run_id, event], false]
    ]
  };
}
export function matchPublication(identity: Receipt, versions: readonly Published[]) {
  const value = versions.find((item) => item.receipt.revision === identity.revision);
  if (!value || canonical(value.receipt) !== canonical(identity))
    fail('PUBLICATION_IDENTITY_UNAVAILABLE');
  return structuredClone(value);
}
