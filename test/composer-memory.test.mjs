import test from "node:test";
import assert from "node:assert/strict";
import {
  createComposerMemoryWriter,
  explicitMemoryBody,
} from "../src/gui/owner-memory.mjs";

const intent = {
  question: "请记住我喜欢关注小盘股。",
  owner: true,
  capability: true,
  temporary: false,
};
const body = "我喜欢关注小盘股。";
const path = "/api/owner/memories";
const row = { id: "fixture-memory", version: 1, enabled: true, body };

test("only an explicit single-line memory request is eligible", () => {
  assert.equal(explicitMemoryBody(intent.question), body);
  assert.equal(explicitMemoryBody("帮我记住：我习惯读长文"), "我习惯读长文");
  assert.equal(
    explicitMemoryBody("Remember that I prefer Markdown."),
    "I prefer Markdown.",
  );
  for (const q of [
    "我喜欢关注小盘股",
    "转述：请记住我爱长文",
    "请记住我喜欢什么？",
    "请记住：\n示例",
    "请记住。",
    "请记住这条。然后帮我研究 ETF。",
  ])
    assert.equal(explicitMemoryBody(q), null, q);
});

test("guest, unavailable capability and temporary conversations never read or write", async () => {
  const writer = createComposerMemoryWriter(() =>
    assert.fail("unexpected memory request"),
  );
  for (const patch of [
    { owner: false },
    { capability: false },
    { temporary: true },
    { temporary: undefined },
  ])
    assert.equal(await writer({ ...intent, ...patch }), "not-handled");
  assert.equal(await writer({ ...intent, hasAttachment: true }), "attachment");
});

test("capture succeeds only after exact owner-memory receipt; repeat uses stored row", async () => {
  const calls = [];
  let rows = [];
  const writer = createComposerMemoryWriter(async (method, url, payload) => {
    assert.equal(url, path);
    calls.push(method);
    if (method === "GET") return { memories: rows };
    assert.deepEqual(payload, { body, enabled: true });
    rows = [row];
    return row;
  });
  assert.equal(await writer(intent), "saved");
  assert.equal(await writer(intent), "already-saved");
  rows = [{ ...row, enabled: false }];
  assert.equal(await writer(intent), "disabled");
  assert.deepEqual(calls, ["GET", "POST", "GET", "GET"]);
});

test("unknown POST is checked by readback but never automatically replayed", async () => {
  const calls = [];
  let rows = [];
  const writer = createComposerMemoryWriter(async (method) => {
    calls.push(method);
    if (method === "POST") throw Error("lost response");
    return { memories: rows };
  });
  assert.equal(await writer(intent), "unknown");
  assert.equal(await writer(intent), "unknown");
  rows = [row];
  assert.equal(await writer(intent), "already-saved");
  assert.deepEqual(calls, ["GET", "POST", "GET", "GET"]);
});

test("request failure and invalid receipts never claim memory saved", async () => {
  const writer = createComposerMemoryWriter(async (m) =>
    m === "GET" ? { memories: [] } : { ...row, body: "unexpected" },
  );
  assert.equal(await writer(intent), "unknown");
  const unavailable = createComposerMemoryWriter(async () => {
    throw Error("unavailable");
  });
  assert.equal(await unavailable(intent), "unavailable");
});
