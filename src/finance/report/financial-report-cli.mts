import {
  fail as failEvidence,
  keys,
  readJson,
  validateDisclosure,
  initializeFinancialWorkspace,
  importFinancialDisclosure,
  acquireFinancialDisclosure,
  importRetainedFinancialDisclosure,
  listFinancialDisclosures,
  readFinancialPage,
  searchFinancialMaterials,
  findFinancialEvidence
} from './financial-report-evidence.mjs';
import {
  lockFinancialReport,
  generateFinancialReport,
  verifyFinancialReport,
  recomputeFinancialReport,
  traceFinancialValue
} from './financial-report-report.mjs';

const fail: (code: string) => never = failEvidence as (code: string) => never;
type Flags = Record<string, string>;
const usage = `Financial report CLI — locked PDF evidence to reproducible report

node src/financial-report-cli.mjs init --workspace DIRECTORY
node src/financial-report-cli.mjs catalog --catalog FILE [--company NAME]
node src/financial-report-cli.mjs import --workspace DIRECTORY --catalog FILE --id ID --pdf FILE
node src/financial-report-cli.mjs acquire --workspace DIRECTORY --catalog FILE --id ID [--network-profile system-direct@1]
node src/financial-report-cli.mjs import-retained --workspace DIRECTORY --catalog FILE --id ID --pdf FILE --receipt FILE
node src/financial-report-cli.mjs list --workspace DIRECTORY
node src/financial-report-cli.mjs search --workspace DIRECTORY --query TEXT
node src/financial-report-cli.mjs find --workspace DIRECTORY --id ID --query TEXT
node src/financial-report-cli.mjs page --workspace DIRECTORY --id ID --number N
node src/financial-report-cli.mjs lock --workspace DIRECTORY --plan FILE
node src/financial-report-cli.mjs report --workspace DIRECTORY --lock SHA256 --out DIRECTORY
node src/financial-report-cli.mjs verify --bundle DIRECTORY [--expected-manifest SHA256]
node src/financial-report-cli.mjs recompute --bundle DIRECTORY --out DIRECTORY
node src/financial-report-cli.mjs trace --bundle DIRECTORY --id METRIC_OR_COMPARISON_ID

Catalog URLs are discovery until admitted. Import accepts existing local material limits.
Acquire reuses the approved public PDF transport and bounded parser. No automatic retries.
Import-retained explicitly records an operator-supplied original and transport receipt.
Report/verify/recompute/trace are offline and never fetch or reparse originals.
`;
function parse(argv: readonly string[]) {
  const [command, ...rest] = argv,
    flags: Flags = {};
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i],
      value = rest[i + 1];
    if (
      !/^--[a-z-]+$/.test(flag) ||
      value === undefined ||
      value.startsWith('--') ||
      Object.hasOwn(flags, flag.slice(2))
    )
      fail('FINANCIAL_CLI_ARGUMENT');
    flags[flag.slice(2)] = value;
  }
  return { command, flags };
}
function requireFlags(flags: Flags, required: readonly string[], optional: readonly string[] = []) {
  if (
    required.some((key) => !flags[key]) ||
    Object.keys(flags).some((key) => !required.includes(key) && !optional.includes(key))
  )
    fail('FINANCIAL_CLI_ARGUMENT');
}
async function catalog(path: string) {
  const input: unknown = await readJson(path, 524288);
  keys(input, ['schemaVersion', 'disclosures']);
  if (
    !input ||
    typeof input !== 'object' ||
    !('schemaVersion' in input) ||
    !('disclosures' in input) ||
    input.schemaVersion !== 'financial-disclosure-catalog@1' ||
    !Array.isArray(input.disclosures) ||
    !input.disclosures.length ||
    input.disclosures.length > 64
  )
    fail('FINANCIAL_CATALOG_INVALID');
  const disclosures = input.disclosures.map(validateDisclosure);
  if (new Set(disclosures.map((item) => item.id)).size !== disclosures.length)
    fail('FINANCIAL_CATALOG_INVALID');
  return { schemaVersion: input.schemaVersion, disclosures };
}
async function selected(flags: Flags) {
  const source = (await catalog(flags.catalog)).disclosures.find(
    (source) => source.id === flags.id
  );
  if (!source) fail('FINANCIAL_DISCLOSURE_NOT_IN_CATALOG');
  return source;
}
export async function runFinancialReportCli(argv: readonly string[]) {
  const { command, flags } = parse(argv);
  if (!command || command === 'help' || command === '--help') return { help: usage };
  switch (command) {
    case 'init':
      requireFlags(flags, ['workspace']);
      return initializeFinancialWorkspace(flags.workspace);
    case 'catalog': {
      requireFlags(flags, ['catalog'], ['company']);
      const result = await catalog(flags.catalog);
      return {
        ...result,
        disclosures: result.disclosures.filter(
          (source) => !flags.company || source.company === flags.company
        )
      };
    }
    case 'import':
      requireFlags(flags, ['workspace', 'catalog', 'id', 'pdf']);
      return importFinancialDisclosure({
        directory: flags.workspace,
        disclosure: await selected(flags),
        file: flags.pdf
      });
    case 'acquire':
      requireFlags(flags, ['workspace', 'catalog', 'id'], ['network-profile']);
      return acquireFinancialDisclosure({
        directory: flags.workspace,
        disclosure: await selected(flags),
        networkProfile: flags['network-profile'],
        signal: undefined
      });
    case 'import-retained':
      requireFlags(flags, ['workspace', 'catalog', 'id', 'pdf', 'receipt']);
      return importRetainedFinancialDisclosure({
        directory: flags.workspace,
        disclosure: await selected(flags),
        file: flags.pdf,
        receipt: await readJson(flags.receipt, 8192)
      });
    case 'list':
      requireFlags(flags, ['workspace']);
      return listFinancialDisclosures(flags.workspace);
    case 'search':
      requireFlags(flags, ['workspace', 'query']);
      return searchFinancialMaterials({ directory: flags.workspace, query: flags.query });
    case 'find':
      requireFlags(flags, ['workspace', 'id', 'query']);
      return findFinancialEvidence({
        directory: flags.workspace,
        id: flags.id,
        query: flags.query
      });
    case 'page': {
      requireFlags(flags, ['workspace', 'id', 'number']);
      if (!/^[1-9]\d{0,2}$/.test(flags.number)) fail('FINANCIAL_CLI_ARGUMENT');
      return readFinancialPage({
        directory: flags.workspace,
        id: flags.id,
        page: Number(flags.number),
        recordSha256: undefined
      });
    }
    case 'lock':
      requireFlags(flags, ['workspace', 'plan']);
      return lockFinancialReport({
        directory: flags.workspace,
        plan: await readJson(flags.plan, 1048576)
      });
    case 'report':
      requireFlags(flags, ['workspace', 'lock', 'out']);
      return generateFinancialReport({
        directory: flags.workspace,
        lockSha256: flags.lock,
        outputDirectory: flags.out
      });
    case 'verify':
      requireFlags(flags, ['bundle'], ['expected-manifest']);
      return verifyFinancialReport({
        directory: flags.bundle,
        expectedManifestSha256: flags['expected-manifest']
      });
    case 'recompute':
      requireFlags(flags, ['bundle', 'out']);
      return recomputeFinancialReport({ directory: flags.bundle, outputDirectory: flags.out });
    case 'trace':
      requireFlags(flags, ['bundle', 'id']);
      return traceFinancialValue({ directory: flags.bundle, id: flags.id });
    default:
      fail('FINANCIAL_CLI_COMMAND');
  }
}
export async function runFinancialReportEntrypoint() {
  try {
    const result = await runFinancialReportCli(process.argv.slice(2));
    process.stdout.write(
      result && 'help' in result && typeof result.help === 'string'
        ? result.help
        : JSON.stringify(result, null, 2) + '\n'
    );
  } catch (error) {
    const code =
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'string' &&
      /^[A-Z0-9_]+$/.test(error.code)
        ? error.code
        : 'FINANCIAL_COMMAND_FAILED';
    process.stderr.write(JSON.stringify({ status: 'failed', code }) + '\n');
    process.exitCode = 1;
  }
}
