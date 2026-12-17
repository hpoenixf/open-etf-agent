import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('public/', import.meta.url));
const en = 'index.html';
const zh = 'zh-CN/index.html';
const host = 'https://docs-verification.invalid';
const mount = '/fundlix/';
const anchors = ['try', 'verify', 'operate', 'limits'];
const commands = ['docker compose up --build --wait', 'npm run agent -- --case document-compare'];
const html = Object.fromEntries([en, zh].map((file) => [file, readFileSync(resolve(root, file), 'utf8')]));
for (const [page, content] of Object.entries(html)) {
  const locale = page === en ? 'en' : 'zh-CN';
  const peer = page === en ? zh : en;
  const publicPath = mount + page.replace(/index\.html$/, '');
  assert.ok(content.includes('<html lang="' + locale + '"'));
  assert.ok(content.includes('name="viewport"'), page + ' responsive viewport');
  assert.match(content, /<main>/);
  assert.equal([...content.matchAll(/<h1[ >]/g)].length, 1);
  const ids = [...content.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(ids, anchors);
  for (const command of commands) assert.ok(content.includes(command));
  assert.ok(content.includes('git clone --branch main https://github.com/hpoenixf/fundlix.git'));
  const stable = page === en ? 'README at that tag' : '该标签下的 README';
  assert.ok(content.includes(stable), page + ' distinguishes source from a stable tag');
  const relative = [...content.matchAll(/\bhref="([^"]+)"/g)].map((match) => match[1])
    .filter((url) => !/^https?:/.test(url));
  let peerLinked = false;
  for (const href of relative) {
    const url = new URL(href, host + publicPath);
    assert.equal(url.origin, host, href);
    assert.ok(url.pathname.startsWith(mount), href + ' escapes nested mount');
    const target = url.pathname.slice(mount.length) + (url.pathname.endsWith('/') ? 'index.html' : '');
    assert.ok(existsSync(resolve(root, target)), href + ' target exists');
    if (url.hash) assert.ok(html[target]?.includes('id="' + url.hash.slice(1) + '"'), href);
    if (target === peer) peerLinked = true;
  }
  assert.ok(peerLinked, page + ' language switch');
  assert.ok(relative.some((href) => href.endsWith('docs.css')), page + ' style uses a relative URL');
  assert.ok(!content.includes('<script'), page + ' preview runs without scripts');
  assert.ok(!content.includes('>=26') && !content.includes('24.24'), page + ' links to current supported Node range');
  console.log(page + ': locale, nested route, relative links, prerequisites and commands verified');
}
