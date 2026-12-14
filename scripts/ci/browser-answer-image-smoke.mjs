// Optional real Chromium smoke. Uses only a loopback fixture and existing browser tooling.
// Pass a clean extracted release directory to try the same real export from both trees.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const authoringAssets = ['brand-mark', 'answer-image', 'markdown'];

const { GUI_OWNER_PREVIEW_PUPPETEER, GUI_OWNER_PREVIEW_CHROMIUM } = process.env;
if (!GUI_OWNER_PREVIEW_PUPPETEER || !GUI_OWNER_PREVIEW_CHROMIUM)
  throw new Error('Set GUI_OWNER_PREVIEW_PUPPETEER and GUI_OWNER_PREVIEW_CHROMIUM');
const { launch } = await import(GUI_OWNER_PREVIEW_PUPPETEER);
const sourceRoot = await realpath(process.cwd());
const archive = process.argv[2] ? await realpath(process.argv[2]) : null;
const stable = process.argv[3] ? await realpath(process.argv[3]) : null;
if (archive) {
  assert.equal(existsSync(join(archive, 'src')), false, 'archive must have no source checkout');
  assert.equal(
    existsSync(join(archive, 'node_modules', 'typescript')),
    false,
    'archive must have no compiler'
  );
  for (const name of authoringAssets)
    assert.equal(existsSync(join(archive, 'dist', 'src', 'gui', name + '.mts')), false);
}
const requiredModules = [
  '/answer-image.mjs',
  '/brand-mark.mjs',
  '/financial-chart-view.mjs',
  '/gui.mjs',
  '/markdown.mjs',
  '/owner-memory.mjs',
  '/public-pdf-navigation.mjs',
  '/schedule-management-page.mjs'
];
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const scratch = await mkdtemp(join(sourceRoot, '.browser-answer-image-'));

async function readDownload(directory) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const downloads = (await readdir(directory)).filter((name) => name.endsWith('.png'));
    if (downloads.length) {
      assert.equal(downloads.length, 1);
      assert.match(downloads[0], /^etf-answer-[A-Za-z0-9_-]+\.png$/);
      return readFile(join(directory, downloads[0]));
    }
    await delay(40);
  }
  assert.fail('Clicking Export Image did not download a PNG');
}

