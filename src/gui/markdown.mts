import { lexer } from './vendor/marked-16.4.2.mjs';

type SyntaxBody = {
  raw?: string;
  text?: string;
  tokens?: readonly MarkdownToken[];
};
type ListItem = { tokens: readonly MarkdownToken[]; task: boolean; checked?: boolean };
type TableCell = { tokens: readonly MarkdownToken[] };
type HeadingTag = 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
type CitationHook = (placeholder: HTMLSpanElement, ref: MarkdownCitationRef) => void;

declare const parsedCitationIdentity: unique symbol;
export type MarkdownCitationRef = (
  `WEB:${string}:${number}` | `PDF:web-pdf-${'page' | 'cell'}:sha256:${string}`
) & { readonly [parsedCitationIdentity]: true };

type MarkdownToken = SyntaxBody &
  (
    | { type: 'heading'; depth: number }
    | { type: 'link'; href: string }
    | ({ type: 'list'; items: readonly ListItem[] } & (
        { ordered: true; start: number } | { ordered: false; start: '' }
      ))
    | { type: 'table'; header: readonly TableCell[]; rows: readonly (readonly TableCell[])[] }
    | {
        type:
          | 'space'
          | 'paragraph'
          | 'blockquote'
          | 'strong'
          | 'em'
          | 'del'
          | 'codespan'
          | 'code'
          | 'hr'
          | 'br'
          | 'image'
          | 'checkbox'
          | 'text'
          | 'escape'
          | 'html'
          | 'def'
          | 'list_item';
      }
  );

// Read only the fields this renderer consumes from the pinned Marked JS lexer.
// Its embedded/default GFM lexing path has no renderer extensions or plugin hooks.
function lex(text: string): readonly MarkdownToken[] {
  return lexer(text, { gfm: true }) as readonly MarkdownToken[];
}

const MAX_RENDERED_MARKDOWN = 160_000,
  MAX_MARKDOWN_DEPTH = 32;
const citationMatches = (text: string) =>
  text.matchAll(
    /\[\[((?:WEB:[a-f0-9]{64}:[1-9][0-9]{0,3})|(?:PDF:web-pdf-(?:page|cell):sha256:[a-f0-9]{64}))\]\]/g
  ) as Iterable<RegExpExecArray & { 1: MarkdownCitationRef }>;
const inlineContainers = new Set([
  'heading',
  'paragraph',
  'blockquote',
  'strong',
  'em',
  'del',
  'text'
]);

// Keep the finalizer on the same GFM tokens as the GUI. In particular, a
// Markdown link, image, code block or code span is never a clickable citation.
export function markdownCitationRefs(text: unknown): Set<MarkdownCitationRef> {
  const refs = new Set<MarkdownCitationRef>();
  if (typeof text !== 'string' || text.length > MAX_RENDERED_MARKDOWN) return refs;
  const scan = (tokens: readonly MarkdownToken[] | undefined, depth: number): void => {
    if (depth > MAX_MARKDOWN_DEPTH) return;
    for (const token of tokens ?? []) {
      if (token.type === 'text' && !token.tokens?.length) {
        for (const match of citationMatches(token.text ?? '')) refs.add(match[1]);
      } else if (inlineContainers.has(token.type)) scan(token.tokens, depth + 1);
      else if (token.type === 'list') for (const item of token.items) scan(item.tokens, depth + 1);
      else if (token.type === 'table') {
        for (const cells of [token.header, ...token.rows])
          for (const cell of cells) scan(cell.tokens, depth + 1);
      }
    }
  };
  try {
    scan(lex(text), 0);
  } catch {
    return new Set();
  }
  return refs;
}

