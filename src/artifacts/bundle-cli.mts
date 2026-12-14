import { parseArgs } from 'node:util';
import { exportReportBundle, readReportBundle, verifyReportBundle } from './bundle.mts';

const usage =
  'Usage: node src/report-bundle-cli.mjs export --project DIR --run ID --out NEW_DIR\n' +
  '       node src/report-bundle-cli.mjs verify --bundle DIR [--expect-manifest SHA256]\n' +
  '       node src/report-bundle-cli.mjs read --bundle DIR --expect-manifest SHA256 --expect-revision REVISION_ID --expect-publication N\n';
const [action, ...args] = process.argv.slice(2);
if (action === '--help' && !args.length) process.stdout.write(usage);
else
  try {
    const names =
      action === 'export'
        ? ['project', 'run', 'out']
        : action === 'verify'
          ? ['bundle', 'expect-manifest']
          : action === 'read'
            ? ['bundle', 'expect-manifest', 'expect-revision', 'expect-publication']
            : [];
    if (!names.length) throw new Error();
    const { values, tokens } = parseArgs({
      args,
      options: Object.fromEntries(names.map((name) => [name, { type: 'string' as const }])),
      tokens: true
    });
    if (
      new Set(tokens.map((token) => (token.kind === 'option' ? token.name : undefined))).size !==
        tokens.length ||
      !tokens.every((token) => token.kind === 'option' && token.value)
    )
      throw new Error();
    if (
      (action === 'export' && !(values.project && values.run && values.out)) ||
      (action === 'verify' &&
        (!values.bundle ||
          (values['expect-manifest'] && !/^[a-f0-9]{64}$/.test(values['expect-manifest']))))
    )
      throw new Error();
    if (
      action === 'read' &&
      !(
        values.bundle &&
        values['expect-manifest'] &&
        values['expect-revision'] &&
        /^[123]$/.test(values['expect-publication'] ?? '')
      )
    )
      throw Object.assign(new Error('BUNDLE_RECOVERY_IDENTITY_REQUIRED'), {
        code: 'BUNDLE_RECOVERY_IDENTITY_REQUIRED'
      });
    const result = await (action === 'export'
      ? exportReportBundle({
          directory: values.out!,
          projectDir: values.project!,
          runId: values.run!
        })
      : action === 'read'
        ? readReportBundle({
            directory: values.bundle!,
            expectedManifest: values['expect-manifest']!,
            expectedVersion: {
              artifactRevision: values['expect-revision']!,
              publicationRevision: Number(values['expect-publication'])
            }
          })
        : verifyReportBundle({
            directory: values.bundle!,
            expectedManifest: values['expect-manifest']
          }));
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const publicCodes = [
      'EEXIST',
      'ENOENT',
      'PUBLISHED_REPORT_REQUIRED',
      'PROJECT_REPORT_NOT_READY',
      'REPORT_BODY_IDENTITY_UNAVAILABLE',
      'INVALID_BUNDLE_MEMBER',
      'INVALID_BUNDLE_FILES',
      'INVALID_BUNDLE_MANIFEST',
      'MANIFEST_CHECKSUM_MISMATCH',
      'BUNDLE_CHECKSUM_MISMATCH',
      'BUNDLE_RECOVERY_IDENTITY_REQUIRED',
      'BUNDLE_REPORT_IDENTITY_MISMATCH',
      'INVALID_BUNDLE_CITATIONS'
    ];
    process.stderr.write(
      (code && publicCodes.includes(code) ? code : 'REPORT_BUNDLE_FAILED') + '\n' + usage
    );
    process.exitCode = 1;
  }
