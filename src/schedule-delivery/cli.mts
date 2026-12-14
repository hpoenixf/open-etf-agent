import { lstat, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDeliveryStore } from './postgres.mjs';
import { createScheduledDelivery, type ServiceOptions } from './service.mts';
import { createNativeScheduledGenerator } from './native.mts';
import { fail, id } from './model.mts';
import type { Pool, PoolConfig } from 'pg';

const HELP = `Scheduled delivery CLI (local owner / trusted host)

node src/schedule-delivery/cli.mjs COMMAND --workspace ID --journal DIR [options]

Commands:
  init                              Initialize the explicitly selected database schema
  draft --id ID --input JSON        Save an immutable create/pause/resume/reschedule/cancel card
  confirm --id ID --revision HASH   Explicitly confirm the displayed card
  cancel-draft --id ID --revision HASH
  draft-inspect --id ID             Read decision and original receipt after restart
  list                             List current task definitions
  inspect --task ID                Read a task
  history --task ID                Read immutable revisions and all occurrence outcomes
  occurrence --id ID               Read a generated report and separate mail evidence
  tick [--limit N]                  One bounded worker sweep; no timer is installed
  receipt --input JSON              Apply a trusted, authenticated transport receipt
  audit                            Read scheduling and dispatch evidence

Common options:
  --conversation ID (default: schedule-cli)
  --namespace NAME (default: schedule_delivery)
  --time-zone ZONE (default: Asia/Shanghai; daily supports Asia/Shanghai and UTC)
  --database-env NAME (default: SCHEDULE_DELIVERY_DATABASE_URL)
  --driver PATH   Optional explicit installed node-postgres entry, otherwise import 'pg'
  --host PATH     Trusted local module exporting openScheduledDeliveryHost(context)
  --project DIR --project-id UUID --manifest SHA
                                    Trusted existing PostgreSQL Project binding
                                    when no host generator is supplied
  --expected-config SHA             Optional frozen native config binding

The host supplies verified recipient resolution, mail transport, native controls
and optional controlled clock. Without a mail transport, generated reports remain
pending; no email is attempted. Unknown attempts are never automatically resent.
Only init creates schema. DSNs/credentials are read from environment, never printed.
`;
const common = [
  'workspace',
  'journal',
  'conversation',
  'namespace',
  'time-zone',
  'database-env',
  'driver',
  'host',
  'project',
  'project-id',
  'manifest',
  'expected-config'
];
const commandOptions = {
  init: [],
  draft: ['id', 'input'],
  confirm: ['id', 'revision'],
  'cancel-draft': ['id', 'revision'],
  'draft-inspect': ['id'],
  list: [],
  inspect: ['task'],
  history: ['task'],
  occurrence: ['id'],
  tick: ['limit'],
  receipt: ['input'],
  audit: []
};
type Command = keyof typeof commandOptions;
type OptionMap = Record<string, string | undefined>;
type CliSettings = {
  stdout?: Pick<NodeJS.WriteStream, 'write'>;
  stderr?: Pick<NodeJS.WriteStream, 'write'>;
  env?: NodeJS.ProcessEnv;
};
type Host = Pick<ServiceOptions, 'clock' | 'generator' | 'resolveDestination' | 'mailTransport'> & {
  authorization?: NonNullable<
    Awaited<ReturnType<Parameters<typeof createNativeScheduledGenerator>[0]['resolveProject']>>
  >['authorization'];
  resolveControls?: Parameters<typeof createNativeScheduledGenerator>[0]['resolveControls'];
  leaseMs?: number;
  close?: () => unknown;
};
type PoolPort = Pick<Pool, 'connect' | 'end'>;
function isPool(value: unknown): value is PoolPort {
  return (
    !!value &&
    typeof value === 'object' &&
    'connect' in value &&
    typeof value.connect === 'function' &&
    'end' in value &&
    typeof value.end === 'function'
  );
}
function isHost(value: unknown): value is Host {
  if (!value || typeof value !== 'object') return false;
  return ['clock', 'close', 'resolveDestination', 'mailTransport', 'resolveControls'].every(
    (key) => {
      const member: unknown = Reflect.get(value, key);
      return member === undefined || typeof member === 'function';
    }
  );
}
function isCommand(command: string): command is Command {
  return Object.hasOwn(commandOptions, command);
}
function requiredOption(options: OptionMap, key: string): string {
  const value = options[key];
  if (!value) fail('SCHEDULE_DELIVERY_CLI_ARGUMENT');
  return value;
}
function parse(
  args: readonly string[]
): { command: 'help' } | { command: Command; options: OptionMap } {
  if (args.length === 0 || (args.length === 1 && ['--help', 'help'].includes(args[0])))
    return { command: 'help' };
  const command = args[0];
  if (!isCommand(command)) fail('SCHEDULE_DELIVERY_CLI_COMMAND');
  const options: OptionMap = {};
  for (let i = 1; i < args.length; i += 2) {
    const key = args[i]?.slice(2),
      value = args[i + 1];
    if (
      !args[i]?.startsWith('--') ||
      !common.concat(commandOptions[command]).includes(key) ||
      options[key] !== undefined ||
      !value ||
      value.startsWith('--')
    )
      fail('SCHEDULE_DELIVERY_CLI_ARGUMENT');
    options[key] = value;
  }
  if (!options.workspace || !options.journal) fail('SCHEDULE_DELIVERY_CLI_SCOPE');
  id(options.workspace);
  id(options.conversation ?? 'schedule-cli');
  if (commandOptions[command].filter((key) => key !== 'limit').some((key) => !options[key]))
    fail('SCHEDULE_DELIVERY_CLI_ARGUMENT');
  if (
    options.limit !== undefined &&
    (!/^\d+$/.test(options.limit) || Number(options.limit) < 1 || Number(options.limit) > 64)
  )
    fail('SCHEDULE_DELIVERY_LIMIT');
  return { command, options };
}
async function readJson(file: string) {
  const path = resolve(file),
    stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32_768)
    fail('SCHEDULE_DELIVERY_CLI_INPUT');
  return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(await readFile(path)));
}
export async function runScheduledDeliveryCli(
  args: readonly string[],
  { stdout = process.stdout, stderr = process.stderr, env = process.env }: CliSettings = {}
) {
  let pool: PoolPort | undefined, host: Host | undefined;
  try {
    const parsed = parse(args);
    const { command } = parsed;
    if (command === 'help') {
      stdout.write(HELP);
      return 0;
    }
    const { options } = parsed;
    const workspaceId = requiredOption(options, 'workspace');
    const envName = options['database-env'] ?? 'SCHEDULE_DELIVERY_DATABASE_URL';
    if (!/^[A-Z][A-Z0-9_]+$/.test(envName) || !env[envName]) fail('SCHEDULE_DELIVERY_DATABASE_ENV');
    const connectionString = env[envName];
    if (connectionString === undefined) fail('SCHEDULE_DELIVERY_DATABASE_ENV');
    let url: URL;
    try {
      url = new URL(connectionString);
    } catch {
      fail('SCHEDULE_DELIVERY_DATABASE_CONFIG');
    }
    if (!['postgres:', 'postgresql:'].includes(url.protocol))
      fail('SCHEDULE_DELIVERY_DATABASE_CONFIG');
    const driver = await import(
      options.driver ? pathToFileURL(resolve(options.driver)).href : 'pg'
    );
    const Constructor: unknown = driver.Pool ?? driver.default?.Pool;
    if (typeof Constructor !== 'function') fail('SCHEDULE_DELIVERY_DRIVER');
    if (options.host) {
      const module = await import(pathToFileURL(resolve(options.host)).href);
      if (typeof module.openScheduledDeliveryHost !== 'function') fail('SCHEDULE_DELIVERY_HOST');
      const opened: unknown = await module.openScheduledDeliveryHost({ workspaceId, options, env });
      if (opened !== undefined && opened !== null) {
        if (!isHost(opened)) fail('SCHEDULE_DELIVERY_HOST');
        host = opened;
      }
    }
    host ??= {};
    const poolConfig: PoolConfig = { connectionString, max: 8, connectionTimeoutMillis: 5000 };
    const opened: unknown = Reflect.construct(Constructor, [poolConfig]);
    if (!isPool(opened)) fail('SCHEDULE_DELIVERY_DRIVER');
    pool = opened;
    const storeConfig = {
      pool,
      namespace: options.namespace ?? 'schedule_delivery',
      clock: host.clock
    };
    const store = createDeliveryStore(storeConfig);
    if (command === 'init') {
      await store.initialize();
      stdout.write(JSON.stringify({ schema: 'scheduled-delivery@1', initialized: true }) + '\n');
      return 0;
    }
    let generator = host.generator;
    const selectedHost = host;
    const { project, 'project-id': projectId, manifest } = options;
    if ([project, projectId, manifest].some(Boolean) && (!project || !projectId || !manifest))
      fail('SCHEDULE_DELIVERY_PROJECT_BINDING_REQUIRED');
    if (!generator && project && projectId && manifest)
      generator = createNativeScheduledGenerator({
        project: { workspaceId, projectDir: resolve(project), projectId },
        resolveProject: async () => ({
          sourceManifestSha256: manifest,
          expectedConfigSha256: options['expected-config'],
          authorization: selectedHost.authorization
        }),
        resolveControls: host.resolveControls
      });
    const service = createScheduledDelivery({
      store,
      directory: resolve(requiredOption(options, 'journal')),
      session: { role: 'owner', workspaceId },
      conversationId: options.conversation ?? 'schedule-cli',
      timeZone: options['time-zone'] ?? 'Asia/Shanghai',
      clock: host.clock,
      generator,
      resolveDestination: host.resolveDestination,
      mailTransport: host.mailTransport
    });
    let result: unknown;
    if (command === 'draft')
      result = await service.propose({
        id: requiredOption(options, 'id'),
        intent: await readJson(requiredOption(options, 'input'))
      });
    else if (command === 'confirm' || command === 'cancel-draft')
      result = await service.decide({
        id: requiredOption(options, 'id'),
        revision: requiredOption(options, 'revision'),
        choice: command === 'confirm' ? 'confirm' : 'cancel'
      });
    else if (command === 'draft-inspect')
      result = await service.inspectDraft(requiredOption(options, 'id'));
    else if (command === 'list') result = { items: await service.list() };
    else if (command === 'inspect') result = await service.inspect(requiredOption(options, 'task'));
    else if (command === 'history') result = await service.history(requiredOption(options, 'task'));
    else if (command === 'occurrence')
      result = await service.occurrence(requiredOption(options, 'id'));
    else if (command === 'receipt')
      result = await service.receipt(await readJson(requiredOption(options, 'input')));
    else if (command === 'audit') result = { items: await service.audit() };
    else if (command === 'tick')
      result = await service.tick({
        limit: options.limit ? Number(options.limit) : 16,
        leaseMs: host.leaseMs
      });
    stdout.write(JSON.stringify(result) + '\n');
    const state =
      result && typeof result === 'object' && 'state' in result ? result.state : undefined;
    return state === 'failed' || state === 'execution-unconfirmed' ? 2 : 0;
  } catch (error) {
    const observed = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    const code =
      typeof observed === 'string' &&
      /^(?:SCHEDULE_DELIVERY|ACTION|PROJECT|SCHEDULE)_[A-Z0-9_]+$/.test(observed)
        ? observed
        : 'SCHEDULE_DELIVERY_OPERATION_FAILED';
    stderr.write(JSON.stringify({ error: code }) + '\n');
    return 1;
  } finally {
    await pool?.end();
    await host?.close?.();
  }
}
