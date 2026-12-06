#!/usr/bin/env node
import { lstat, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDeliveryStore } from './postgres.mjs';
import { createScheduledDelivery } from './service.mjs';
import { createNativeScheduledGenerator } from './native.mjs';
import { fail, id } from './model.mjs';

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
  --project DIR --manifest SHA      Native project binding when no host generator is supplied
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
function parse(args) {
  if (args.length === 0 || (args.length === 1 && ['--help', 'help'].includes(args[0])))
    return { command: 'help', options: {} };
  const command = args[0];
  if (!Object.hasOwn(commandOptions, command)) fail('SCHEDULE_DELIVERY_CLI_COMMAND');
  const options = {};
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
async function readJson(file) {
  const path = resolve(file),
    stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32_768)
    fail('SCHEDULE_DELIVERY_CLI_INPUT');
  return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(await readFile(path)));
}
export async function runScheduledDeliveryCli(
  args,
  { stdout = process.stdout, stderr = process.stderr, env = process.env } = {}
) {
  let pool, host;
  try {
    const { command, options } = parse(args);
    if (command === 'help') {
      stdout.write(HELP);
      return 0;
    }
    const envName = options['database-env'] ?? 'SCHEDULE_DELIVERY_DATABASE_URL';
    if (!/^[A-Z][A-Z0-9_]+$/.test(envName) || !env[envName]) fail('SCHEDULE_DELIVERY_DATABASE_ENV');
    let url;
    try {
      url = new URL(env[envName]);
    } catch {
      fail('SCHEDULE_DELIVERY_DATABASE_CONFIG');
    }
    if (!['postgres:', 'postgresql:'].includes(url.protocol))
      fail('SCHEDULE_DELIVERY_DATABASE_CONFIG');
    const driver = await import(
      options.driver ? pathToFileURL(resolve(options.driver)).href : 'pg'
    );
    const Pool = driver.Pool ?? driver.default?.Pool;
    if (typeof Pool !== 'function') fail('SCHEDULE_DELIVERY_DRIVER');
    if (options.host) {
      const module = await import(pathToFileURL(resolve(options.host)).href);
      if (typeof module.openScheduledDeliveryHost !== 'function') fail('SCHEDULE_DELIVERY_HOST');
      host = await module.openScheduledDeliveryHost({
        workspaceId: options.workspace,
        options,
        env
      });
    }
    host ??= {};
    pool = new Pool({ connectionString: env[envName], max: 8, connectionTimeoutMillis: 5000 });
    const store = createDeliveryStore({
      pool,
      namespace: options.namespace ?? 'schedule_delivery',
      clock: host.clock
    });
    if (command === 'init') {
      await store.initialize();
      stdout.write(JSON.stringify({ schema: 'scheduled-delivery@1', initialized: true }) + '\n');
      return 0;
    }
    let generator = host.generator;
    if (!generator && options.project && options.manifest)
      generator = createNativeScheduledGenerator({
        resolveProject: async () => ({
          projectDir: resolve(options.project),
          sourceManifestSha256: options.manifest,
          expectedConfigSha256: options['expected-config'],
          authorization: host.authorization
        }),
        resolveControls: host.resolveControls
      });
    const service = createScheduledDelivery({
      store,
      directory: resolve(options.journal),
      session: { role: 'owner', workspaceId: options.workspace },
      conversationId: options.conversation ?? 'schedule-cli',
      timeZone: options['time-zone'] ?? 'Asia/Shanghai',
      clock: host.clock,
      generator,
      resolveDestination: host.resolveDestination,
      mailTransport: host.mailTransport
    });
    let result;
    if (command === 'draft')
      result = await service.propose({ id: options.id, intent: await readJson(options.input) });
    else if (command === 'confirm' || command === 'cancel-draft')
      result = await service.decide({
        id: options.id,
        revision: options.revision,
        choice: command === 'confirm' ? 'confirm' : 'cancel'
      });
    else if (command === 'draft-inspect') result = await service.inspectDraft(options.id);
    else if (command === 'list') result = { items: await service.list() };
    else if (command === 'inspect') result = await service.inspect(options.task);
    else if (command === 'history') result = await service.history(options.task);
    else if (command === 'occurrence') result = await service.occurrence(options.id);
    else if (command === 'receipt') result = await service.receipt(await readJson(options.input));
    else if (command === 'audit') result = { items: await service.audit() };
    else if (command === 'tick')
      result = await service.tick({
        limit: options.limit ? Number(options.limit) : 16,
        leaseMs: host.leaseMs
      });
    stdout.write(JSON.stringify(result) + '\n');
    return result?.state === 'failed' || result?.state === 'execution-unconfirmed' ? 2 : 0;
  } catch (error) {
    const code =
      typeof error?.code === 'string' &&
      /^(?:SCHEDULE_DELIVERY|ACTION|PROJECT|SCHEDULE)_[A-Z0-9_]+$/.test(error.code)
        ? error.code
        : 'SCHEDULE_DELIVERY_OPERATION_FAILED';
    stderr.write(JSON.stringify({ error: code }) + '\n');
    return 1;
  } finally {
    await pool?.end();
    await host?.close?.();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = await runScheduledDeliveryCli(process.argv.slice(2));
