import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';

// Optional real-browser integration, using the real static entry point and only synthetic API data.
test(
  'owner home pages locally; chat and scheduling use native actions, and guests never read the feed',
  { skip: !process.env.GUI_HOME_PUPPETEER },
  async (t) => {
    const { launch } = await import(process.env.GUI_HOME_PUPPETEER);
    const batches = [
      { batchId: 'am', generatedAt: '2026-01-02T00:00:00Z' },
      { batchId: 'pm', generatedAt: '2026-01-01T12:00:00Z' }
    ];
    let owner = true,
      failSchedule = true;
    const calls = [],
      reads = [],
      receipts = [],
      conversations = [{ id: 'old', title: '会话列表里的历史记录' }],
      failures = [];
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      try {
        if (!url.pathname.startsWith('/api/')) {
          const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
          if (file !== 'vendor/marked-16.4.2.mjs' && !/^[-\w]+\.(html|mjs|css|svg)$/.test(file)) {
            res.writeHead(404);
            return res.end();
          }
          const mime = {
            mjs: 'text/javascript',
            html: 'text/html',
            css: 'text/css',
            svg: 'image/svg+xml'
          }[file.split('.').pop()];
          res.setHeader('content-type', mime + '; charset=utf-8');
          return res.end(await readFile(new URL('../src/gui/' + file, import.meta.url)));
        }
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = raw ? JSON.parse(raw) : undefined;
        calls.push({ path: url.pathname, body });
        let data;
        res.setHeader('content-type', 'application/json; charset=utf-8');
        if (url.pathname === '/api/workspace')
          data = {
            projectId: 'p',
            mode: 'live-research',
            liveNotice: { freeform: owner },
            capabilities: owner ? ['home-recommendations', 'daily-watch'] : [],
            sources: [],
            conversations
          };
        else if (url.pathname === '/api/home-recommendations') {
          const id = url.searchParams.get('batchId') ?? 'am';
          reads.push(id);
          data = {
            batches,
            batchId: id,
            items: Array.from({ length: 15 }, (_, i) => ({
              id: id + i,
              title: id + ' 主题 ' + i,
              description: '研究这个方向的变化',
              action: i % 2 ? 'chat' : 'schedule',
              prompt: '讨论 ' + id + i
            }))
          };
        } else if (url.pathname === '/api/home-recommendations/consume') {
          receipts.push(body);
          data = { ok: true };
        } else if (url.pathname === '/api/daily-watch' && !body)
          data = { items: [], autorun: true };
        else if (url.pathname === '/api/daily-watch' && failSchedule) {
          res.statusCode = 503;
          data = { error: 'NOT_SAVED' };
        } else if (url.pathname === '/api/daily-watch') data = { id: body.requestId };
        else if (url.pathname === '/api/conversations' && body) {
          conversations.push({ id: 'cnew', title: '新会话' });
          data = { id: 'cnew' };
        } else if (url.pathname.endsWith('/messages'))
          data = { id: body.messageId, status: 'active' };
        else if (url.pathname.startsWith('/api/conversations/'))
          data = { id: url.pathname.split('/').pop(), title: '对话', messages: [] };
        else throw Error('unexpected test path');
        res.end(JSON.stringify(data));
      } catch (error) {
        res.statusCode = 404;
        res.end();
        if (req.url.startsWith('/api/')) failures.push(String(error));
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const browser = await launch({
      executablePath: process.env.GUI_HOME_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true });
    page.on('pageerror', (err) => failures.push(err.message));
    const origin = 'http://127.0.0.1:' + server.address().port;
    page.setDefaultTimeout(5000);
    await page.goto(origin);
    await page.waitForSelector('.home-feed-card');
    assert.deepEqual(reads, ['am']);
    assert.equal(await page.$$eval('.home-feed-card', (b) => b.length), 3);
    assert.equal(await page.$eval('#daily-watch', (x) => x.hidden), true);
    for (let i = 0; i < 5; i++) await page.click('#home-feed-next');
    assert.deepEqual(reads, ['am']);
    assert.match(await page.$eval('.home-feed-card', (x) => x.textContent), /am 主题 0/);
    await page.click('#home-feed-cycle');
    await page.waitForFunction(() =>
      document.querySelector('.home-feed-card')?.textContent.includes('pm 主题')
    );
    await page.click('#home-feed-cycle');
    assert.deepEqual(reads, ['am', 'pm']);
    await page.click('[data-action="schedule"]');
    await page.waitForFunction(() => !document.getElementById('daily-save').disabled);
    assert.equal(await page.$eval('#daily-question', (x) => x.value), '讨论 am0');
    assert.equal(await page.$eval('#home-schedule-draft', (x) => x.tagName), 'SECTION');
    assert.ok(!(await page.$eval('.composer-dock', (x) => x.getClientRects().length)));
    await page.click('#home-schedule-cancel');
    assert.equal(calls.filter((c) => c.path === '/api/daily-watch' && c.body).length, 0);
    await page.click('[data-action="schedule"]');
    await page.waitForFunction(() => !document.getElementById('daily-save').disabled);
    await page.$eval('#daily-time', (x) => {
      x.value = '14:00';
    });
    await page.click('#daily-save');
    await page.waitForFunction(() =>
      document.getElementById('home-schedule-status').textContent.includes('未确认')
    );
    assert.equal(receipts.length, 0);
    // Close the failed draft and open it again; this is still the same proposed task.
    await page.click('#home-schedule-cancel');
    await page.click('[data-action="schedule"]');
    await page.waitForFunction(() => !document.getElementById('daily-save').disabled);
    await page.$eval('#daily-time', (x) => {
      x.value = '14:00';
    });
    failSchedule = false;
    await page.click('#daily-save');
    await page.waitForFunction(() => document.getElementById('home-schedule-draft').hidden);
    await page.waitForFunction(
      () => !document.querySelector('.home-feed-card').textContent.includes('am 主题 0')
    );
    const creates = calls.filter((c) => c.path === '/api/daily-watch' && c.body);
    assert.equal(creates.length, 2);
    assert.equal(creates[0].body.requestId, creates[1].body.requestId);
    await page.click('[data-action="chat"]');
    await page.waitForFunction(
      () => location.hash === '#cnew' && !document.getElementById('send').disabled
    );
    assert.equal(calls.filter((c) => c.path.endsWith('/messages')).length, 1);
    assert.deepEqual(receipts, [
      { batchId: 'am', id: 'am0' },
      { batchId: 'am', id: 'am1' }
    ]);
    owner = false;
    const oldReads = reads.length;
    await page.goto(origin);
    await page.waitForFunction(() =>
      document.getElementById('mode-badge').textContent.includes('仅本机')
    );
    assert.equal(await page.$eval('#home-recommendations', (x) => x.hidden), true);
    assert.equal(reads.length, oldReads);
    assert.deepEqual(failures, []);
  }
);
