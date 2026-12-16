import { parseArgs } from 'node:util';
import { exportReportBundle, verifyReportBundle } from './bundle.mts';

const usage =
  'Usage: node src/report-bundle-cli.mjs export --project DIR --run ID --out NEW_DIR\n' +
  '       node src/report-bundle-cli.mjs verify --bundle DIR [--expect-manifest SHA256]\n' +
  '       node src/report-bundle-cli.mjs export-recovery --project DIR --run ID --review-body SHA256 --revision ID --out NEW_FILE [--conversation ID --message ID]\n' +
  '       node src/report-bundle-cli.mjs recover --bundle FILE --expect-manifest SHA256 --revision ID [--artifact ID]\n';
const [action, ...args] = process.argv.slice(2);
if (action === '--help' && !args.length) process.stdout.write(usage);
else
  try {
    const names =
      action === 'export'
        ? ['project', 'run', 'out']
        : action === 'verify'
          ? ['bundle', 'expect-manifest']
          : action === 'export-recovery'
            ? ['project', 'run', 'review-body', 'revision', 'out', 'conversation', 'message']
            : action === 'recover'
              ? ['bundle', 'expect-manifest', 'revision', 'artifact']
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
    let result;
    if (action === 'export') {
      result = await exportReportBundle({
        directory: values.out!,
        projectDir: values.project!,
        runId: values.run!
      });
    } else if (action === 'verify') {
      result = await verifyReportBundle({
        directory: values.bundle!,
        expectedManifest: values['expect-manifest']
      });
    } else if (action === 'export-recovery') {
      if (
        !values.project ||
        !values.run ||
        !values['review-body'] ||
        !values.revision ||
        !values.out
      )
        throw Object.assign(new Error(), { code: 'RECOVERY_AUTHORIZATION_REQUIRED' });
      const { exportRecoveryBundle } = await import('./recovery-bundle.mts');
      result = await exportRecoveryBundle({
        projectDir: values.project,
        runId: values.run,
        reviewSha256: values['review-body'],
        revision: values.revision,
        out: values.out,
        conversationId: values.conversation,
        messageId: values.message
      });
    } else {
      if (!values.bundle || !values['expect-manifest'] || !values.revision)
        throw Object.assign(new Error(), { code: 'RECOVERY_AUTHORIZATION_REQUIRED' });
      const { recoverReport } = await import('./recovery-bundle.mts');
      result = await recoverReport({
        bundle: values.bundle,
        manifest: values['expect-manifest'],
        revision: values.revision,
        artifact: values.artifact
      });
    }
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
      'RECOVERY_AUTHORIZATION_REQUIRED',
      'RECOVERY_COMPLETED_PUBLIC_RESULT_REQUIRED',
      'RECOVERY_BUNDLE_INVALID',
      'RECOVERY_BUNDLE_LIMIT',
      'RECOVERY_IDENTITY_MISMATCH',
      'RECOVERY_CONTENT_MISMATCH',
      'RECOVERY_PUBLIC_SOURCE_REQUIRED',
      'RECOVERY_CITATIONS_UNVERIFIED',
      'RECOVERY_ATTACHMENT_UNAVAILABLE',
      'RECOVERY_ATTACHMENT_UNSUPPORTED'
    ];
    process.stderr.write(
      (code && publicCodes.includes(code) ? code : 'REPORT_BUNDLE_FAILED') + '\n' + usage
    );
    process.exitCode = 1;
  }
