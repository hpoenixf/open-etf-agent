import test from 'node:test';
import assert from 'node:assert/strict';
import { launchOwnerWorkspacePreview } from '../scripts/acceptance/preview-owner-workspace.mjs';

test(
  'split owner workspace uses real routes and fits both phone and desktop screens',
  {
    skip: !process.env.GUI_OWNER_PREVIEW_PUPPETEER
  },
  async (t) => {
    const { launch } = await import(process.env.GUI_OWNER_PREVIEW_PUPPETEER);
    const app = await launchOwnerWorkspacePreview();
    t.after(() => app.close());
    const browser = await launch({
      executablePath: process.env.GUI_OWNER_PREVIEW_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    const page = await browser.newPage(),
      faults = [];
    page.on('pageerror', (err) => faults.push(err.message));
    page.setDefaultTimeout(5000);
    const visiblePrimary = (selector) =>
      page.$eval(selector, (node) => {
        const r = node.getBoundingClientRect();
        return (
          r.height >= 44 &&
          r.right <= window.innerWidth &&
          r.left >= 0 &&
          r.bottom < window.innerHeight
        );
      });
    const pick = async (key) => {
      if (await page.$eval('#history', (node) => node.hidden)) await page.click('#history-toggle');
      await page.click(key);
    };
    const waitText = (selector, text) =>
      page.waitForFunction(
        (target, needle) => document.querySelector(target)?.textContent.includes(needle),
        {},
        selector,
        text
      );
    assert.equal((await fetch(app.origin + '/api/workspace')).status, 403);
    for (const width of [390, 1440]) {
      await page.setViewport({ width, height: width === 390 ? 844 : 990, isMobile: width === 390 });
      await page.goto(app.origin + '/preview/sign-in');
      // The packaged recommendation shell may exist, but an unconfigured host
      // must not display it or mount the product API.
      const feed = await page.$('#home-recommendations');
      assert.ok(!feed || (await feed.evaluate((node) => node.hidden)));
      assert.equal(
        await page.evaluate(async () => (await fetch('/api/home-recommendations')).status),
        404
      );
      await page.waitForSelector('#owner-memory-link:not([hidden])');
      await pick('#owner-memory-link');
      await waitText('#owner-memory-page [role="status"]', '共 2 条');
      assert.equal(await visiblePrimary('[data-memory="add"]'), true);
      assert.equal(
        await page.$eval('[data-memory="back"]', (node) => node.textContent),
        '返回工作台'
      );
      assert.match(
        await page.$eval('#owner-memory-page p', (node) => node.textContent),
        /停用后不参与检索/
      );
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-memory.png` });
      await pick('#schedule-management-link');
      await waitText('#schedule-management-pane', '每个工作日关注黄金与纳指');
      assert.equal(await page.$eval('#owner-memory-page', (node) => node.hidden), true);
      assert.equal(await visiblePrimary('.workspace-page-primary'), true);
      assert.equal(
        await page.$eval('.schedule-management-state', (node) => node.textContent),
        '已启用'
      );
      if (process.env.GUI_OWNER_PREVIEW_SHOTS === '1')
        await page.screenshot({ path: `test-output/owner-workspace-a-${width}-schedule.png` });
      if (width !== 390) continue;
      app.setScheduleUnavailable(true);
      await page.click('#schedule-management-pane > button');
      await pick('#schedule-management-link');
      await waitText('#schedule-management-pane [role="status"]', '暂时读不到定时任务');
      assert.doesNotMatch(
        await page.$eval('#schedule-management-pane', (node) => node.textContent),
        /还没有定时任务/
      );
      app.setScheduleUnavailable(false);
      await page.$eval('#schedule-management-pane', (node) =>
        [...node.querySelectorAll('button')].find((x) => x.textContent === '重新加载').click()
      );
      await waitText('#schedule-management-pane', '每个工作日关注黄金与纳指');
      await page.click('.workspace-page-primary');
      await page.waitForFunction(() => !document.getElementById('daily-save').disabled);
      await page.type('#daily-question', '合成新任务：用原文核查公告');
      await page.$eval('#daily-time', (item) => {
        item.value = '13:30';
      });
      await page.click('#daily-save');
      await waitText('#schedule-action-notice', '定时任务已保存');
      await waitText('#schedule-management-pane', '合成新任务');
      await pick('#owner-memory-link');
      await page.waitForFunction(() => !document.querySelector('[data-memory="add"]').disabled);
      await page.click('[data-memory="add"]');
      await page.type('#owner-memory-body', '合成新增记忆');
      await page.click('[data-memory="save"]');
      await waitText('[data-memory="list"]', '合成新增记忆');
      page.once('dialog', (dialog) => dialog.accept());
      await page.click('[data-memory="list"] li:first-child button:last-child');
      await waitText('#owner-memory-page [role="status"]', '已删除');
    }
    assert.deepEqual(faults, []);
  }
);
