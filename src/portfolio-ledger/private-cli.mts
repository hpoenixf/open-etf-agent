import { inspectResearchProject } from '../research-project/project.mts';
import { writeFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { createPortfolioLedger } from './store.mts';
import { identity } from './interests.mts';
import { grantFile } from './workspace-query.mts';
import { readPrivatePortfolioJson } from './statement.mts';

const [command, directory, ...args] = process.argv.slice(2);
try {
  if (!isAbsolute(directory) || !process.getuid) throw Error();
  const context = {},
    ownerId = 'local-os:' + process.getuid(),
    workspaceId = 'portfolio-local';
  const ledger = createPortfolioLedger({
    directory,
    ownerId,
    workspaceId,
    authorize: (c) =>
      c === context ? { kind: 'owner', ownerId, workspaceId, portfolioAccess: true } : null
  });
  let result;
  if (
    (command === 'preview-restore' || command === 'confirm-restore') &&
    args.length === 1 &&
    isAbsolute(args[0])
  ) {
    const body = await readPrivatePortfolioJson(args[0]);
    result =
      command === 'preview-restore'
        ? await ledger.previewRestore(context, body)
        : await ledger.confirmRestore(context, body);
  } else if (
    (command === 'grant-read' || command === 'revoke-read') &&
    (args.length === 2 || (command === 'grant-read' && args.length === 3 && isAbsolute(args[2]))) &&
    isAbsolute(args[0])
  ) {
    const [projectDir, projectId] = args;
    const path = grantFile(projectDir, projectId);
    if (command === 'revoke-read') {
      await unlink(path);
      result = { status: 'revoked' };
    } else {
      if ((await inspectResearchProject({ projectDir })).projectId !== projectId) throw Error();
      const history = await ledger.confirmedVersions(context);
      if (history.status !== 'available') throw Error();
      const versions = history.versions.map(({ versionId, revision, input, correction }) => ({
        versionId,
        revision,
        input,
        correction
      }));
      const identities = args[2]
        ? identity.array().parse(await readPrivatePortfolioJson(args[2]))
        : [];
      const expiresAt = Date.now() + 86400000;
      const bytes = JSON.stringify({
        schemaVersion: 'confirmed-portfolio-read@1',
        projectId,
        expiresAt,
        versions,
        identities
      });
      if (Buffer.byteLength(bytes) > 128 * 1024) throw Error();
      const temp = path + '.' + randomUUID();
      await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
      try {
        await rename(temp, path);
      } finally {
        await unlink(temp).catch(() => {});
      }
      result = { status: 'granted', projectId, expiresAt, count: versions.length };
    }
  } else throw Error();
  console.log(JSON.stringify(result, null, 2));
  if (result.status === 'stale') process.exitCode = 1;
} catch {
  console.error(
    'Check private paths, owner and input. Use preview-restore|confirm-restore STORE REQUEST.json or grant-read|revoke-read STORE PROJECT_DIR PROJECT_UUID'
  );
  process.exitCode = 1;
}
