import { markdownCitationRefs, renderMarkdown } from '../../src/gui/markdown.mts';
import type { MarkdownCitationRef } from '../../src/gui/markdown.mts';

declare const doc: Document;
const refs: Set<MarkdownCitationRef> = markdownCitationRefs('text');
const root: HTMLDivElement = renderMarkdown(doc, 'text', (span, ref) => {
  const target: HTMLSpanElement = span;
  const evidence: MarkdownCitationRef = ref;
  refs.add(evidence);
  void target;
});
const unknownInput: unknown = undefined;
renderMarkdown(doc, unknownInput);
void markdownCitationRefs(unknownInput);
void root;
// @ts-expect-error arbitrary strings are not evidence identities
refs.add('arbitrary');
// @ts-expect-error even shape-compatible input must pass the real citation parser
refs.add('WEB:abc:2');
// @ts-expect-error a citation callback does not receive a link or navigation target
renderMarkdown(doc, 'text', (_link: HTMLAnchorElement) => {});
// @ts-expect-error rendering needs a DOM Document, not a root HTMLElement
renderMarkdown(doc.body, 'text');
