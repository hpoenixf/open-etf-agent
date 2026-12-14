import { paginateWebText, webTextProfile } from '../artifacts/web-text-pages.mts';
import {
  parse,
  defaultTreeAdapter,
  type DefaultTreeAdapterTypes as Tree,
  type DefaultTreeAdapterMap
} from 'parse5';
import { webFailure, webLimits, normalizeWebUrl, type WebLimits } from './policy.mts';
import { createHash } from 'node:crypto';
const OMIT = new Set([
  'script',
  'style',
  'template',
  'noscript',
  'svg',
  'math',
  'head',
  'iframe',
  'object',
  'embed'
]);
const BLOCK = new Set([
  'p',
  'div',
  'section',
  'article',
  'main',
  'header',
  'footer',
  'nav',
  'aside',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'ul',
  'ol',
  'table',
  'tr',
  'br',
  'pre',
  'blockquote',
  'hr'
]);
// Bound parser work during construction, not only after an AST already exists.
// This conservative profile is not a hard synchronous CPU interruption.
type HtmlNode = Tree.Node;
type TreeStep = { node: HtmlNode; end: boolean };
type Link = Readonly<{ id: string; url: string }>;
type Inventory = { observe(node: HtmlNode): void };
type LinkOptions = {
  finalUrl?: string;
  limits?: Partial<WebLimits>;
  allowPublicNavigation?: boolean;
};
function boundedTreeAdapter(limits: WebLimits): typeof defaultTreeAdapter {
  const base = defaultTreeAdapter,
    adapter = { ...base },
    templateParents = new WeakMap<HtmlNode, Tree.Template>();
  let created = 0,
    work = 0;
  const charge = (n = 1) => {
    work += n;
    if (work > Math.min(400000, limits.nodes * 64)) throw webFailure('WEB_EXTRACTION_WORK_LIMIT');
  };
  const count = () => {
    charge();
    if (++created > limits.nodes) throw webFailure('WEB_EXTRACTION_WORK_LIMIT');
  };
  const attach = (parent: Tree.ParentNode, node: HtmlNode) => {
    let depth = 0;
    for (
      let n: Tree.ParentNode | undefined = parent;
      n;
      n = ('parentNode' in n ? n.parentNode : null) ?? templateParents.get(n)
    ) {
      charge();
      if (n === node || ++depth > 128) throw webFailure('WEB_EXTRACTION_DEPTH_LIMIT');
    }
    const pending: [HtmlNode, number][] = [[node, depth + 1]];
    while (pending.length) {
      const [n, d] = pending.pop()!;
      charge();
      if (d > 128) throw webFailure('WEB_EXTRACTION_DEPTH_LIMIT');
      if ('childNodes' in n) for (const child of n.childNodes) pending.push([child, d + 1]);
      if ('content' in n && n.content) pending.push([n.content, d + 1]);
    }
  };
  // Accessors also spend work: parser scope scans and malformed-tree repair are
  // bounded even when they do not create new nodes. Default methods are pure data.
  const constructors = new Set<string>([
    'createDocument',
    'createDocumentFragment',
    'createElement',
    'createCommentNode',
    'createTextNode'
  ] satisfies (keyof typeof base)[]);
  // Forward the exact method arguments without losing parse5's distinct
  // call signatures (including its node-narrowing predicates).
  for (const [name, fn] of Object.entries(base)) {
    const allocation = constructors.has(name);
    Object.defineProperty(adapter, name, {
      value: (...args: unknown[]) => {
        if (allocation) count();
        else charge();
        return Reflect.apply(fn, allocation ? base : undefined, args);
      }
    });
  }
  adapter.appendChild = (parent, node) => {
    attach(parent, node);
    base.appendChild(parent, node);
  };
  adapter.insertBefore = (parent, node, reference) => {
    charge(parent.childNodes.length);
    attach(parent, node);
    base.insertBefore(parent, node, reference);
  };
  adapter.setTemplateContent = (template, content) => {
    attach(template, content);
    templateParents.set(content, template);
    base.setTemplateContent(template, content);
  };
  adapter.detachNode = (node) => {
    charge(node.parentNode?.childNodes.length ?? 0);
    base.detachNode(node);
  };
  adapter.insertText = (parent, text) => {
    charge();
    const prev = parent.childNodes.at(-1);
    if (prev && base.isTextNode(prev)) prev.value += text;
    else adapter.appendChild(parent, adapter.createTextNode(text));
  };
  adapter.insertTextBefore = (parent, text, reference) => {
    charge(parent.childNodes.length);
    const prev = parent.childNodes[parent.childNodes.indexOf(reference) - 1];
    if (prev && base.isTextNode(prev)) prev.value += text;
    else adapter.insertBefore(parent, adapter.createTextNode(text), reference);
  };
  adapter.setDocumentType = (document, ...args) => {
    charge(document.childNodes.length);
    if (!document.childNodes.some((n) => n.nodeName === '#documentType')) count();
    base.setDocumentType(document, ...args);
  };
  adapter.adoptAttributes = (recipient, attrs) => {
    charge(recipient.attrs.length + attrs.length);
    base.adoptAttributes(recipient, attrs);
  };
  return adapter;
}
import { publicPdfNavigationQuery } from './public-pdf-navigation.mts';

