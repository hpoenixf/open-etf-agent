import { readConversationProgress } from '../gui-host/progress.mts';
import { resolve } from 'node:path';
import {
  createConversation,
  inspectConversation,
  submitConversationMessage,
  workConversationMessage,
  cancelConversationMessage,
  readConversationMessage,
  respondConversationQuestion,
  inspectConversationQuestion,
  listConversationQuestions,
  resumeConversationMessage,
  revokeConversationExecution
} from '../conversation.mjs';
import { readProjectJson, inspectResearchTask } from '../research-project.mjs';
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
try {
  const [action, ...args] = process.argv.slice(2),
    opts: Record<string, string> = Object.create(null);
  if (
    ![
      'create',
      'list',
      'submit',
      'work',
      'cancel',
      'read',
      'progress',
      'respond',
      'question',
      'questions',
      'resume',
      'revoke'
    ].includes(action)
  )
    throw Error('CONVERSATION_ARGUMENTS');
  for (let i = 0; i < args.length; i += 2) {
    if (
      ![
        '--project',
        '--conversation',
        '--message',
        '--input',
        '--question',
        '--limit',
        '--after'
      ].includes(args[i]) ||
      Object.hasOwn(opts, args[i]) ||
      !args[i + 1] ||
      args[i + 1].startsWith('--')
    )
      throw Error('CONVERSATION_ARGUMENTS');
    opts[args[i]] = args[i + 1];
  }
  const required = [
    '--project',
    '--conversation',
    ...(['work', 'resume', 'cancel', 'read', 'progress', 'questions'].includes(action)
      ? ['--message']
      : ['submit', 'respond', 'revoke'].includes(action)
        ? ['--input']
        : action === 'question'
          ? ['--message', '--question']
          : []),
    ...(action === 'progress' && Object.hasOwn(opts, '--after') ? ['--after'] : []),
    ...(action === 'questions' ? ['--limit', '--after'].filter((k) => Object.hasOwn(opts, k)) : [])
  ].sort();
  if (JSON.stringify(Object.keys(opts).sort()) !== JSON.stringify(required))
    throw Error('CONVERSATION_ARGUMENTS');
  const common = { projectDir: resolve(opts['--project']), conversationId: opts['--conversation'] };
  let result: unknown;
  if (action === 'create') result = await createConversation(common);
  else if (action === 'list') result = await inspectConversation(common);
  else if (action === 'submit') {
    const input: unknown = await readProjectJson(resolve(opts['--input']), 65536);
    const allowed = [
      'messageId',
      'text',
      'sourceManifestSha256',
      'parent',
      'review',
      'continuationOfMessageId',
      'authorization'
    ];
    if (!record(input) || Object.keys(input).some((k) => !allowed.includes(k)))
      throw Error('CONVERSATION_INPUT');
    result = await submitConversationMessage({ ...common, ...input } as Parameters<
      typeof submitConversationMessage
    >[0]);
  } else if (action === 'revoke') {
    const input: unknown = await readProjectJson(resolve(opts['--input']), 65536);
    if (
      !record(input) ||
      JSON.stringify(Object.keys(input).sort()) !==
        JSON.stringify(['messageId', 'revocationId', 'expectedDigest', 'reason'].sort())
    )
      throw Error('CONVERSATION_INPUT');
    result = await revokeConversationExecution({ ...common, ...input } as Parameters<
      typeof revokeConversationExecution
    >[0]);
  } else if (action === 'respond') {
    const input: unknown = await readProjectJson(resolve(opts['--input']), 65536);
    if (
      !record(input) ||
      JSON.stringify(Object.keys(input).sort()) !==
        JSON.stringify(['messageId', 'questionId', 'responseId', 'text'].sort())
    )
      throw Error('CONVERSATION_INPUT');
    result = await respondConversationQuestion({ ...common, ...input } as Parameters<
      typeof respondConversationQuestion
    >[0]);
  } else if (action === 'questions') {
    if (opts['--limit'] !== undefined && !/^(?:[1-9]|[1-4][0-9]|50)$/.test(opts['--limit']))
      throw Error('CONVERSATION_ARGUMENTS');
    result = await listConversationQuestions({
      ...common,
      messageId: opts['--message'],
      limit: opts['--limit'] === undefined ? 50 : Number(opts['--limit']),
      after: opts['--after']
    });
  } else if (action === 'question')
    result = await inspectConversationQuestion({
      ...common,
      messageId: opts['--message'],
      questionId: opts['--question']
    });
  else if (action === 'progress') {
    result = await readConversationProgress(
      { ...common, messageId: opts['--message'] },
      opts['--after']
    );
    if (!result) throw Error('CONVERSATION_UNKNOWN_MESSAGE');
  } else if (action === 'read')
    result = await readConversationMessage({ ...common, messageId: opts['--message'] });
  else if (action === 'cancel')
    result = await cancelConversationMessage({ ...common, messageId: opts['--message'] });
  else {
    const overview = await inspectConversation(common),
      item = overview.messages.find((m) => m.messageId === opts['--message']);
    if (!item) throw Error('CONVERSATION_UNKNOWN_MESSAGE');
    const task = await inspectResearchTask({ projectDir: common.projectDir, runId: item.runId });
    if (task.definition.config.gateway.mode !== 'live')
      throw Error('CONVERSATION_FIXTURE_REQUIRES_TEST_API');
    const apiKey = process.env[task.definition.config.gateway.apiKeyEnv];
    if (!apiKey) throw Error('CONVERSATION_CREDENTIAL_UNAVAILABLE');
    const controller = new AbortController(),
      stop = () => controller.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    try {
      result = await (action === 'resume' ? resumeConversationMessage : workConversationMessage)({
        ...common,
        messageId: opts['--message'],
        apiKey,
        hostSignal: controller.signal
      });
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} catch (error) {
  process.stderr.write(
    ((error as { code?: string } | null)?.code ?? 'CONVERSATION_COMMAND_FAILED') + '\n'
  );
  process.exitCode = 2;
}
