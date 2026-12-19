import { lstat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { safeDirectory } from '../storage/files.mts';
import { ownerAnswerFeedback, type WorkspaceFeedback } from './workspace.mts';

const usage = `Usage:
  node src/answer-feedback-cli.mjs get --project DIR --project-id UUID --conversation ID --message ID
  node src/answer-feedback-cli.mjs set --project DIR --project-id UUID --conversation ID --message ID --revision 1..3 --answer-sha256 SHA256 --version N --rating 1|3|5
  node src/answer-feedback-cli.mjs withdraw --project DIR --project-id UUID --conversation ID --message ID --revision 1..3 --answer-sha256 SHA256 --version N

Requires an existing PostgreSQL Project in a private local directory.
Ratings match Workspace: 1 (not helpful), 3 (neutral), 5 (helpful). 2 and 4 are not accepted.
Legacy --session files are not read, migrated or deleted.
`;

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const id = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const hash = /^[a-f0-9]{64}$/;
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
function decimal(value: string, max: number) {
  if (!/^(?:0|[1-9][0-9]{0,3})$/.test(value) || Number(value) > max) fail('INVALID_ARGUMENT');
  return Number(value);
}
async function localProject(directory: string) {
  try {
    const privateDir = await safeDirectory(directory);
    const stat = await lstat(privateDir);
    if (stat.uid !== process.getuid?.() || stat.mode & 0o077)
      fail('ANSWER_FEEDBACK_PRIVATE_PROJECT_REQUIRED');
    return privateDir;
  } catch {
    fail('ANSWER_FEEDBACK_PRIVATE_PROJECT_REQUIRED');
  }
}

const [action, ...args] = process.argv.slice(2);
try {
  if (action === '--help' && args.length === 0) {
    process.stdout.write(usage);
  } else {
    if (
      ['identity', 'submit', 'read'].includes(action ?? '') ||
      args.some((value) => value === '--session' || value.startsWith('--session='))
    )
      fail('ANSWER_FEEDBACK_LEGACY_STORE_RETIRED');
    if (action !== 'get' && action !== 'set' && action !== 'withdraw') fail('INVALID_ARGUMENT');
    const required = ['project', 'project-id', 'conversation', 'message'];
    if (action !== 'get') required.push('revision', 'answer-sha256', 'version');
    if (action === 'set') required.push('rating');
    const { tokens } = parseArgs({
      args,
      options: Object.fromEntries(required.map((name) => [name, { type: 'string' as const }])),
      tokens: true
    });
    const values = new Map<string, string>();
    for (const token of tokens) {
      if (
        token.kind !== 'option' ||
        !token.value ||
        token.value.includes('\0') ||
        values.has(token.name)
      )
        fail('INVALID_ARGUMENT');
      values.set(token.name, token.value);
    }
    const arg = (name: string) => values.get(name) ?? fail('INVALID_ARGUMENT');
    const directory = arg('project');
    const projectId = arg('project-id');
    const conversationId = arg('conversation');
    const messageId = arg('message');
    if (!uuid.test(projectId) || !id.test(conversationId) || !id.test(messageId))
      fail('INVALID_ARGUMENT');
    let change: WorkspaceFeedback | undefined;
    if (action !== 'get') {
      const revision = decimal(arg('revision'), 3);
      const bodySha256 = arg('answer-sha256');
      const version = decimal(arg('version'), 1000);
      if (revision < 1 || !hash.test(bodySha256)) fail('INVALID_ARGUMENT');
      const rating = action === 'set' ? decimal(arg('rating'), 5) : null;
      if (rating !== null && rating !== 1 && rating !== 3 && rating !== 5)
        fail('ANSWER_FEEDBACK_RATING_MUST_BE_1_3_5');
      change = { revision, bodySha256, version, rating };
    }
    const projectDir = await localProject(directory);
    const result = await ownerAnswerFeedback(
      { projectDir, projectId, conversationId, messageId },
      change
    );
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  }
} catch (error) {
  const value =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
  const known =
    value &&
    /^(?:INVALID_ARGUMENT|ANSWER_FEEDBACK_[A-Z0-9_]+|PROJECT_(?:POSTGRES_[A-Z0-9_]+|PERSISTENCE_[A-Z0-9_]+)|UNKNOWN_RUN|CONVERSATION_PROJECT_MISMATCH)$/.test(
      value
    );
  process.stderr.write(
    (value?.startsWith('ERR_PARSE_ARGS_')
      ? 'INVALID_ARGUMENT'
      : known
        ? value
        : 'ANSWER_FEEDBACK_FAILED') + '\n'
  );
  process.exitCode = 2;
}