// Only selected for labeled scheduled briefs. The receipt and raw body stay
// byte-for-byte unchanged. In the GUI the existing inline hook verifies refs;
// in mail there is no hook, so use only links from this publication's reads.
export function dailyBriefMarkdown(
  value: string,
  window?: { hours: number; start: string; end: string },
  links?: ReadonlyMap<string, string>
) {
  const refs: ReadonlySet<string> = markdownCitationRefs(value);
  // Only remove standalone absence notices, never a factual clause about
  // what an issuer did not disclose or a sentence that cites a prior filing.
  const absence =
    /^(?:本次|本期|当前|您|你|我)?(?:没有提供|未提供|未收到|没有收到|未取得|未找到|没有|缺少|暂无|无)(?:上一?[期次]|前一?期|此前|昨日|昨天|历史)的?(?:早报|晚报|简报|报告|对话|上下文)(?:正文|内容)?(?:[，,](?:故|所以|因此|暂|本次|本期)?(?:无法|不作|不能|不做|不进行)(?:与上期)?(?:比较|对比|环比|比较分析))?$/u;
  const text = value
    .replace(
      /(?:^|(?<=[。！？；]))[ \t]*(?:[-*>#]+ *)?([^。！？；\n]{1,80})(?:[。！？；]|$)/gmu,
      (sentence, claim: string) => (absence.test(claim.trim()) ? '' : sentence)
    )
    .replace(
      /^[ \t]*No (?:previous|prior) (?:brief|report|history)(?: was| is)? (?:provided|supplied|available)\.[ \t]*/gimu,
      ''
    )
    .replace(
      /\uE200(?:cite|navlist|tool|source)\uE202[^\uE201\n]{0,512}\uE201|(?<![\w/=?#.-])turn\d+(?:search|view|fetch|news|file)\d+\b/gu,
      ''
    )
    .replace(/\[\[((?:WEB|PDF|TOOL|CITE|SOURCE):[^\]\n]{1,256})\]\]/giu, (raw, ref: string) => {
      if (!refs.has(ref)) return '';
      if (!links) return raw;
      const target = links.get(ref);
      const href = target && linkTarget(target);
      if (!href?.startsWith('https://')) return '［来源未能核对］';
      // Keep literal brackets/parentheses in a verified URL inside its destination.
      return '[原文](<' + href + '>)';
    });
  const readable = text.trim() ? text : '本期暂无可展示的简报正文。';
  if (!window) return readable;
  const local = (stamp: string) => stamp.replace('T', ' ').replace(/(?::00)?\+08:00$/, '');
  return (
    '新闻窗口（北京时间，上限 ' +
    window.hours +
    ' 小时）：' +
    local(window.start) +
    ' 至 ' +
    local(window.end) +
    '\n\n' +
    readable.trimStart()
  );
}

// Markdown is untrusted. Tokenize, then construct only the DOM elements below.
const add = (parent: HTMLElement, text?: string): void =>
  parent.append(parent.ownerDocument.createTextNode(text ?? ''));
const el = <Tag extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement,
  tag: Tag,
  value?: string
): HTMLElementTagNameMap[Tag] => {
  const node = parent.ownerDocument.createElement(tag);
  if (value !== undefined) add(node, value);
  parent.append(node);
  return node;
};
function linkTarget(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}
function renderTokens(
  parent: HTMLElement,
  tokens: readonly MarkdownToken[] | undefined,
  depth = 0,
  citation?: CitationHook
): void {
  for (const token of tokens ?? []) {
    if (depth > MAX_MARKDOWN_DEPTH) {
      add(parent, token.raw ?? token.text);
      continue;
    }
    const inside = (node: HTMLElement): void =>
      token.tokens?.length
        ? renderTokens(node, token.tokens, depth + 1, citation)
        : add(node, token.text);
    switch (token.type) {
      case 'space':
        break;
      case 'heading':
        inside(el(parent, ('h' + Math.max(2, Math.min(6, token.depth))) as HeadingTag));
        break;
      case 'paragraph':
        inside(el(parent, 'p'));
        break;
      case 'blockquote':
        inside(el(parent, 'blockquote'));
        break;
      case 'strong':
        inside(el(parent, 'strong'));
        break;
      case 'em':
        inside(el(parent, 'em'));
        break;
      case 'del':
        inside(el(parent, 'del'));
        break;
      case 'codespan':
        el(parent, 'code', token.text);
        break;
      case 'code':
        el(el(parent, 'pre'), 'code', token.text);
        break;
      case 'hr':
        el(parent, 'hr');
        break;
      case 'br':
        el(parent, 'br');
        break;
      case 'link': {
        const href = linkTarget(token.href);
        if (!href) {
          inside(parent);
          break;
        }
        const node = el(parent, 'a');
        node.href = href;
        node.target = '_blank';
        node.rel = 'noopener noreferrer';
        if (token.tokens?.length) renderTokens(node, token.tokens, depth + 1);
        else add(node, token.text);
        break;
      }
      case 'image':
        add(parent, token.text);
        break; // Do not load remote tracking pixels.
      case 'list': {
        const node = el(parent, token.ordered ? 'ol' : 'ul');
        if (token.ordered && Number.isSafeInteger(token.start) && token.start > 0)
          (node as HTMLOListElement).start = token.start;
        for (const item of token.items) {
          const row = el(node, 'li');
          if (item.task) add(row, item.checked ? '☑ ' : '☐ ');
          renderTokens(row, item.tokens, depth + 1, citation);
        }
        break;
      }
      case 'checkbox':
        break; // The accessible text marker is already rendered above.
      case 'table': {
        const wrap = el(parent, 'div');
        wrap.className = 'markdown-table';
        wrap.tabIndex = 0;
        wrap.setAttribute('role', 'region');
        wrap.setAttribute('aria-label', '表格，可横向滚动');
        const table = el(wrap, 'table');
        const row = (
          section: HTMLTableSectionElement,
          cells: readonly TableCell[],
          tag: 'th' | 'td'
        ): void => {
          const line = el(section, 'tr');
          for (const cell of cells) {
            const item = el(line, tag);
            if (tag === 'th') item.scope = 'col';
            renderTokens(item, cell.tokens, depth + 1, citation);
          }
        };
        row(el(table, 'thead'), token.header, 'th');
        const body = el(table, 'tbody');
        for (const cells of token.rows) row(body, cells, 'td');
        break;
      }
      case 'text': {
        if (!citation || token.tokens?.length) {
          inside(parent);
          break;
        }
        const text = token.text ?? '';
        let cursor = 0;
        for (const match of citationMatches(text)) {
          add(parent, text.slice(cursor, match.index));
          citation(el(parent, 'span'), match[1]);
          cursor = match.index + match[0].length;
        }
        add(parent, text.slice(cursor));
        break;
      }
      case 'escape':
        inside(parent);
        break;
      default:
        add(parent, token.raw ?? token.text);
    }
  }
}
export function renderMarkdown(
  doc: Document,
  value: unknown,
  citation?: CitationHook
): HTMLDivElement {
  const node = doc.createElement('div');
  node.className = 'markdown-body';
  const text = String(value ?? '');
  // Workbench's plain-text fallback is lossless for oversized or invalid input.
  if (text.length > MAX_RENDERED_MARKDOWN) {
    el(node, 'pre', text);
    return node;
  }
  try {
    renderTokens(node, lex(text), 0, citation);
  } catch {
    node.replaceChildren();
    el(node, 'pre', text);
  }
  return node;
}
