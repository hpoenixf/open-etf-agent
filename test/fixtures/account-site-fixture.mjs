import { join } from 'node:path';
import { accountProjectBasename, startAccountSite } from '../../src/account/site.mts';
import { createLocalGuiWorkspace } from '../../src/gui-host/server.mts';

// Disposable browser fixtures are bound before opening HTTP. They are not a
// product startup mode or an account authentication database.
export async function startPreparedAccountFixture({ projectRoot, origin, auth, subjects }) {
  const preparedWorkspaces = new Map();
  try {
    for (const subject of subjects) {
      const key = accountProjectBasename(subject);
      preparedWorkspaces.set(
        key,
        await createLocalGuiWorkspace({
          projectDir: join(projectRoot, key),
          origin,
          env: Object.freeze({}),
          processRole: 'web'
        })
      );
    }
    return await startAccountSite({ origin, auth, preparedWorkspaces });
  } catch (error) {
    await Promise.allSettled(
      [...preparedWorkspaces.values()].map((workspace) => workspace.close())
    );
    throw error;
  }
}
