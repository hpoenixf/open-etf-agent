import { createHash } from 'node:crypto';
import type { Call, Message } from './contracts.mts';

type Original = { ref: string; url: string; text: string };
const named = (call: unknown) =>
  call && typeof call === 'object' && 'name' in call ? call.name : undefined;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hex = /^[a-f0-9]{64}$/;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const tools = new Set(['public_web_read', 'public_web_continue', 'public_web_linked_pdf_page']);

function readOriginal(call: Pick<Call, 'name'>, value: unknown): Original | null {
  if (
    !record(value) ||
    typeof value.url !== 'string' ||
    !value.url.startsWith('https://') ||
    typeof value.page !== 'number' ||
    !Number.isSafeInteger(value.page) ||
    value.page < 1 ||
    typeof value.pages !== 'number' ||
    value.page > value.pages ||
    !Number.isSafeInteger(value.pages) ||
    typeof value.originalSha256 !== 'string' ||
    !hex.test(value.originalSha256) ||
    typeof value.text !== 'string' ||
    !value.text.trim() ||
    !value.text.isWellFormed()
  )
    return null;
  if (call.name === 'public_web_linked_pdf_page') {
    const prefix =
      value.kind === 'web-pdf-original-page'
        ? 'web-pdf-page'
        : value.kind === 'web-pdf-original-cell@1'
          ? 'web-pdf-cell'
          : null;
    if (
      prefix &&
      typeof value.sourceRef === 'string' &&
      new RegExp('^' + prefix + ':sha256:[a-f0-9]{64}$').test(value.sourceRef) &&
      value.sha256 === hash(value.text)
    )
      return { ref: 'PDF:' + value.sourceRef, url: value.url, text: value.text };
  } else if (
    (value.kind === 'public-web-page@1' || value.kind === 'public-web-page@2') &&
    typeof value.manifestSha256 === 'string' &&
    hex.test(value.manifestSha256) &&
    value.textSha256 === hash(value.text)
  ) {
    return {
      ref: 'WEB:' + value.manifestSha256 + ':' + value.page,
      url: value.url,
      text: value.text
    };
  }
  return null;
}

// Only original, paired reads from this Run; no search snippets or model text.
// The caller owns settlement and all publication/authorization gates.
export function finalizeFromOriginals(question: string, messages: readonly Message[]) {
  const refs = new Map<string, string>(),
    urls = new Set<string>();
  for (let i = 0; i < messages.length; i++) {
    const frame = messages[i];
    if (frame.role !== 'assistant' || !Array.isArray(frame.calls)) continue;
    for (const [offset, call] of frame.calls.entries()) {
      if (!tools.has(call.name)) continue;
      const reply = messages[i + offset + 1],
        result = reply?.result;
      if (
        reply?.role !== 'tool' ||
        reply.callId !== call.id ||
        !result ||
        result.callId !== call.id ||
        result.dispatched !== true ||
        result.status !== 'succeeded' ||
        [named(result.original), result.effective?.name].some(
          (n) => n !== undefined && n !== call.name
        )
      )
        continue;
      const value = readOriginal(call, result.value);
      if (!value || refs.has(value.ref) || urls.has(value.url)) continue;
      const { ref } = value;
      const text = value.text.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
      if (!text) continue;
      const points = Array.from(text);
      const excerpt = (points.length > 320 ? points.slice(0, 320).join('') + '…' : text).replace(
        /[\\`*_{}\[\]()<>!|~&#]/g,
        '\\$&'
      );
      refs.set(ref, '> ' + excerpt + ' [[' + ref + ']]');
      urls.add(value.url);
      if (refs.size === 5) break;
    }
    if (refs.size === 5) break;
  }
  if (!refs.size) return null;
  const notice = /\p{Script=Han}/u.test(question)
    ? '**部分交付：已读原文摘录**\n\n本轮未生成完整分析。以下只保留可回查的原文摘录，不代表完整结论。'
    : '**Partial answer: excerpts from original sources**\n\nA full analysis was not produced. These traceable excerpts are not a complete conclusion.';
  return { text: [notice, ...refs.values()].join('\n\n'), excerptCount: refs.size };
}
