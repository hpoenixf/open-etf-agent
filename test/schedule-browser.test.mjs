import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';

test(
  'browser lists all nine schedules when the host can serve only one read at a time',
  {
    skip: !process.env.GUI_MEMORY_PUPPETEER
  },
  async (t) => {
    const { launch } = await import(process.env.GUI_MEMORY_PUPPETEER);
    const requests = [];
    const unexpected = [];
    const rows = Array.from({ length: 9 }, (_, i) => ({
      kind: 'daily-watch',
      id: 'fixture-' + i,
      state: 'enabled',
      localTime: '08:30',
      timeZone: 'Asia/Shanghai',
      capabilities: { edit: true }
    }));
    let active = 0,
      peak = 0,
      detailsUnavailable = false;
    const send = (res, code, data) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const server = createServer(async (req, res) => {
      try {
        const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
        if (pathname === '/api/workspace')
          return send(res, 200, {
            projectId: 'fixture-serial',
            mode: 'live-research',
            liveNotice: { freeform: true },
            capabilities: ['schedule-management', 'daily-watch'],
            conversations: [],
            sources: []
          });
        if (['/api/schedule-management', '/api/daily-watch'].includes(pathname)) {
          requests.push(pathname);
          active++;
          peak = Math.max(peak, active);
          const overlap = active > 1;
          await new Promise((resolve) => setTimeout(resolve, 50));
          active--;
          if (overlap || (detailsUnavailable && pathname === '/api/daily-watch'))
            return send(res, 503, { error: 'FIXTURE_BUSY' });
          return send(
            res,
            200,
            pathname === '/api/schedule-management'
              ? { schemaVersion: 'schedule-management-view@1', items: rows }
              : {
                  items: rows.map((row, i) => ({
                    id: row.id,
                    question: '合成任务 ' + (i + 1)
                  }))
                }
          );
        }
        if (pathname.startsWith('/api/')) throw Error(pathname);
        const file = pathname === '/' ? 'index.html' : pathname.slice(1);
        res.setHeader(
          'content-type',
          {
            html: 'text/html',
            mjs: 'text/javascript',
            css: 'text/css',
            svg: 'image/svg+xml'
          }[file.split('.').at(-1)] + '; charset=utf-8'
        );
        const body = await readFile(new URL('../src/gui/' + file, import.meta.url));
        res.end(body);
      } catch (error) {
        if (req.url !== '/favicon.ico') unexpected.push(error.message);
        res.writeHead(404);
        res.end();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const browser = await launch({
      headless: true,
      executablePath: process.env.GUI_MEMORY_CHROMIUM,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.on('pageerror', (e) => unexpected.push(e.message));
    await page.setViewport({ width: 1440, height: 930 });
    await page.goto('http://127.0.0.1:' + server.address().port);
    const button = (label) =>
      page.$$eval(
        'button',
        (buttons, text) => buttons.find((b) => !b.hidden && b.textContent.trim() === text)?.id,
        label
      );
    const expected = ['/api/schedule-management', '/api/daily-watch'];
    const readPage = async () => {
      const nav = await button('定时任务');
      assert.ok(nav);
      await page.click('#' + nav);
      await page.waitForFunction(() =>
        document.querySelector('#schedule-management-pane')?.innerText.includes('共 9 项任务')
      );
    };
    await readPage();
    assert.equal(
      await page.$eval('#schedule-management-pane', (e) => e.innerText.includes('合成任务 9')),
      true
    );
    assert.deepEqual(requests, expected);
    assert.equal(peak, 1);
    detailsUnavailable = true;
    await page.reload();
    await readPage();
    assert.deepEqual(requests, [...expected, ...expected]);
    assert.equal((await page.$$('.schedule-management-row')).length, 9);
    assert.match(
      await page.$eval('#schedule-management-pane [role=status]', (node) => node.textContent),
      /共 9 项任务.*暂时无法读取追踪详情/
    );
    assert.equal(peak, 1);
    assert.deepEqual(unexpected, []);
  }
);
