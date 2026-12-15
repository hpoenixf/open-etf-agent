import assert from 'node:assert/strict';
import test from 'node:test';
import { dailyHttpPostgres, dailyHttpWorkspace } from './fixtures/daily-http-workspace.mjs';
import {
  env,
  liveConfig,
  originalTaskList,
  register
} from './fixtures/research-material-workspace.mjs';

test(
  'owner browser previews and freezes without sending, then shows a retired selection after reload',
  { ...dailyHttpPostgres, skip: dailyHttpPostgres.skip || !process.env.GUI_PDF_PLAYWRIGHT },
  async (t) => {
    const workspace = await dailyHttpWorkspace(t, {
      liveConfig,
      env,
      postgres: true,
      prefix: 'material-browser'
    });
    const host = await workspace.launch();
    const { store } = await register(workspace, host, {
      pdf: 'source-pdf',
      csv: 'source-csv',
      stale: 'stale-text'
    });
    const { chromium } = await import(process.env.GUI_PDF_PLAYWRIGHT);
    const browser = await chromium.launch({
      executablePath: process.env.GUI_PDF_CHROMIUM || '/usr/bin/chromium',
      headless: true
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    const browserErrors = [];
    page.on('pageerror', (error) => browserErrors.push(error.message));
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === host.origin ? route.continue() : route.abort()
    );
    const waitForStatus = (value) =>
      page.waitForFunction(
        (text) => document.querySelector('#material-status').textContent.includes(text),
        value
      );
    await page.goto(host.origin);
    await page.getByText('本次研究资料', { exact: true }).click();
    await page.locator('#material-pdf').selectOption('source-pdf:1');
    await page.locator('#material-text').selectOption('source-csv:1');
    assert.equal(await page.locator('#send').isDisabled(), true);
    await page.locator('#material-preview').click();
    await waitForStatus('两份资料已核对');
    assert.match(await page.locator('#material-evidence').innerText(), /<tag>/);
    assert.equal(await page.locator('#material-evidence tag').count(), 0);
    await page.locator('#material-freeze').click();
    await waitForStatus('已冻结；尚未提交研究');
    assert.deepEqual(await originalTaskList(workspace), []);
    await page.reload();
    await waitForStatus('已冻结；尚未提交研究');
    await page.locator('#question').fill('Compare both synthetic documents.');
    const consent = page.waitForEvent('dialog');
    const sending = page.locator('#send').click();
    const dialog = await consent;
    assert.match(dialog.message(), /已冻结的 PDF 和文本摘录/);
    await dialog.dismiss();
    await sending;
    assert.deepEqual(await originalTaskList(workspace), []);
    await store.remove({ id: 'source-csv', expectedRevision: 1 });
    await page.reload();
    await waitForStatus('冻结资料已不可用于新研究');
    assert.match(await page.locator('#material-evidence').innerText(), /已移除/);
    assert.equal(await page.locator('#send').isDisabled(), true);
    assert.deepEqual(browserErrors, []);
    assert.deepEqual(await originalTaskList(workspace), []);
  }
);
