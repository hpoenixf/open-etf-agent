import { createHash } from 'node:crypto';

const hex = /^[a-f0-9]{64}$/;
const hash = (text) => createHash('sha256').update(text).digest('hex');
const tools = new Set(['public_web_read', 'public_web_continue', 'public_web_linked_pdf_page']);

function sourceRef(call, value) {
  if (
    typeof value?.url !== 'string' ||
    !value.url.startsWith('https://') ||
    !Number.isSafeInteger(value.page) ||
    value.page < 1 ||
    value.page > value.pages ||
    !Number.isSafeInteger(value.pages) ||
    !hex.test(value.originalSha256 ?? '') ||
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
      new RegExp('^' + prefix + ':sha256:[a-f0-9]{64}$').test(value.sourceRef ?? '') &&
      value.sha256 === hash(value.text)
    )
      return 'PDF:' + value.sourceRef;
  } else if (
    ['public-web-page@1', 'public-web-page@2'].includes(value.kind) &&
    hex.test(value.manifestSha256 ?? '') &&
    value.textSha256 === hash(value.text)
  ) {
    return 'WEB:' + value.manifestSha256 + ':' + value.page;
  }
  return null;
}

// Only original, paired reads from this Run; no search snippets or model text.
// The caller owns settlement and all publication/authorization gates.
export function finalizeFromOriginals(question, messages) {
  const refs = new Map(),
    urls = new Set();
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
        result?.callId !== call.id ||
        result.dispatched !== true ||
        result.status !== 'succeeded' ||
        [result.original?.name, result.effective?.name].some(
          (n) => n !== undefined && n !== call.name
        )
      )
        continue;
      const value = result.value,
        ref = sourceRef(call, value);
      if (!ref || refs.has(ref) || urls.has(value.url)) continue;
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
