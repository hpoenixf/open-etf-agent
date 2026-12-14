// Compile only. Guard the stable tools.mjs entry, including its inferred return type.
import {
  createToolHost,
  type HostSnapshot,
  type ToolExtension,
  type ToolHostOptions,
  type ToolResult
} from '../../src/tools/host.mts';
import type { RuntimeToolCall } from '../../src/runtime/proposal.mts';

declare const options: ToolHostOptions;
declare const call: RuntimeToolCall;
declare const extension: ToolExtension;
const host = await createToolHost({ ...options, extensions: [extension] });
const current: HostSnapshot = host.snapshot();
const rolled = await createToolHost({ ...options, restore: current, readOnly: true });
const result: ToolResult = await host.execute(call, {
  async onDispatch({ original, effective }) {
    const ids: readonly string[] = [original.id, effective.id];
    void ids;
  }
});
await rolled.verifyResult(call, result);
if (result.status === 'succeeded') {
  const committed: true = result.dispatched;
  // @ts-expect-error extension payloads must be checked before accessing properties
  void result.value.artifactId;
  void committed;
}
if (result.status === 'rejected') {
  const refused: false = result.dispatched;
  void refused;
}
// @ts-expect-error a dispatch reservation cannot signal completion with a string
void host.execute(call, { onDispatch: () => 'accepted' });
// @ts-expect-error a future snapshot schema cannot silently resume
void createToolHost({ ...options, restore: { ...current, schemaVersion: 'tool-host@3' } });
// @ts-expect-error a rejected call is not a dispatched effect
const impossible: ToolResult = {
  status: 'rejected',
  callId: 'x',
  durationMs: 0,
  error: 'rejected',
  dispatched: true
};
void impossible;
