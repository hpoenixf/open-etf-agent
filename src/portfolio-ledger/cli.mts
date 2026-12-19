import { resolve, isAbsolute } from 'node:path';
import { createPortfolioLedger } from './store.mts';
import { createPortfolioConversationTool } from './query.mts';
import { readPrivatePortfolioJson } from './statement.mts';

const usage = `Portfolio lifecycle (local OS owner + explicitly configured PostgreSQL)
  node src/portfolio-ledger/cli.mjs preflight --store /private/ledger --input /private/statement.json
  node src/portfolio-ledger/cli.mjs inspect --store /private/ledger --draft DRAFT
  node src/portfolio-ledger/cli.mjs review --store /private/ledger --draft DRAFT --hash INPUT_SHA --ack /private/review.json
  node src/portfolio-ledger/cli.mjs confirm --store /private/ledger --draft DRAFT --hash INPUT_SHA --review REVIEW_SHA
  node src/portfolio-ledger/cli.mjs cancel --store /private/ledger --draft DRAFT --hash INPUT_SHA
  node src/portfolio-ledger/cli.mjs overview --store /private/ledger [--as-of YYYY-MM-DD | --version VERSION]
  node src/portfolio-ledger/cli.mjs compare --store /private/ledger --before YYYY-MM-DD --after YYYY-MM-DD
  node src/portfolio-ledger/cli.mjs look-through --store /private/ledger --composition /private/compositions.json [--dimension asset|industry] [--as-of YYYY-MM-DD]
  node src/portfolio-ledger/cli.mjs query --store /private/ledger --question "2030-01-31 持仓总额" [--composition /private/compositions.json]
  node src/portfolio-ledger/cli.mjs history|audit --store /private/ledger

Acknowledgement file: {"acknowledge":["ANOMALY:account/fund", ...]}.
Explicit review and confirmation are separate commands; neither imports by itself.
OPEN_ETF_AGENT_PORTFOLIO_DATABASE_URL must use a dedicated runtime role. Setup: docs/portfolio-ledger.md.
Private input and composition files require mode 0600. Fresh identity directory requires 0700. No SQLite migration.
`;
const specifications: Record<string, string[]> = {
  preflight: ['input'],
  inspect: ['draft'],
  review: ['draft', 'hash', 'ack'],
  confirm: ['draft', 'hash', 'review'],
  cancel: ['draft', 'hash'],
  overview: ['as-of?', 'version?'],
  compare: ['before', 'after'],
  'look-through': ['composition', 'dimension?', 'as-of?', 'version?'],
  query: ['question', 'composition?'],
  history: [],
  audit: []
};
try {
  const [command, ...argv] = process.argv.slice(2);
  if (!command || command === 'help' || command === '--help') {
    process.stdout.write(usage);
  } else {
    if (!Object.hasOwn(specifications, command) || argv.length % 2)
      throw new Error('INVALID_PORTFOLIO_COMMAND');
    const opts: Record<string, string> = {};
    for (let i = 0; i < argv.length; i += 2) {
      if (!/^--[a-z-]+$/.test(argv[i]) || Object.hasOwn(opts, argv[i].slice(2)))
        throw new Error('INVALID_PORTFOLIO_OPTIONS');
      opts[argv[i].slice(2)] = argv[i + 1];
    }
    const fields = ['store', ...specifications[command]],
      allowed = new Set(fields.map((x) => x.replace(/\?$/, '')));
    if (
      Object.keys(opts).some((x) => !allowed.has(x)) ||
      fields.some((x) => !x.endsWith('?') && !opts[x])
    )
      throw new Error('INVALID_PORTFOLIO_OPTIONS');
    for (const key of ['store', 'input', 'ack', 'composition'])
      if (opts[key] && !isAbsolute(opts[key])) throw new Error('PORTFOLIO_ABSOLUTE_PATH_REQUIRED');
    if (typeof process.getuid !== 'function') throw new Error('PORTFOLIO_LOCAL_OWNER_UNSUPPORTED');
    const context = Object.freeze({}),
      ownerId = 'local-os:' + process.getuid(),
      workspaceId = 'portfolio-local';
    const ledger = createPortfolioLedger({
      directory: resolve(opts.store),
      ownerId,
      workspaceId,
      authorize: (value) =>
        value === context ? { kind: 'owner', ownerId, workspaceId, portfolioAccess: true } : null
    });
    if (opts.version && opts['as-of']) throw new Error('INVALID_PORTFOLIO_SELECTOR');
    const selector = opts.version
      ? { versionId: opts.version }
      : opts['as-of']
        ? { asOf: opts['as-of'] }
        : {};
    const composition = opts.composition
      ? () => readPrivatePortfolioJson(opts.composition)
      : undefined;
    let result;
    if (command === 'preflight') result = await ledger.prepareFile(context, opts.input);
    if (command === 'inspect') result = await ledger.inspectDraft(context, opts.draft);
    if (command === 'review') {
      const ack: unknown = await readPrivatePortfolioJson(opts.ack);
      if (
        !ack ||
        typeof ack !== 'object' ||
        !('acknowledge' in ack) ||
        Object.keys(ack).join(',') !== 'acknowledge'
      )
        throw new Error('INVALID_PORTFOLIO_ACKNOWLEDGEMENT');
      if (
        !Array.isArray(ack.acknowledge) ||
        !ack.acknowledge.every((x: unknown) => typeof x === 'string')
      )
        throw new Error('PORTFOLIO_ANOMALIES_NOT_REVIEWED');
      result = await ledger.review(context, {
        draftId: opts.draft,
        inputSha256: opts.hash,
        acknowledge: ack.acknowledge
      });
    }
    if (command === 'confirm')
      result = await ledger.confirm(context, {
        draftId: opts.draft,
        inputSha256: opts.hash,
        reviewSha256: opts.review
      });
    if (command === 'cancel')
      result = await ledger.cancel(context, { draftId: opts.draft, inputSha256: opts.hash });
    if (command === 'overview') result = await ledger.overview(context, selector);
    if (command === 'compare')
      result = await ledger.compare(context, {
        before: { asOf: opts.before },
        after: { asOf: opts.after }
      });
    if (command === 'look-through') {
      const dimension = opts.dimension ?? 'asset';
      if (dimension !== 'asset' && dimension !== 'industry')
        throw new Error('INVALID_PORTFOLIO_COMPOSITION');
      result = await ledger.lookThrough(context, selector, composition, dimension);
    }
    if (command === 'query')
      result = await createPortfolioConversationTool({
        ledger,
        readCompositions: composition
      }).execute(context, { question: opts.question });
    if (command === 'history') result = await ledger.history(context);
    if (command === 'audit') result = await ledger.auditTrail(context);
    if (result === undefined) throw new Error('INVALID_PORTFOLIO_COMMAND');
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (
      ['denied', 'unavailable', 'needs-clarification', 'empty', 'not-found'].includes(result.status)
    )
      process.exitCode = 1;
  }
} catch (error) {
  // Errors are stable codes, not SQL, arbitrary filesystem paths or source rows.
  const code =
    error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message)
      ? error.message
      : 'PORTFOLIO_OPERATION_FAILED';
  process.stderr.write(JSON.stringify({ status: 'failed', code }) + '\n');
  process.exitCode = 2;
}
