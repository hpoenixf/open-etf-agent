import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { readBrowserAsset } from '../src/gui-host/browser-assets.mts';

test(
  'saved research scrolls past a full list to the original citations on phone and desktop',
  { skip: !process.env.GUI_PDF_PLAYWRIGHT, timeout: 30_000 },
  async (t) => {
    const { chromium } = await import(process.env.GUI_PDF_PLAYWRIGHT);
    const browser = await chromium.launch({
      executablePath: process.env.GUI_PDF_CHROMIUM || '/usr/bin/chromium',
      headless: true
    });
    t.after(() => browser.close());
    const origin = 'https://saved-research.example.test';
    const sha256 = 'a'.repeat(64);
    const items = Array.from({ length: 12 }, (_, index) => {
      const ref = 'report-' + index + '~' + sha256;
      return {
        ref,
        href: '/saved-research#' + ref,
        title: '研究报告 ' + index,
        savedAt: '2026-01-01T00:00:00Z'
      };
    });
    const detail = {
      title: items.at(-1).title,
      report: { text: 'A long saved paragraph.\n\n'.repeat(60), sha256, revisionId: 'r1' },
      citations: [{ id: 's1', sha256, excerpt: 'Original evidence' }]
    };
    for (const width of [390, 1280]) {
      const page = await browser.newPage({
        viewport: { width, height: 680 },
        isMobile: width === 390
      });
      page.setDefaultTimeout(5000);
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        const path = url.pathname;
        if (path === '/api/saved-research')
          return route.fulfill({ json: { items, nextCursor: null } });
        if (path === '/api/saved-research/' + items.at(-1).ref)
          return route.fulfill({ json: detail });
        if (path.endsWith('.mjs'))
          return route.fulfill({
            contentType: 'text/javascript',
            body: await readBrowserAsset(path.slice(1))
          });
        if (!['/saved-research', '/gui.css', '/saved-research.css'].includes(path))
          return route.abort();
        const file = path === '/saved-research' ? 'saved-research.html' : path.slice(1);
        return route.fulfill({
          contentType: file.endsWith('.html') ? 'text/html' : 'text/css',
          body: await readFile(new URL('../src/gui/' + file, import.meta.url))
        });
      });
      await page.goto(origin + '/saved-research');
      // A locator click auto-scrolls; use actual wheel input and verify reachability first.
      async function scrollToEnd(selector) {
        const target = page.locator(selector);
        await target.waitFor();
        assert.ok((await target.boundingBox()).y > page.viewportSize().height);
        await page.mouse.wheel(0, 10000);
        await page.waitForFunction((selector) => {
          const { top, bottom } = document.querySelector(selector).getBoundingClientRect();
          return top >= 0 && bottom <= innerHeight;
        }, selector);
        return target;
      }
      const last = await scrollToEnd('#saved-items li:last-child a');
      await last.click();
      const integrity = await scrollToEnd('#saved-integrity summary');
      assert.ok((await page.locator('#saved-citation-items').boundingBox()).y >= 0);
      await integrity.click();
      assert.ok((await page.locator('#saved-hash').innerText()).includes(sha256));
      await page.close();
    }
  }
);
