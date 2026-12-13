import { finalizeFilingAnswer } from '../../src/research-project/filing-answer-finalizer.mts';
import { publicPdfNavigationQuery } from '../../src/web/public-pdf-navigation.mts';

const result = finalizeFilingAnswer({ text: 'Synthetic', question: '', messages: [] });
if (result.degraded) {
  const count: number = result.excerptCount;
  void count;
}
// @ts-expect-error The navigation policy receives parsed URL state, not a substring.
publicPdfNavigationQuery('https://example.invalid');
