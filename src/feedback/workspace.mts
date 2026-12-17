import { sha256 } from '../artifacts/source.mts';
import { readConversationTurn } from '../conversation/service.mts';
import { withExistingPostgresSession } from '../postgres/async-transaction.mts';
import { projectPostgres } from '../research-project/persistence.mts';
import { inspectResearchProject, readResearchPublication } from '../research-project/project.mts';
import { hashPattern, isRevision, supportedPublication } from './publication.mts';

export type AnswerTarget = { revision: number; bodySha256: string };
export type WorkspaceFeedback = AnswerTarget & { version: number; rating: 1 | 3 | 5 | null };
type Binding = { projectDir: string; projectId: string; conversationId: string; messageId: string };
type Row = {
  rating: WorkspaceFeedback['rating'];
  version: number;
  body_sha256: string;
  payload_hash: string;
};
const events = 'answer_feedback_events';
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
function change(input: unknown): WorkspaceFeedback {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).sort().join(',') !== 'bodySha256,rating,revision,version'
  )
    fail('ANSWER_FEEDBACK_INPUT');
  const { revision, bodySha256, version, rating } = input as Record<string, unknown>;
  if (
    !isRevision(revision) ||
    typeof bodySha256 !== 'string' ||
    !hashPattern.test(bodySha256) ||
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < 0 ||
    version > 1000 ||
    (rating !== null && rating !== 1 && rating !== 3 && rating !== 5)
  )
    fail('ANSWER_FEEDBACK_INPUT');
  return { revision, bodySha256, version, rating };
}

// Credentials, workspace and Run all come from the authenticated mount. The
// client only supplies preconditions and an explicit rating (null = retract).
export async function ownerAnswerFeedback(
  { projectDir, projectId, conversationId, messageId }: Binding,
  input?: unknown
): Promise<WorkspaceFeedback> {
  const write = input === undefined ? undefined : change(input);
  const project = await inspectResearchProject({
    projectDir,
    expectedPostgresProjectId: projectId
  });
  const db = projectPostgres(project);
  if (!db || db.workspace !== projectId) fail('ANSWER_FEEDBACK_UNAVAILABLE');
  const turn = await readConversationTurn({ projectDir, conversationId, messageId });
  if (!turn?.task || turn.task.definition.projectId !== projectId)
    fail('ANSWER_FEEDBACK_NOT_FOUND');
  const { runId } = turn.task.definition;
  const { publication } = await readResearchPublication({ projectDir, runId });
  if (!supportedPublication(publication)) fail('ANSWER_FEEDBACK_NOT_PUBLISHED');
  const { receipt, content } = publication;
  const { revision, payloadHash } = receipt;
  if (receipt.runId !== runId || receipt.rootId !== runId) fail('ANSWER_FEEDBACK_NOT_FOUND');
  const bodySha256 = sha256(content.text);
  if (write && (write.revision !== revision || write.bodySha256 !== bodySha256))
    fail('ANSWER_FEEDBACK_STALE');
  // The Project has already opened this exact profile and validated the entire
  // receipt chain. Recheck the head under the Session's original write lock:
  // a correction may have committed while that read was in flight.
  return withExistingPostgresSession(
    { ...db, namespace: runId },
    { profileVersions: [2, 3, 4, 5, 6, 7], readOnly: !write },
    async (tx, tables) => {
      if (!tables.includes(events)) fail('ANSWER_FEEDBACK_UNAVAILABLE');
      const {
        rows: [head]
      } = await tx.query<{ revision: number; payload_hash: string; binding_hash: string }>(
        'SELECT revision,payload_hash,binding_hash FROM publication_versions WHERE run_id=$1 AND root_id=$1 ORDER BY revision DESC LIMIT 1',
        [runId]
      );
      if (
        !head ||
        head.revision !== revision ||
        head.payload_hash !== payloadHash ||
        head.binding_hash !== receipt.bindingHash
      )
        fail('ANSWER_FEEDBACK_STALE');
      const {
        rows: [last]
      } = await tx.query<Row>(
        'SELECT version,rating,body_sha256,payload_hash FROM answer_feedback_events WHERE run_id=$1 AND revision=$2 ORDER BY version DESC LIMIT 1',
        [runId, revision]
      );
      if (last && (last.body_sha256 !== bodySha256 || last.payload_hash !== payloadHash))
        fail('ANSWER_FEEDBACK_UNAVAILABLE');
      const current = {
        revision,
        bodySha256,
        version: last?.version ?? 0,
        rating: last?.rating ?? null
      };
      if (!write) return current;
      // Accept a duplicate only for the immediately preceding transition. A
      // delayed submit must never revive feedback that has since been retracted.
      if (
        write.rating === current.rating &&
        (write.version === current.version || write.version + 1 === current.version)
      )
        return current;
      if (write.version !== current.version || current.version >= 1000)
        fail('ANSWER_FEEDBACK_STALE');
      const version = current.version + 1;
      await tx.query(
        'INSERT INTO answer_feedback_events(run_id,revision,payload_hash,body_sha256,version,rating) VALUES($1,$2,$3,$4,$5,$6)',
        [runId, revision, payloadHash, bodySha256, version, write.rating]
      );
      return { ...current, version, rating: write.rating };
    }
  );
}
