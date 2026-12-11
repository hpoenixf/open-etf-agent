import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { requestOwnerMemory } from "../src/gui/owner-memory.mjs";
const path = "/api/owner/memories";

test("memory client sends only same-origin JSON and understands a 204 delete", async () => {
  const original = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, options) => {
      calls.push([url, options]);
      return new Response(null, { status: 204 });
    };
    assert.equal(
      await requestOwnerMemory("DELETE", path + "/memo1", { version: 7 }),
      null,
    );
    const [[url, opts]] = calls;
    assert.equal(url, path + "/memo1");
    assert.equal(opts.method, "DELETE");
    assert.equal(opts.credentials, "same-origin");
    assert.equal(opts.cache, "no-store");
    assert.equal(opts.headers["content-type"], "application/json");
    assert.deepEqual(JSON.parse(opts.body), { version: 7 });
    globalThis.fetch = async () => new Response("{}", { status: 409 });
    await assert.rejects(
      requestOwnerMemory("PATCH", path + "/memo1", {
        version: 7,
        body: "synthetic",
      }),
      { status: 409 },
    );
  } finally {
    globalThis.fetch = original;
  }
});

test(
  "mobile memory page supports CRUD, disable, conflict recovery, and a separate guest view",
  {
    skip: !process.env.GUI_MEMORY_PUPPETEER,
  },
  async (t) => {
    const { launch } = await import(process.env.GUI_MEMORY_PUPPETEER);
    const calls = [],
      errors = [];
    const stores = new Map([
      ["owner-a", new Map()],
      [
        "owner-b",
        new Map([
          [
            "second",
            {
              id: "second",
              body: "只属于另一个合成账号",
              enabled: true,
              version: 1,
            },
          ],
        ]),
      ],
    ]);
    let temporarilyUnavailable = true;
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      try {
        const owner = /\btestIdentity=(owner-a|owner-b)\b/.exec(
          req.headers.cookie ?? "",
        )?.[1];
        if (!url.pathname.startsWith("/api/")) {
          const file =
            url.pathname === "/" ? "index.html" : url.pathname.slice(1);
          if (
            file !== "vendor/marked-16.4.2.mjs" &&
            !/^[-\w]+\.(html|mjs|css|svg)$/.test(file)
          ) {
            res.statusCode = 404;
            return res.end();
          }
          res.setHeader(
            "content-type",
            {
              mjs: "text/javascript",
              html: "text/html",
              css: "text/css",
              svg: "image/svg+xml",
            }[file.split(".").pop()] + "; charset=utf-8",
          );
          return res.end(
            await readFile(new URL("../src/gui/" + file, import.meta.url)),
          );
        }
        const json = (status, data) => {
          res.statusCode = status;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(data));
        };
        if (url.pathname === "/api/workspace")
          return json(200, {
            projectId: owner ?? "guest",
            mode: "live-research",
            liveNotice: { freeform: Boolean(owner) },
            capabilities: owner ? ["owner-memory"] : [],
            conversations: [],
            sources: [],
          });
        if (url.pathname !== path && !url.pathname.startsWith(path + "/"))
          throw Error("Unexpected request: " + url.pathname);
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const body = raw ? JSON.parse(raw) : undefined;
        calls.push({ owner, method: req.method, url: url.pathname, body });
        if (!owner) return json(403, { error: "NOT_AUTHORIZED" });
        const entries = stores.get(owner);
        const id = url.pathname.slice(path.length + 1);
        if (req.method === "GET" && !id) {
          if (temporarilyUnavailable) {
            temporarilyUnavailable = false;
            return json(503, { error: "UNAVAILABLE" });
          }
          return json(200, { memories: [...entries.values()] });
        }
        const row = entries.get(id);
        if (req.method === "GET")
          return json(row ? 200 : 404, row ?? { error: "NOT_FOUND" });
        if (req.method === "POST") {
          const record = {
            id: "first",
            body: body.body,
            enabled: body.enabled,
            version: 1,
          };
          entries.set(record.id, record);
          return json(201, record);
        }
        if (!row || row.version !== body.version)
          return json(409, { error: "STALE_OR_MISSING" });
        if (req.method === "PATCH") {
          const record = { ...row, ...body, version: row.version + 1 };
          entries.set(id, record);
          return json(200, record);
        }
        if (req.method === "DELETE") {
          entries.delete(id);
          res.statusCode = 204;
          return res.end();
        }
        throw Error("Unexpected method " + req.method);
      } catch (error) {
        errors.push(error.message);
        res.statusCode = 500;
        res.end();
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const browser = await launch({
      executablePath: process.env.GUI_MEMORY_CHROMIUM,
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (error) => errors.push(error.message));
    const origin = "http://127.0.0.1:" + server.address().port;
    const entry = '[data-memory="list"] li',
      status = '[data-memory="status"]';
    const click = (key) => page.click('[data-memory="' + key + '"]');
    const waitText = (sel, text) =>
      page.waitForFunction(
        (s, v) => document.querySelector(s)?.textContent.includes(v),
        {},
        sel,
        text,
      );
    await page.setCookie({
      name: "testIdentity",
      value: "owner-a",
      url: origin,
    });
    await page.goto(origin);
    await page.waitForFunction(
      () =>
        document.getElementById("history").hidden &&
        !document.getElementById("owner-memory-link").hidden,
    );
    assert.equal(calls.length, 0);
    await page.click("#history-toggle");
    await page.click("#owner-memory-link");
    await waitText(status, "暂时读不到");
    assert.equal(await page.$eval("#history", (x) => x.hidden), true);
    assert.equal(
      await page.$eval("#owner-memory-page", (x) => x.tagName),
      "SECTION",
    );
    assert.equal(
      await page.$eval(".composer-dock", (x) => x.getClientRects().length),
      0,
    );
    await click("refresh");
    await waitText(status, "还没有保存");
    await click("add");
    const text = "合成偏好 <img src=x onerror=alert(1)>";
    await page.type("#owner-memory-body", text);
    await click("back");
    assert.equal(calls.filter((c) => c.method !== "GET").length, 0);
    await page.click("#history-toggle");
    await page.click("#owner-memory-link");
    assert.equal(await page.$eval("#owner-memory-body", (x) => x.value), text);
    await click("save");
    await waitText(entry, text);
    assert.equal(await page.$$eval(entry + " img", (x) => x.length), 0);
    await page.click(entry + " button");
    await page.waitForSelector("#owner-memory-body", { visible: true });
    await click("enabled");
    await click("save");
    await waitText(entry, "已停用");
    await page.click(entry + " button");
    await page.waitForSelector("#owner-memory-body", { visible: true });
    const first = stores.get("owner-a").get("first");
    stores
      .get("owner-a")
      .set("first", {
        ...first,
        body: "另一个标签刚保存的值",
        version: first.version + 1,
      });
    await page.type("#owner-memory-body", " 继续修改");
    const draft = await page.$eval("#owner-memory-body", (x) => x.value);
    await click("save");
    await waitText(status, "版本已变化");
    assert.equal(await page.$eval("#owner-memory-body", (x) => x.value), draft);
    await click("load-current");
    await waitText('[data-memory="current-body"]', "另一个标签刚保存");
    await click("keep");
    assert.equal(await page.$eval("#owner-memory-body", (x) => x.value), draft);
    await click("save");
    await waitText(status, "已更新");
    assert.equal(stores.get("owner-a").get("first").body, draft);
    assert.equal(stores.get("owner-a").get("first").enabled, false);
    const remove = entry + " button:last-child";
    page.once("dialog", (d) => d.dismiss());
    await page.click(remove);
    assert.equal(calls.filter((c) => c.method === "DELETE").length, 0);
    page.once("dialog", (d) => d.accept());
    await page.click(remove);
    await waitText(status, "已删除");
    assert.equal(stores.get("owner-a").size, 0);
    await click("back");
    const fromChat = "我每周复盘一次";
    await page.type("#question", "请记住" + fromChat);
    await page.click("#send");
    await waitText("#notice", "已记住");
    assert.equal(stores.get("owner-a").get("first").body, fromChat);
    const writes = calls.filter((c) => c.method === "POST").length;
    await page.reload();
    await page.waitForFunction(
      () => !document.getElementById("owner-memory-link").hidden,
    );
    await page.type("#question", "请记住" + fromChat);
    await page.click("#send");
    await waitText("#notice", "已经保存");
    assert.equal(calls.filter((c) => c.method === "POST").length, writes);
    await page.click("#history-toggle");
    await page.click("#owner-memory-link");
    await waitText(entry, fromChat);

    await page.setCookie({
      name: "testIdentity",
      value: "owner-b",
      url: origin,
    });
    await page.goto(origin);
    await page.click("#history-toggle");
    await page.click("#owner-memory-link");
    await waitText(entry, "只属于另一个");
    assert.equal(
      await page.$eval(
        '[data-memory="list"]',
        (x, saved) => x.textContent.includes(saved),
        draft,
      ),
      false,
    );
    assert.equal(stores.get("owner-b").size, 1);
    // Guest does not fetch the owner-only endpoint or inherit cached memory text.
    await page.setCookie({ name: "testIdentity", value: "guest", url: origin });
    const count = calls.length;
    await page.goto(origin);
    await waitText("#mode-badge", "仅本机");
    assert.equal(await page.$eval("#owner-memory-link", (x) => x.hidden), true);
    assert.equal(
      await page.$eval('[data-memory="list"]', (x) => x.children.length),
      0,
    );
    assert.equal(calls.length, count);
    assert.deepEqual(errors, []);
  },
);
