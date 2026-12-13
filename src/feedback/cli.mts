import { parseArgs } from 'node:util';
import { answerFeedback, type FeedbackRequest } from './answer-feedback.mts';

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const required = {
  identity: ['session', 'run'],
  submit: ['session', 'run', 'revision', 'expected-hash', 'key', 'rating'],
  read: ['session', 'key'],
  withdraw: ['session', 'key']
};
const optional: Partial<Record<FeedbackRequest['action'], string[]>> = {
  identity: ['revision'],
  submit: ['reason']
};
const isAction = (action: string): action is FeedbackRequest['action'] =>
  Object.hasOwn(required, action);
const revisions = [1, 2, 3] as const;
const ratings = [1, 2, 3, 4, 5] as const;
const usage = `Usage:
  node src/answer-feedback-cli.mjs identity --session DIR --run ID [--revision 1..3]
  node src/answer-feedback-cli.mjs submit --session DIR --run ID --revision 1..3 --expected-hash SHA256 --key KEY --rating 1..5 [--reason TEXT]
  node src/answer-feedback-cli.mjs read --session DIR --key KEY
  node src/answer-feedback-cli.mjs withdraw --session DIR --key KEY
`;

const [action, ...args] = process.argv.slice(2);
try {
  if (action === '--help' && args.length === 0) {
    process.stdout.write(usage);
  } else {
    if (!isAction(action)) fail('INVALID_ARGUMENT');
    const fields = [...required[action], ...(optional[action] ?? [])];
    const { tokens } = parseArgs({
      args,
      options: Object.fromEntries(fields.map((name) => [name, { type: 'string' as const }])),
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
    const session = arg('session');
    const revision = revisions.find((n) => String(n) === values.get('revision'));
    if (values.has('revision') && revision === undefined) fail('INVALID_ARGUMENT');
    let request: FeedbackRequest;
    if (action === 'identity') {
      request = { action, session, runId: arg('run'), revision };
    } else if (action === 'submit') {
      const rating = ratings.find((n) => String(n) === values.get('rating'));
      if (!revision || !rating) fail('INVALID_ARGUMENT');
      request = {
        action,
        session,
        runId: arg('run'),
        revision,
        rating,
        reason: values.get('reason'),
        expectedHash: arg('expected-hash'),
        key: arg('key')
      };
    } else {
      request = { action, session, key: arg('key') };
    }
    const result = await answerFeedback(request);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  }
} catch (error) {
  const value =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
  const code = value?.startsWith('ERR_PARSE_ARGS_') ? 'INVALID_ARGUMENT' : value;
  process.stderr.write((code ?? 'ANSWER_FEEDBACK_FAILED') + '\n');
  process.exitCode = 2;
}
