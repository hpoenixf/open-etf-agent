import { activateTrustedPlugins, inspectTrustedPlugins } from '../../src/plugins.mjs';
import { createHookChain } from '../../src/hooks.mjs';
import type { ToolHooks, ToolExtension } from '../../src/tools/host-contract.mts';
async function contracts(plugins: unknown) {
  const selection = await inspectTrustedPlugins({ plugins });
  const extensions: readonly ToolExtension[] = selection.extensions;
  const hooks: ToolHooks | undefined = selection.hooks;
  // @ts-expect-error inspection owns no activation resources
  await selection.release();
  const owner = await activateTrustedPlugins({ plugins, expectedBindings: selection.bindings });
  const status: 'release-failed' | 'released' = (await owner.release()).status;
  const chain: ToolHooks = createHookChain({
    before: [
      ({ original }) => {
        // @ts-expect-error hooks cannot mutate original call identity
        original.id = 'replacement';
        return { name: original.name };
      }
    ]
  });
  void [chain, extensions, hooks, status];
}
void contracts;
