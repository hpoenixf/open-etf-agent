import { filingPdfEvidence } from '../research-control-policy.mjs';
import { markdownCitationRefs } from '../gui/markdown.mjs';

const citation = (ref: string) => '[[PDF:' + ref + ']]';

// Only the final answer owner decides what to publish. Never graft a receipt
// onto an unverified model claim or let a missing marker discard all evidence.
type Final =
  | { text: string; degraded?: never; excerptCount?: never }
  | { text: string; degraded: true; excerptCount: number };
interface Inputs {
  text: string;
  question: string;
  messages: readonly unknown[];
}
interface Evidence {
  sourceRef: string;
  text: unknown;
}
export function finalizeFilingAnswer({ text, question, messages }: Inputs): Final {
  const evidence: readonly Evidence[] = filingPdfEvidence(question, messages);
  if (!evidence.length) return { text };
  const cited: ReadonlySet<string> = markdownCitationRefs(text);
  if (evidence.some((row) => cited.has('PDF:' + row.sourceRef))) return { text };
  const zh = /\p{Script=Han}/u.test(question);
  const lines: string[] = [];
  for (const row of evidence) {
    if (typeof row.text !== 'string') continue;
    const trimmed = row.text.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
    if (!trimmed) continue;
    const excerpt = Array.from(trimmed);
    const shortened = excerpt.length > 420 ? excerpt.slice(0, 420).join('') + '…' : trimmed;
    // Quote it as inert Markdown, not a directive, link, or injected citation.
    const escaped = shortened.replace(/[\\`*_{}\[\]()<>!|~&#]/g, '\\$&');
    lines.push('> ' + escaped + ' ' + citation(row.sourceRef));
    if (lines.length === 3) break;
  }
  const notice = zh
    ? '**已核对的财报原文（部分交付）**\n\n本次未能把完整分析与原文引用对应起来。下方只列能定位到原文的摘录；未核对的结论和数字不纳入正文。'
    : '**Verified filing evidence (partial answer)**\n\nThe full analysis could not be matched to its original citations. Only traceable excerpts are included; unverified conclusions and numbers are omitted.';
  return { text: [notice, ...lines].join('\n\n'), degraded: true, excerptCount: lines.length };
}