export function extractWebText(
  body: Buffer,
  contentType: string,
  options: { limits?: Partial<WebLimits> } = {}
) {
  return extract(body, contentType, options.limits);
}
function extract(
  body: Buffer,
  contentType: string,
  input: Partial<WebLimits> | undefined,
  pdfInventory?: Inventory
) {
  const limits = webLimits(input);
  if (!Buffer.isBuffer(body) || !body.length || body.length > limits.bodyBytes)
    throw webFailure('WEB_BODY_LIMIT');
  if (typeof contentType !== 'string' || contentType.length > 256)
    throw webFailure('WEB_CONTENT_TYPE');
  const match =
    /^\s*(text\/html|text\/plain)\s*(?:;\s*charset\s*=\s*(?:"(utf-8|us-ascii)"|(utf-8|us-ascii))\s*)?$/i.exec(
      contentType
    );
  if (!match) throw webFailure('WEB_CONTENT_TYPE');
  let source;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    throw webFailure('WEB_INVALID_UTF8');
  }
  if (source.includes('\0') || (/us-ascii/i.test(contentType) && /[^\x00-\x7f]/.test(source)))
    throw webFailure('WEB_INVALID_UTF8');
  let text,
    parser,
    nodes = 0;
  if (match[1].toLowerCase() === 'text/plain') {
    text = source;
    parser = webTextProfile('text/plain');
  } else {
    const document = parse<DefaultTreeAdapterMap>(source, {
        scriptingEnabled: false,
        treeAdapter: boundedTreeAdapter(limits)
      }),
      parts: string[] = [],
      stack: TreeStep[] = [{ node: document, end: false }],
      inspect: HtmlNode[] = [document];
    let size = 0;
    while (inspect.length) {
      const n = inspect.pop()!;
      if (++nodes > limits.nodes) throw webFailure('WEB_EXTRACTION_WORK_LIMIT');
      if ('tagName' in n && n.tagName === 'meta') {
        const attrs = Object.fromEntries((n.attrs ?? []).map((a) => [a.name, a.value]));
        const declared =
          attrs.charset ??
          (attrs['http-equiv']?.toLowerCase() === 'content-type'
            ? /charset\s*=\s*([^;\s]+)/i.exec(attrs.content ?? '')?.[1]
            : undefined);
        if (declared !== undefined && !/^(utf-8|us-ascii)$/i.test(declared))
          throw webFailure('WEB_CONTENT_ENCODING');
      }
      if ('childNodes' in n) for (const child of n.childNodes) inspect.push(child);
      if ('content' in n && n.content) inspect.push(n.content);
    }
    const append = (s: string) => {
      size += Buffer.byteLength(s);
      if (size > limits.textBytes) throw webFailure('WEB_TEXT_LIMIT');
      parts.push(s);
    };
    while (stack.length) {
      const { node, end } = stack.pop()!;
      if (end) {
        append('\n');
        continue;
      }
      if ('tagName' in node && OMIT.has(node.tagName)) continue;
      pdfInventory?.observe(node);
      if (defaultTreeAdapter.isTextNode(node)) {
        append(node.value);
        continue;
      }
      if ('tagName' in node && BLOCK.has(node.tagName)) {
        append('\n');
        stack.push({ node, end: true });
      }
      if ('childNodes' in node)
        for (let i = node.childNodes.length - 1; i >= 0; i--)
          stack.push({ node: node.childNodes[i], end: false });
    }
    text = parts
      .join('')
      .replace(/[\t\f\r ]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    parser = webTextProfile('text/html');
  }
  if (!text.trim()) throw webFailure('WEB_TEXT_EMPTY');
  if (Buffer.byteLength(text) > limits.textBytes) throw webFailure('WEB_TEXT_LIMIT');
  const pages = paginateWebText(text);
  return {
    text,
    pages,
    originalMediaType: match[1].toLowerCase() as 'text/plain' | 'text/html',
    extraction: {
      profile: parser,
      coverage: 'static-text-only' as const,
      visualInspection: 'not-performed' as const
    }
  };
}