async function exercise(browser, root, label, packaged = false) {
  const sources = join(root, packaged ? 'dist/src' : 'src');
  const browserAssets = join(root, 'dist', 'browser');
  const downloads = join(scratch, label, 'downloads');
  await mkdir(downloads, { recursive: true });
  const { startLocalGui } = await import(pathToFileURL(join(sources, 'gui-host/server.mts')));
  const gui = await startLocalGui({
    projectDir: join(scratch, label, 'workspace'),
    env: { PATH: process.env.PATH, HOME: join(scratch, label), LANG: 'C' }
  });
  let page;
  try {
    const typedUrls = {};
    for (const name of authoringAssets) {
      const fileBytes = await readFile(join(browserAssets, name + '.mjs'));
      const asset = await fetch(gui.origin + '/' + name + '.mjs');
      assert.equal(asset.status, 200);
      assert.equal(asset.headers.get('content-type'), 'text/javascript; charset=utf-8');
      assert.equal(asset.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await asset.arrayBuffer()), fileBytes);
      const typeSource = await fetch(gui.origin + '/' + name + '.mts');
      assert.equal(typeSource.status, 404, 'do not serve raw TS on this listener');
      await typeSource.arrayBuffer();
      typedUrls[name] = typeSource.status;
    }

    page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.setViewport({ width: 1440, height: 900 });
    const cdp = await page.createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    const errors = [],
      consoleErrors = [],
      external = [],
      resources = new Map();
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error')
        consoleErrors.push({ text: message.text(), location: message.location().url });
    });
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (url.origin === gui.origin)
        resources.set(url.pathname, {
          status: response.status(),
          type: response.headers()['content-type']
        });
    });
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.origin === gui.origin || url.protocol === 'blob:' || url.protocol === 'data:')
        void request.continue();
      else {
        external.push(request.url());
        void request.abort();
      }
    });
    const boot = page.waitForResponse((r) => r.url() === gui.origin + '/api/workspace' && r.ok());
    await page.goto(gui.origin, { waitUntil: 'networkidle0' });
    assert.equal((await (await boot).json()).mode, 'offline-demo');
    await page.type('#question', 'Synthetic fee comparison for browser image verification.');
    await page.click('#send');
    const action = await page.waitForFunction(() =>
      [...document.querySelectorAll('#transcript button')].find(
        (button) => button.textContent.trim() === '导出图片' && !button.disabled
      )
    );
    const button = action.asElement();
    assert.ok(button, 'the actual answer exposes Export Image');
    await button.click();
    const png = await readDownload(downloads);
    assert.ok(png.subarray(0, 8).equals(pngSignature), 'download must be a real PNG');
    await page.waitForFunction(() => document.body.textContent.includes('已导出回答图片'));
    const decoded = await page.evaluate(async (encoded) => {
      const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, image.height - 60, image.width, 60).data;
      let brandPixels = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if (
          pixels[i] === 23 &&
          pixels[i + 1] === 58 &&
          pixels[i + 2] === 51 &&
          pixels[i + 3] === 255
        )
          brandPixels++;
      return { width: image.width, height: image.height, brandPixels };
    }, png.toString('base64'));
    assert.ok(decoded.brandPixels > 100, 'the actual image footer must contain the branded fill');
    assert.equal(decoded.width, png.readUInt32BE(16));
    assert.equal(decoded.height, png.readUInt32BE(20));
    const exports = await page.evaluate(async () => ({
      brand: Object.keys(await import('/brand-mark.mjs')).sort(),
      answer: Object.keys(await import('/answer-image.mjs')).sort()
    }));
    assert.deepEqual(exports.brand, ['brandPaths', 'brandViewBox', 'drawBrandMark']);
    assert.deepEqual(exports.answer, [
      'answerImageBlocks',
      'downloadAnswerImage',
      'wrapAnswerImageText'
    ]);

    const ticks = String.fromCharCode(96);
    const webRef = 'WEB:' + '1'.repeat(64) + ':10';
    const pdfRef = 'PDF:web-pdf-cell:sha256:' + 'a'.repeat(64);
    const hiddenRef = 'PDF:web-pdf-page:sha256:' + '2'.repeat(64);
    const markdown = [
      '# Heading one',
      'A **claim [[' + webRef + ']]**.',
      '4. A list starting at four',
      '- [x] Complete',
      '| Metric | Ref |\n| --- | --- |\n| A | [[' + pdfRef + ']] |',
      '> A quotation',
      ticks + '[[' + hiddenRef + ']]' + ticks,
      '[Ordinary source](https://example.invalid/filing "' + '[[' + hiddenRef + ']]' + '")'
    ].join('\n\n');
    const probe = await page.evaluate(async (input) => {
      const { markdownCitationRefs, renderMarkdown } = await import('/markdown.mjs');
      const seen = [];
      const result = renderMarkdown(document, input, (span, ref) => {
        span.textContent = 'Evidence';
        seen.push(ref);
      });
      const fallbackInput = '甲'.repeat(160_001);
      const fallback = renderMarkdown(document, fallbackInput);
      return {
        seen,
        refs: [...markdownCitationRefs(input)],
        html: result.outerHTML,
        orderedStart: result.querySelector('ol')?.start,
        tableTag: result.querySelector('table th')?.scope,
        safeLink: result.querySelector('a')?.rel,
        oversizePre:
          fallback.firstElementChild?.tagName === 'PRE' && fallback.textContent === fallbackInput
      };
    }, markdown);
    assert.deepEqual(probe.seen, [webRef, pdfRef]);
    assert.deepEqual(probe.refs, probe.seen);
    assert.equal(probe.orderedStart, 4);
    assert.equal(probe.tableTag, 'col');
    assert.equal(probe.safeLink, 'noopener noreferrer');
    assert.equal(probe.oversizePre, true);
    const serverMarkdown = await import(pathToFileURL(join(browserAssets, 'markdown.mjs')));
    assert.deepEqual([...serverMarkdown.markdownCitationRefs(markdown)], probe.refs);
    const markdownDomSha = createHash('sha256').update(probe.html).digest('hex');

    // Exercise the same real browser module with a trusted anchored chart and table. This is
    // a synthetic renderer fixture, separate from the genuine Workspace click above.
    const chartDownloads = join(scratch, label, 'chart-downloads');
    await mkdir(chartDownloads, { recursive: true });
    await cdp.send('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath: chartDownloads
    });
    const blockOrder = await page.evaluate(async () => {
      const { answerImageBlocks, downloadAnswerImage } = await import('/answer-image.mjs');
      const make = (tag, text) => {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        return node;
      };
      const chart = (color) => {
        const figure = make('figure');
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 640 320');
        const bar = document.createElementNS(ns, 'rect');
        for (const [key, value] of Object.entries({
          x: '50',
          y: '60',
          width: '120',
          height: '80',
          fill: color
        }))
          bar.setAttribute(key, value);
        svg.append(bar);
        figure.append(
          svg,
          make('figcaption', 'Figure 1 · Offline chart'),
          make('p', 'Captured data')
        );
        return figure;
      };
      const article = make('article');
      const anchor = make('section');
      anchor.className = 'answer-chart-inline';
      const trusted = chart('#e64171');
      const unrelated = chart('#17e7aa');
      anchor.append(trusted, unrelated);
      const table = make('table');
      const row = table.insertRow();
      row.append(make('th', 'Metric'), make('td', '1'));
      article.append(
        make('h2', 'Synthetic comparison'),
        make('p', 'Before 👩‍💻'),
        anchor,
        make('p', 'After'),
        table,
        make('pre', 'code\n\nend')
      );
      const data = answerImageBlocks([article], [trusted]);
      await downloadAnswerImage(document, [article], 'chromium-chart-fixture', [trusted]);
      return data.map(({ kind }) => kind);
    });
    assert.deepEqual(blockOrder, ['heading', 'paragraph', 'chart', 'paragraph', 'table', 'code']);
    const chartPng = await readDownload(chartDownloads);
    assert.ok(chartPng.subarray(0, 8).equals(pngSignature));
    const chartPixels = await page.evaluate(async (encoded) => {
      const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
      let trusted = 0;
      let unrelated = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (
          pixels[i] === 230 &&
          pixels[i + 1] === 65 &&
          pixels[i + 2] === 113 &&
          pixels[i + 3] === 255
        )
          trusted++;
        if (
          pixels[i] === 23 &&
          pixels[i + 1] === 231 &&
          pixels[i + 2] === 170 &&
          pixels[i + 3] === 255
        )
          unrelated++;
      }
      return { trusted, unrelated };
    }, chartPng.toString('base64'));
    assert.ok(chartPixels.trusted > 5000);
    assert.equal(chartPixels.unrelated, 0);
    for (const path of [...requiredModules, '/vendor/marked-16.4.2.mjs'])
      assert.deepEqual(
        resources.get(path),
        { status: 200, type: 'text/javascript; charset=utf-8' },
        path
      );
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    const realErrors = consoleErrors.filter(
      ({ location }) => location !== gui.origin + '/favicon.ico'
    );
    assert.deepEqual(realErrors, []);
    return {
      label,
      workspaceModules: requiredModules.length,
      typedUrls,
      markdownDomSha,
      markdownCitations: probe.refs.length,
      markdownOversizePreserved: probe.oversizePre,
      pageErrors: errors.length,
      consoleErrors: realErrors.length,
      externalRequests: external.length,
      pngBytes: png.length,
      sha256: createHash('sha256').update(png).digest('hex'),
      chartSha256: createHash('sha256').update(chartPng).digest('hex'),
      chartPixels,
      ...decoded
    };
  } finally {
    await page?.close();
    await gui.close();
  }
}

let browser;
try {
  browser = await launch({
    executablePath: GUI_OWNER_PREVIEW_CHROMIUM,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking']
  });
  const checkout = await exercise(browser, sourceRoot, 'source');
  const packaged = archive ? await exercise(browser, resolve(archive), 'archive', true) : null;
  const baseline = stable ? await exercise(browser, stable, 'stable') : null;
  for (const other of [packaged, baseline].filter(Boolean)) {
    assert.equal(other.sha256, checkout.sha256, 'click-driven PNGs must match byte-for-byte');
    assert.equal(other.chartSha256, checkout.chartSha256, 'chart PNGs must match byte-for-byte');
    assert.equal(
      other.markdownDomSha,
      checkout.markdownDomSha,
      'rendered Markdown DOM must match byte-for-byte'
    );
  }
  console.log(JSON.stringify({ chromium: await browser.version(), checkout, packaged, baseline }));
} finally {
  await browser?.close();
  await rm(scratch, { recursive: true, force: true });
}
