import type { State } from './contracts.mts';

type Transition = {
  requestId: string;
  from: State;
  owner: string;
  fence: number;
  reservationId: string;
  updatedAt: number;
} & (
  | { to: 'dispatched'; deadlineCutoff: number }
  | { to: Exclude<State, 'dispatched'>; deadlineCutoff?: never }
);

// One conditional statement for local SQLite and native PostgreSQL. The Admission owner still validates identity, prior stops and proof.
export function admissionTransitionStatement({
  requestId,
  from,
  to,
  owner,
  fence,
  reservationId,
  updatedAt,
  deadlineCutoff
}: Transition): { sql: string; params: (string | number)[] } {
  const dispatch = to === 'dispatched';
  if (dispatch && (deadlineCutoff === undefined || !Number.isSafeInteger(deadlineCutoff))) {
    throw Object.assign(new Error('ADMISSION_DEADLINE_REQUIRED'), {
      code: 'ADMISSION_DEADLINE_REQUIRED'
    });
  }
  return {
    sql:
      'UPDATE requests SET state=$1,updated_at=$2 WHERE request_id=$3 AND state=$4 AND owner=$5 AND fence=$6 AND reservation_id=$7' +
      (dispatch ? ' AND deadline_at>$8' : ''),
    params: [
      to,
      updatedAt,
      requestId,
      from,
      owner,
      fence,
      reservationId,
      ...(dispatch && deadlineCutoff !== undefined ? [deadlineCutoff] : [])
    ]
  };
}
