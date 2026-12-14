import { publicAddresses, validateOwnerWebPageInput, webLimits } from '../../src/web/policy.mts';
import { originalReadValue, previousOriginalRead } from '../../src/web/original-read-outcome.mts';
declare const wire: unknown;
validateOwnerWebPageInput(wire);
const url: string = wire.url;
const family: 4 | 6 = publicAddresses(wire)[0].family;
const policy = webLimits({ nodes: 4 });
const observed = originalReadValue(
  { text: 'plain text', code: 'handled', url },
  { coverage: { format: 'text', complete: true } }
);
const citation: 'original-read' | 'link-only' = observed.readOutcome.citation;
const decision = previousOriginalRead([], 'a', url);
if (!decision.blocked) {
  const attempt: 1 | 2 = decision.attempt;
  void attempt;
}
// @ts-expect-error the public result must not contain the unprocessed error
const visible = observed.code;
// @ts-expect-error changes require a newly validated policy
policy.nodes = 10;
void [family, citation, visible];