// Voluntary, versioned inventory of PDF candidates from retained HTML bytes.
// A match does not assert media type, public DNS reachability, or permission to fetch.
const inventoryLimit = 64;
const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const blocked = new Set([
  'iframe',
  'object',
  'embed',
  'form',
  'input',
  'textarea',
  'select',
  'button',
  'dialog',
  'template',
  'script',
  'style',
  'noscript',
  'svg',
  'math',
  'head'
]);
function anchorsIn(
  body: Buffer,
  contentType: string,
  finalUrl: string | undefined,
  limits: Partial<WebLimits> | undefined,
  allowPublicNavigation = true
) {
  const parent = normalizeWebUrl(finalUrl);
  if (!Buffer.isBuffer(body) || body.length > webLimits(limits).bodyBytes)
    throw webFailure('WEB_BODY_LIMIT');
  const originalSha256 = sha256(body);
  const urls = new Map<string, Link>(),
    excluded = new WeakSet<HtmlNode>();
  let complete = true;
  const omit = (attrs: Record<string, string>) =>
    Object.hasOwn(attrs, 'hidden') ||
    Object.hasOwn(attrs, 'inert') ||
    attrs['aria-hidden']?.toLowerCase() === 'true' ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(?:!important\s*)?(?:;|$)/i.test(
      attrs.style ?? ''
    );
  extract(body, contentType, limits, {
    observe(node) {
      if ('parentNode' in node && node.parentNode && excluded.has(node.parentNode)) {
        excluded.add(node);
        return;
      }
      if (!('tagName' in node) || !node.tagName) return;
      const attrs = Object.fromEntries((node.attrs ?? []).map((a) => [a.name, a.value]));
      if (blocked.has(node.tagName) || omit(attrs)) {
        excluded.add(node);
        return;
      }
      if (node.tagName !== 'a' || typeof attrs.href !== 'string') return;
      const raw = attrs.href.trim();
      if (!raw || raw.startsWith('#') || raw.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(raw))
        return;
      let url;
      try {
        const resolved = new URL(raw, parent);
        resolved.hash = '';
        if (
          allowPublicNavigation
            ? resolved.href.includes('?') && !publicPdfNavigationQuery(resolved)
            : resolved.search
        )
          return;
        url = normalizeWebUrl(resolved.href);
        if (/(?:^|\.)(?:localhost|local|internal|home\.arpa)$/i.test(resolved.hostname)) return;
        if (
          !/\.pdf$/i.test(resolved.pathname) &&
          attrs.type?.trim().toLowerCase() !== 'application/pdf'
        )
          return;
      } catch {
        return;
      }
      if (urls.has(url)) return;
      if (urls.size >= inventoryLimit) {
        complete = false;
        return;
      }
      const id =
        'web-pdf-link:sha256:' +
        sha256(JSON.stringify(['web-pdf-link@1', parent, originalSha256, url]));
      urls.set(url, Object.freeze({ id, url }));
    }
  });
  return Object.freeze({
    schemaVersion: 'web-pdf-link-inventory@1',
    finalUrl: parent,
    originalSha256,
    complete,
    links: Object.freeze([...urls.values()])
  });
}

/** Source owner supplies retained HTTPS final URL and exact received bytes.
 * Ignore HTML base, resources/scripts and explicitly hidden structural branches.
 * This is not a browser and cannot claim whether arbitrary external CSS shows an anchor.
 */
export function extractWebPdfLinks(
  body: Buffer,
  contentType: string,
  { finalUrl, limits, allowPublicNavigation }: LinkOptions = {}
) {
  return anchorsIn(body, contentType, finalUrl, limits, allowPublicNavigation);
}

export function verifyWebPdfLink(
  body: Buffer,
  contentType: string,
  {
    finalUrl,
    originalSha256,
    linkId,
    limits,
    allowPublicNavigation
  }: LinkOptions & { originalSha256?: string; linkId?: string } = {}
) {
  if (
    typeof originalSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(originalSha256) ||
    typeof linkId !== 'string' ||
    !/^web-pdf-link:sha256:[a-f0-9]{64}$/.test(linkId)
  )
    return null;
  if (
    !Buffer.isBuffer(body) ||
    body.length > webLimits(limits).bodyBytes ||
    sha256(body) !== originalSha256
  )
    return null;
  const inventory = anchorsIn(body, contentType, finalUrl, limits, allowPublicNavigation);
  return inventory.links.find((link) => link.id === linkId) ?? null;
}
