// Optional real Chromium smoke. Uses only a loopback fixture and existing browser tooling.
// Pass a clean extracted release directory to try the same real export from both trees.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const { GUI_OWNER_PREVIEW_PUPPETEER, GUI_OWNER_PREVIEW_CHROMIUM } = process.env;
if (!GUI_OWNER_PREVIEW_PUPPETEER || !GUI_OWNER_PREVIEW_CHROMIUM)
  throw new Error('Set GUI_OWNER_PREVIEW_PUPPETEER and GUI_OWNER_PREVIEW_CHROMIUM');
const { launch } = await import(GUI_OWNER_PREVIEW_PUPPETEER);
const sourceRoot = await realpath(process.cwd());
const archive = process.argv[2] ? await realpath(process.argv[2]) : null;
if (archive) {
  assert.equal(existsSync(join(archive, 'src')), false, 'archive must have no source checkout');
  assert.equal(
    existsSync(join(archive, 'node_modules', 'typescript')),
    false,
    'archive must have no compiler'
  );
  assert.equal(existsSync(join(archive, 'dist', 'src', 'gui', 'brand-mark.mts')), false);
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
const scratch = await mkdtemp(join(sourceRoot, '.browser-brand-mark-'));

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

async function exercise(browser, root, packaged) {
  const label = packaged ? 'archive' : 'source';
  const sources = join(root, packaged ? 'dist/src' : 'src');
  const downloads = join(scratch, label, 'downloads');
  await mkdir(downloads, { recursive: true });
  const earlierGenerated = await readFile(join(sources, 'gui', 'brand-mark.mjs'));
  const { startLocalGui } = await import(pathToFileURL(join(sources, 'gui-server.mjs')));
  const gui = await startLocalGui({
    projectDir: join(scratch, label, 'workspace'),
    env: { PATH: process.env.PATH, HOME: join(scratch, label), LANG: 'C' }
  });
  let page;
  try {
    const getAsset = await fetch(gui.origin + '/brand-mark.mjs');
    assert.equal(getAsset.status, 200);
    assert.equal(getAsset.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(getAsset.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await getAsset.arrayBuffer()), earlierGenerated);
    const typeSource = await fetch(gui.origin + '/brand-mark.mts');
    assert.equal(typeSource.status, 404, 'do not serve raw TS on this listener');
    await typeSource.arrayBuffer();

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
    await boot;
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
    const exports = await page.evaluate(async () =>
      Object.keys(await import('/brand-mark.mjs')).sort()
    );
    assert.deepEqual(exports, ['brandPaths', 'brandViewBox', 'drawBrandMark']);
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
      brandMime: getAsset.headers.get('content-type'),
      typedUrl: typeSource.status,
      pageErrors: errors.length,
      consoleErrors: realErrors.length,
      externalRequests: external.length,
      pngBytes: png.length,
      sha256: createHash('sha256').update(png).digest('hex'),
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
  const checkout = await exercise(browser, sourceRoot, false);
  const packaged = archive ? await exercise(browser, resolve(archive), true) : null;
  if (packaged)
    assert.equal(
      packaged.sha256,
      checkout.sha256,
      'both real browser downloads must match byte-for-byte'
    );
  console.log(JSON.stringify({ chromium: await browser.version(), checkout, packaged }));
} finally {
  await browser?.close();
  await rm(scratch, { recursive: true, force: true });
}
