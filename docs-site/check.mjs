import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copy, navOrder, slugs } from './content.mjs';
import { checkedIvvDisclosure, ivvEvidenceId, ivvRoute } from './ivv-disclosure.mjs';

const root = fileURLToPath(new URL('public/', import.meta.url));
const build = fileURLToPath(new URL('build.mjs', import.meta.url));
execFileSync(process.execPath, [build, '--check'], { stdio: 'inherit' });
const base = 'https://hpoenixf.com/fundlix/';
const zh = 'zh-CN/';
const files = ['assets/fundlix-logo.svg', 'assets/xiaoling.png', 'docs.css', 'sitemap.xml', 'overview.txt', zh + 'overview.txt'];
const pages = slugs.flatMap((slug) => [slug, zh + slug]);
const expectedFiles = [...files, ...pages.map((p) => p + 'index.html')].sort();
function actualFiles(path = '') {
  return readdirSync(resolve(root, path), { withFileTypes: true }).flatMap((entry) => {
    const name = path + entry.name;
    if (entry.isDirectory()) return actualFiles(name + '/');
    assert.ok(entry.isFile(), 'nonregular output: ' + name);
    return [name];
  });
}
assert.deepEqual(actualFiles().sort(), expectedFiles, 'Public allowlist drift');
const docs = new Map(
  pages.map((page) => [page, readFileSync(resolve(root, page, 'index.html'), 'utf8')])
);
const titleSet = new Set();
const descriptionSet = new Set();
for (const [page, html] of docs) {
  const chinese = page.startsWith(zh);
  const route = chinese ? page.slice(zh.length) : page;
  const locale = chinese ? copy.zh.language : copy.en.language;
  const peer = chinese ? route : zh + route;
  const label = base + page;
  assert.ok(html.includes('<html lang="' + locale + '"'), label);
  assert.equal((html.match(/<h1>/g) ?? []).length, 1, label);
  const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
  const description = html.match(/name="description" content="([^"]+)"/)?.[1];
  assert.ok(title && !titleSet.has(title), 'distinct title: ' + label);
  assert.ok(description && !descriptionSet.has(description), 'distinct description: ' + label);
  titleSet.add(title);
  descriptionSet.add(description);
  assert.equal((html.match(/<link rel="canonical" /g) ?? []).length, 1, label);
  assert.equal(
    (html.match(/<link rel="alternate" hreflang="(?:en|zh-CN|x-default)"/g) ?? []).length,
    3,
    label
  );
  assert.equal((html.match(/aria-current="page"/g) ?? []).length, 1, label);
  const navs = [...html.matchAll(/<nav class="nav"[^>]*>([\s\S]*?)<\/nav>/g)];
  assert.equal(navs.length, 1, label + ' primary navigation');
  const tabs = [...navs[0][1].matchAll(/<a\s+([^>]+)>/g)].map(([, attributes]) => {
    const href = attributes.match(/\bhref="([^"]+)"/)?.[1];
    assert.ok(href, label + ' product tab destination');
    const destination = new URL(href, label).href;
    assert.equal(
      /\baria-current="page"/.test(attributes),
      destination === label,
      label + ' current product tab: ' + destination
    );
    return destination;
  });
  const expectedTabs = navOrder.map((index) => base + (chinese ? zh : '') + slugs[index]);
  assert.deepEqual(tabs, expectedTabs, label + ' product destinations and order');
  assert.ok(html.includes('<link rel="canonical" href="' + label + '">'), label);
  assert.ok(html.includes('hreflang="en" href="' + base + route + '"'), label);
  assert.ok(html.includes('hreflang="zh-CN" href="' + base + zh + route + '"'), label);
  assert.ok(html.includes('hreflang="x-default" href="' + base + route + '"'), label);
  assert.ok(html.includes('property="og:url" content="' + label + '"'), label);
  assert.ok(html.includes('property="og:image" content="' + base + 'assets/xiaoling.png"'), label);
  assert.ok(!html.includes('noindex'), label);
  if (route === '') {
    const overview = readFileSync(resolve(root, page, 'overview.txt'), 'utf8');
    const localized = chinese ? copy.zh : copy.en;
    assert.ok(html.includes('<a href="overview.txt">'), label + ' directs readers to plain text');
    assert.ok(html.includes('<link rel="alternate" type="text/plain" href="' + label + 'overview.txt">'), label);
    assert.ok(overview.startsWith('Fundlix · ' + localized.headings[0][0] + '\n'), label + ' text title');
    assert.ok(overview.includes('\n' + localized.headings[0][1] + '\n'), label + ' text description');
    assert.ok(overview.includes('\n' + localized.demoLine + '\n' + localized.limits + '\n'), label + ' text limits');
    for (const slug of ['try/', 'data/', 'eval/', 'suite/', 'roadmap/'])
      assert.ok(overview.includes(label + slug + '\n'), label + ' text links: ' + slug);
    assert.ok(!/<\/?[a-z]/i.test(overview), label + ' overview is plain text');
    const images = [...html.matchAll(/<img\s+([^>]+)>/g)];
    const mascot = images.filter(([, attributes]) => {
      const src = attributes.match(/(?:^|\s)src="([^"]+)"/)?.[1];
      return src && new URL(src, label).href === base + 'assets/xiaoling.png';
    });
    assert.equal(mascot.length, 1, label + ' mascot image');
    const alt = mascot[0][1].match(/(?:^|\s)alt="([^"]*)"/)?.[1];
    const expected = (chinese ? copy.zh.mascot : copy.en.mascot).replace(
      /[&<>"']/g,
      (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
    );
    assert.ok(alt?.trim(), label + ' mascot alt is empty or missing');
    assert.equal(alt, expected, label + ' localized mascot alt');
  }
  let hasPeer = false;
  for (const match of html.matchAll(/\bhref="([^"]+)"/g)) {
    const href = match[1];
    if (/^https?:\/\//.test(href) && !href.startsWith(base)) continue;
    const next = new URL(href, label);
    assert.ok(next.href.startsWith(base), href + ' left deployment mount');
    const target = next.pathname.slice('/fundlix/'.length);
    const file = target + (target.endsWith('/') || target === '' ? 'index.html' : '');
    assert.ok(lstatSync(resolve(root, file)).isFile(), page + ' -> ' + href);
    if (next.hash)
      assert.ok(
        docs.get(target)?.includes('id="' + decodeURIComponent(next.hash.slice(1)) + '"'),
        page + ' -> ' + href
      );
    if (target === peer && !/^https?:\/\//.test(href)) hasPeer = true;
  }
  assert.ok(hasPeer, label + ' has a relative language switch');
  if (route === '' || route === 'try/') {
    for (const id of ['try', 'verify', 'operate', 'limits'])
      assert.ok(html.includes('id="' + id + '"'), label);
  }
}

for (const prefix of ['', zh]) {
  const hasLink = (html, page, exact) =>
    [...html.matchAll(/\bhref="([^"]+)"/g)].some(([, href]) => new URL(href, base + page).href === exact);
  const data = docs.get(prefix + 'data/');
  for (const fragment of ['npm install --save-exact @fundlix/data@1.3.0', 'https://www.npmjs.com/package/@fundlix/data', 'https://github.com/hpoenixf/fundlix-data', 'npx fundlix-data --example', '--source rows.json --from', 'boc-usd-cad --on', 'check-eur-usd --on', 'id="custom-source"'])
    assert.ok(data.includes(fragment), prefix + ' data page: ' + fragment);
  assert.doesNotMatch(data, /尚未发布到 npm|public release pending|fundlix-data-0\.1\.0\.tgz/);
  for (const route of ['', 'product/']) {
    const block = docs.get(prefix + route).match(/id="ecosystem">([\s\S]*?)<\/section>/)?.[1];
    assert.ok(block);
    for (const slug of ['data/', 'product/', 'eval/', 'suite/'])
      assert.ok(hasLink(block, prefix + route, base + prefix + slug + (slug === 'product/' ? '#capabilities' : '')), prefix + route + ' project link ' + slug);
  }
  const evalPage = prefix + 'eval/';
  const productPage = prefix + 'product/';
  const suitePage = prefix + 'suite/';
  const evalHtml = docs.get(evalPage);
  const productHtml = docs.get(productPage);
  const suiteHtml = docs.get(suitePage);
  for (const fragment of ['npm install --save-exact @fundlix/eval@0.4.0', 'npx fundlix-eval pilot demo', 'npx fundlix-eval batch demo demo-cli-batch', 'href="https://www.npmjs.com/package/@fundlix/eval"'])
    assert.ok(evalHtml.includes(fragment), evalPage + ' missing ' + fragment);
  const suiteRoot = 'https://github.com/hpoenixf/agent-engineering-suite';
  for (const id of ['quick-demo', 'module-guide', 'suite-roadmap', 'suite-commands', 'release-example'])
    assert.equal(suiteHtml.split('id="' + id + '"').length - 1, 1, suitePage + ' unique ' + id);
  for (const name of ['architecture', 'grilling', 'spec-flow', 'history', 'code-review', 'roadmap', 'maturity', 'workflow', 'docs-maintenance'])
    assert.ok(hasLink(suiteHtml, suitePage, suiteRoot + '/blob/main/skills/aes-' + name + '/SKILL.md'), name);
  assert.ok(hasLink(suiteHtml, suitePage, suiteRoot + '/issues/3'));
  assert.ok(hasLink(productHtml, productPage, base + suitePage + '#suite-commands'));
  assert.ok(hasLink(docs.get(prefix + 'roadmap/'), prefix + 'roadmap/', base + suitePage + '#suite-roadmap'));
  for (const command of ['work', 'release', 'incident', 'recovery'])
    assert.ok(suiteHtml.includes('>' + command + '</span>'), suitePage + ' ' + command);
  for (const directory of ['work-overlap', 'release-evidence', 'ops', 'contribution-availability', 'review-wait'])
    assert.ok(hasLink(suiteHtml, suitePage, suiteRoot + '/tree/main/examples/' + directory));
  for (const expected of ['fundlix-1.4.4.json', 'report-42', 'retryAuthorized', 'different-revision', 'not-observed'])
    assert.ok(suiteHtml.includes(expected), suitePage + ' missing ' + expected);
  assert.ok(suiteHtml.includes('evidence lint') && suiteHtml.includes('1.1') && suiteHtml.includes('structuralOnly'));
  assert.ok(data.includes('fundlix-data/issues/7') && data.includes('fundlix-data/blob/v1.3.0/RELEASE.md'));
  assert.ok(evalHtml.includes('npx fundlix-eval</code>'));
  assert.ok(evalHtml.includes('fundlix-eval/blob/v0.4.0/docs/cli' + (prefix ? '.zh-CN' : '') + '.md#'));
  assert.ok(evalHtml.includes('npm run demo:batch'), evalPage + ' runnable offline sample');
  assert.ok(evalHtml.includes('result.md') && evalHtml.includes('result.json'), evalPage + ' what to open');
  assert.ok(evalHtml.includes('href="https://github.com/hpoenixf/fundlix-eval"'), evalPage + ' public Eval');
  for (const id of ['offline-demo', 'real-runs', 'not-live', 'companions'])
    assert.ok(evalHtml.includes('id="' + id + '"'), evalPage + ' status boundary: ' + id);
  assert.ok(
    hasLink(evalHtml, evalPage, base + suitePage),
    evalPage + ' links to the Suite example in its own language'
  );
  assert.ok(
    hasLink(productHtml, productPage, base + evalPage),
    productPage + ' links back to the matching Eval'
  );
  assert.ok(productHtml.includes('id="developer-suite"'), productPage + ' Suite entry');
  assert.ok(
    hasLink(productHtml, productPage, base + suitePage) &&
      hasLink(docs.get(prefix), prefix, base + suitePage) &&
      hasLink(suiteHtml, suitePage, base + evalPage),
    suitePage + ' discoverable from home and product; links to Eval in its own language'
  );
  assert.ok(
    suiteHtml.includes('node bin/agent-engineering-suite.mjs demo') &&
      suiteHtml.includes('href="https://github.com/hpoenixf/agent-engineering-suite"') &&
      suiteHtml.includes('href="https://github.com/hpoenixf/agent-engineering-suite/blob/main/docs/npm-preview.md"'),
    suitePage + ' runnable source demo, public repo and local package preview guide'
  );
  assert.ok(!/\bnpx\s+(?:-y\s+)?agent-engineering-suite\b/.test(suiteHtml), suitePage);
}

const publicIvv = checkedIvvDisclosure();
for (const [home, trial, readme] of [
  ['', 'try/', 'README.md'],
  ['zh-CN/', 'zh-CN/try/', 'README.zh-CN.md']
]) {
  const homeHtml = docs.get(home);
  const trialHtml = docs.get(trial);
  assert.ok(
    [...homeHtml.matchAll(/href="([^"]+)"/g)].some(
      ([, href]) => new URL(href, base + home).href === base + trial + '#' + ivvRoute
    ),
    home + ' links to IVV demo'
  );
  assert.ok(
    readFileSync(new URL('../' + readme, import.meta.url), 'utf8').includes(
      base + trial + '#' + ivvRoute
    ),
    readme + ' links to IVV demo'
  );
  assert.ok(trialHtml.includes('href="#' + ivvEvidenceId + '"'), trial + ' fee links to exact row');
  const exactRow = trialHtml.match(
    new RegExp('<tr id="' + ivvEvidenceId + '" tabindex="-1">([^]*?)</tr>')
  )?.[1];
  assert.ok(exactRow?.includes('<td>0.03%</td>'), trial + ' original total amount');
  assert.ok(
    exactRow?.includes('Total Annual Fund Operating Expenses'),
    trial + ' original line label'
  );
  assert.ok(!exactRow?.includes('Management Fee'), trial + ' target is not management fee');
  assert.ok(
    trialHtml.includes(
      publicIvv.sourceUrl + '#:~:text=Total%20Annual%20Fund%20Operating%20Expenses'
    )
  );
  assert.ok(trialHtml.includes(publicIvv.excerptSha256), trial + ' same frozen excerpt');
  assert.ok(!trialHtml.includes('<td>0.07%</td>'), trial + ' synthetic fee must not be published');
}
const sitemap = readFileSync(resolve(root, 'sitemap.xml'), 'utf8');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
assert.deepEqual(locs.sort(), pages.map((page) => base + page).sort());
for (const loc of sitemap.matchAll(/<url>(.*?)<\/url>/g)) {
  const slug = loc[1]
    .match(/<loc>([^<]+)<\/loc>/)[1]
    .slice(base.length)
    .replace(/^zh-CN\//, '');
  assert.ok(loc[1].includes('hreflang="en" href="' + base + slug + '"'));
  assert.ok(loc[1].includes('hreflang="zh-CN" href="' + base + zh + slug + '"'));
  assert.ok(loc[1].includes('hreflang="x-default" href="' + base + slug + '"'));
}
const brandRoot = fileURLToPath(new URL('../docs/assets/brand/', import.meta.url));
function readApprovedAsset(name) {
  const output = readFileSync(resolve(root, 'assets', name));
  const approved = readFileSync(resolve(brandRoot, name));
  assert.ok(output.equals(approved), 'Public asset differs from approved source: ' + name);
  return output;
}
const png = readApprovedAsset('xiaoling.png');
assert.equal(png.readUInt32BE(16), 1254);
assert.equal(png.readUInt32BE(20), 1254);
assert.match(
  readApprovedAsset('fundlix-logo.svg').toString('utf8'),
  /<title[^>]*>Fundlix<\/title>/
);
console.log(
  pages.length + ' canonical pages, ' + expectedFiles.length +
    ' allowlisted files, reciprocal locales, plain-text overviews, nested links, Data, Eval and Suite, legacy anchors, sitemap and assets verified'
);
