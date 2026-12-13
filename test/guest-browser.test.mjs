import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';

test(
  'generated guest UI revalidates restored history, omits cookies and clears a revoked tab',
  {
    skip: !process.env.GUI_MEMORY_PUPPETEER
  },
  async (t) => {
    const { launch } = await import(process.env.GUI_MEMORY_PUPPETEER);
    const token = 'A'.repeat(43);
    const calls = [];
    const errors = [];
    const assets = new Map([
      ['/', 'guest-ui/guest.html'],
      ['/guest.mjs', 'guest-ui/guest.mjs'],
      ['/guest.css', 'guest-ui/guest.css'],
      ['/markdown.mjs', 'gui/markdown.mjs'],
      ['/vendor/marked-16.4.2.mjs', 'gui/vendor/marked-16.4.2.mjs']
    ]);
    const server = createServer(async (req, res) => {
      const file = assets.get(req.url);
      if (file) {
        const mime = file.endsWith('.html')
          ? 'text/html'
          : file.endsWith('.css')
            ? 'text/css'
            : 'text/javascript';
        res.writeHead(200, {
          'content-type': mime + '; charset=utf-8',
          'cache-control': 'no-store'
        });
        return res.end(await readFile(new URL('../src/' + file, import.meta.url)));
      }
      if (req.method !== 'POST') return res.writeHead(404).end();
      calls.push({
        url: req.url,
        cookie: req.headers.cookie,
        session: req.headers['x-etf-guest-session']
      });
      const revoked = req.url === '/api/guest/status';
      const data = revoked
        ? { error: 'GUEST_SESSION_REQUIRED' }
        : req.url === '/api/guest/sign-in'
          ? { token }
          : { answer: '**合成回答**' };
      res.writeHead(revoked ? 401 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const browser = await launch({
      executablePath: process.env.GUI_MEMORY_CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(6000);
    const origin = 'http://127.0.0.1:' + server.address().port;
    await page.setCookie({ name: 'fixture', value: 'omit', url: origin });
    await page.goto(origin);
    await page.type('#phrase', 'synthetic');
    await page.click('#login button');
    await page.waitForSelector('#question', { visible: true });
    await page.type('#question', 'test');
    await page.click('#composer button');
    await page.waitForSelector('#transcript strong');
    assert.equal(await page.$eval('#transcript strong', (n) => n.textContent), '合成回答');
    await page.reload();
    await page.waitForFunction(() =>
      document.getElementById('notice').textContent.includes('会话已结束')
    );
    assert.deepEqual(
      await page.evaluate(() => [
        document.getElementById('transcript').textContent,
        sessionStorage.length,
        localStorage.length
      ]),
      ['', 0, 0]
    );
    assert.deepEqual(calls, [
      { url: '/api/guest/sign-in', cookie: undefined, session: undefined },
      { url: '/api/guest/answer', cookie: undefined, session: token },
      { url: '/api/guest/status', cookie: undefined, session: token }
    ]);
    assert.deepEqual(errors, []);
  }
);
