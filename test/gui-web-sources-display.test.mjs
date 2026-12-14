import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

import { publicPdfNavigationQuery } from '../dist/browser/public-pdf-navigation.mjs';

const source = await readFile(new URL('../dist/browser/gui.mjs', import.meta.url), 'utf8');
function setup() {
  const calls = [],
    requests = [];
  const make = (tag, text, cls) => ({
    tag,
    text,
    cls,
    children: [],
    isConnected: true,
    listeners: {},
    open: false,
    get childElementCount() {
      return this.children.length;
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    querySelector(selector) {
      return this.children.find((node) => '.' + node.cls === selector) ?? null;
    },
    replaceChildren(...nodes) {
      this.children = nodes;
    },
    addEventListener(type, fn) {
      this.listeners[type] = fn;
    },
    toggle(open) {
      this.open = open;
      this.listeners.toggle?.();
    }
  });
  const state = {
    workspace: { projectId: 'owner-a' },
    conversation: 'conv',
    selection: 1,
    readSources: new Map()
  };
  const api = (path) => {
    calls.push(path);
    return new Promise((resolve) => requests.push(resolve));
  };
  const context = createContext({ make, state, api, URL, publicPdfNavigationQuery });
  const excerpt = source.slice(
    source.indexOf('function originalWebLink('),
    source.indexOf('function render() {')
  );
  const details = runInContext(excerpt + '\nreadSourcesDetails', context);
  return { details, calls, requests, state };
}
const web = (url = 'https://example.org/a') => ({
  kind: 'web-original-excerpt',
  url,
  page: 2,
  pages: 3,
  text: '<img src=x onerror=alert(1)>',
  id: 'source-' + 'a'.repeat(64),
  sha256: 'b'.repeat(64)
});
const result = (readSources, projectId = 'owner-a') => ({
  projectId,
  conversationId: 'conv',
  messageId: 'turn',
  availability: 'available',
  readSources
});
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('collapsed per-turn evidence does not fetch; opening shows exact saved excerpt and safe original link', async () => {
  const { details, calls, requests } = setup();
  const view = details({ id: 'turn' });
  assert.equal(view.open, false);
  assert.match(view.children[0].text, /不等于已引用/);
  assert.deepEqual(calls, []);
  view.toggle(true);
  assert.deepEqual(calls, ['/api/conversations/conv/messages/turn/sources']);
  requests[0](
    result([
      web(),
      web('http://example.org'),
      web('javascript:alert(1)'),
      web('https://user@example.org'),
      web('https://example.org/#fake'),
      web('https://example.org/?private')
    ])
  );
  await flush();
  const [excerpt] = view.children[1].children;
  assert.equal(view.children[1].children.length, 1);
  assert.equal(excerpt.open, false);
  assert.equal(excerpt.children[0].text, 'example.org · 原文摘录 2/3');
  const [, link, text] = excerpt.children;
  assert.equal(link.href, 'https://example.org/a');
  assert.equal(link.rel, 'noopener noreferrer');
  assert.equal(link.target, '_blank');
  assert.equal(link.referrerPolicy, 'no-referrer');
  assert.equal(text.tag, 'pre');
  assert.equal(text.text, web().text);
  assert.equal(calls.length, 1, 'no external request needed to display the saved excerpt');
});

test('a stale response from reused turn IDs cannot reach another workspace or conversation', async () => {
  const { details, calls, requests, state } = setup();
  const old = details({ id: 'turn' });
  old.toggle(true);
  state.workspace = { projectId: 'owner-b' };
  state.selection++;
  state.readSources.clear();
  const newer = details({ id: 'turn' });
  newer.toggle(true);
  requests[0](result([web('https://old-owner.example.org/')]));
  requests[1]({ ...result([], 'owner-b'), availability: 'none' });
  await flush();
  assert.equal(calls.length, 2);
  assert.match(newer.children[1].children[0].text, /没有查到/);
  assert.doesNotMatch(old.children[1].children[0].text, /old-owner/);
  newer.toggle(false);
  newer.toggle(true);
  assert.equal(calls.length, 3);
  requests[2]({ ...result([web()], 'owner-b'), messageId: 'alien' });
  await flush();
  assert.match(newer.children[1].children[0].text, /无法核对/);
});

test('credential can rotate before workspace refresh: same conversation and turn IDs never display wrong-project text or cache it', async () => {
  const { details, calls, requests, state } = setup();
  const mountedWorkspace = state.workspace;
  const view = details({ id: 'turn' });
  view.toggle(true);
  // A new credential routed this exact request to another owner, but until
  // workspace refresh all the local selection and cache identities still match.
  assert.equal(state.workspace, mountedWorkspace);
  const other = { ...web('https://wrong-owner.example.org/'), text: 'FOREIGN EXCERPT' };
  requests[0](result([other], 'owner-b'));
  await flush();
  assert.doesNotMatch(JSON.stringify(view.children[1]), /FOREIGN EXCERPT|wrong-owner/);
  assert.match(view.children[1].children[0].text, /无法核对/);
  assert.equal(state.readSources.get('turn').value.readSources, undefined);
  view.toggle(false);
  view.toggle(true);
  const { projectId, ...noProject } = result([other]);
  requests[1](noProject);
  await flush();
  assert.match(view.children[1].children[0].text, /无法核对/);
  assert.equal(state.readSources.get('turn').value.readSources, undefined);
  view.toggle(false);
  view.toggle(true);
  requests[2](result([web()]));
  await flush();
  assert.equal(calls.length, 3);
  assert.equal(view.children[1].children[0].children[1].href, 'https://example.org/a');
});

test('PDF pages are grouped and link to the cited physical page without changing web labels', async () => {
  const { details, calls, requests } = setup();
  const view = details({ id: 'turn' });
  view.toggle(true);
  const pdf = {
    ...web('https://example.org/source.pdf'),
    kind: 'web-pdf-original-page',
    cited: true
  };
  requests[0](result([web(), pdf, { ...pdf, page: 3, cited: false }]));
  await flush();
  const [webExcerpt, pdfGroup] = view.children[1].children;
  assert.equal(webExcerpt.children[0].text, 'example.org · 原文摘录 2/3');
  assert.equal(pdfGroup.cls, 'linked-pdf-records');
  const [heading, cited, uncited] = pdfGroup.children;
  assert.equal(heading.text, '公开 PDF 原文页');
  assert.equal(cited.children[0].text, 'example.org · PDF 物理页 2/3 · 已引用');
  assert.equal(cited.children[1].href, 'https://example.org/source.pdf#page=2');
  assert.equal(uncited.children[0].text, 'example.org · PDF 物理页 3/3 · 已读，未引用');
  assert.equal(uncited.children[1].href, 'https://example.org/source.pdf#page=3');
  assert.equal(calls.length, 1);
});

test('queried public PDF preserves exact menu selector, and signed or general URLs stay hidden', async () => {
  const url =
    'https://www.cnindex.com.cn/zh_information/notices_news/2026/202611/P020261106683336733126.pdf?act_menu=2';
  const { details, requests } = setup();
  const view = details({ id: 'turn' });
  view.toggle(true);
  const row = { ...web(url), kind: 'web-pdf-original-page', page: 1, cited: true };
  requests[0](
    result([
      web(url),
      row,
      { ...row, url: url + '&token=synthetic' },
      { ...row, url: url.replace('www.cnindex.com.cn', 'example.org') }
    ])
  );
  await flush();
  const [group] = view.children[1].children;
  assert.equal(view.children[1].children.length, 1);
  assert.equal(group.children.length, 2);
  assert.equal(group.children[1].children[1].href, url + '#page=1');
});

test('inline references bind only to verified same-message PDF results and preserve exact physical page', async () => {
  const { details, requests } = setup();
  const span = () => ({
    textContent: '',
    replaceChildren(node) {
      this.link = node;
    }
  });
  const good = span(),
    bad = span(),
    webSpan = span(),
    ref = 'web-pdf-page:sha256:' + 'a'.repeat(64),
    webRef = 'WEB:' + 'c'.repeat(64) + ':2';
  const url =
    'https://www.cnindex.com.cn/zh_information/notices_news/2026/202611/P020261106683336733126.pdf?act_menu=2';
  details({ id: 'turn' }, [
    [good, 'PDF:' + ref, 1],
    [bad, 'PDF:wrong', 2],
    [webSpan, webRef, 3]
  ]);
  assert.equal(good.textContent, '［核对中］');
  requests[0](
    result([
      { ...web(url), id: ref, kind: 'web-pdf-original-page', page: 1, cited: true },
      { ...web(url), id: 'wrong', kind: 'web-pdf-original-page', page: 1, cited: false },
      { ...web(), citationRef: webRef, cited: true }
    ])
  );
  await flush();
  assert.equal(good.link.href, url + '#page=1');
  assert.equal(webSpan.link.href, 'https://example.org/a');
  assert.equal(bad.link, undefined);
  assert.equal(bad.textContent, '［来源未能核对］');
});

test('inline PDF cell includes its original physical page plus row, column and unit', async () => {
  const { details, requests } = setup();
  const cell = { caption: 'Performance (%)', rowLabel: 'NAV', header: '2026', unit: '%' };
  const ref = 'web-pdf-cell:sha256:' + 'e'.repeat(64);
  const span = {
    textContent: '',
    replaceChildren(node) {
      this.link = node;
    }
  };
  const view = details({ id: 'turn' }, [[span, 'PDF:' + ref, 1]]);
  view.toggle(true);
  requests[0](
    result([
      {
        ...web('https://issuer.example/report.pdf'),
        kind: 'web-pdf-original-cell@1',
        id: ref,
        cited: true,
        page: 2,
        cell,
        text: '0.40'
      }
    ])
  );
  await flush();
  assert.equal(span.link.href, 'https://issuer.example/report.pdf#page=2');
  assert.equal(span.link.title, '原 PDF 第 2 页 · NAV · 2026 · %');
  assert.equal(
    view.children[1].children[0].children[1].children[2].text,
    'Performance (%) · NAV · 2026 · %'
  );
});
