import type { createGoHealth } from '../../src/providers/go-health.mts';
import type { terraRouteUnavailable } from '../../src/providers/terra-route-health.mts';
import type { parseLiveOptions } from '../../src/providers/live-options.mts';
import type { projectProposalTrace } from '../../src/providers/live-trace.mts';
import type { createControlledFetch, openLiveLedger } from '../../src/providers/live-transport.mts';
import type { runPinnedValidation } from '../../src/providers/live-validation.mts';
declare const health: ReturnType<typeof createGoHealth>;
declare const terra: typeof terraRouteUnavailable;
declare const ledger: Awaited<ReturnType<typeof openLiveLedger>>;
declare const transport: typeof createControlledFetch;
declare const options: ReturnType<typeof parseLiveOptions>;
declare const validate: typeof runPinnedValidation;
declare const trace: ReturnType<typeof projectProposalTrace>;
declare const request: Parameters<typeof transport>[0];
const approved: true = options.authorization.syntheticDataApproved;
void approved;
health.observe({ status: 'http-error', code: 'PROVIDER_HTTP_503' });
void health.outage();
void terra({ signal: AbortSignal.timeout(1000) });
void ledger.reserve({ version: 'v01', pin: 'a'.repeat(40), requestBytes: 100 });
// @ts-expect-error Count bytes before reserving, not byte strings.
void ledger.reserve({ version: 'v01', pin: 'a'.repeat(40), requestBytes: '100' });
// @ts-expect-error Dispatch needs a complete transport configuration.
void transport({ ...request, configuration: { model: 'fixture' } });
// @ts-expect-error Preflight cannot run without a cost cap.
void validate({ ...options, configuration: request.configuration });
if (trace.kind === 'calls') {
  const result = trace.calls[0];
  void result.facts.missingFields;
  // @ts-expect-error Projected diagnostics do not retain raw tool arguments.
  void result.arguments;
}
if (trace.kind === 'final') {
  void trace.textBytes;
  // @ts-expect-error Final text must never be included in exported diagnostics.
  void trace.text;
}
