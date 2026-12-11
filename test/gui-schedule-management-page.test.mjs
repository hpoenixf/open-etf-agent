import assert from "node:assert/strict";
import test from "node:test";
import {
  scheduleRows,
  readScheduleManagement,
} from "../src/gui/schedule-management-page.mjs";

test("management has readable status, schedule and last execution for different task kinds", () => {
  const rows = scheduleRows({
    schemaVersion: "schedule-management-view@1",
    items: [
      {
        kind: "daily-watch",
        id: "watch-1",
        title: "复核基金日报",
        state: "enabled",
        localTime: "08:00",
        timeZone: "Asia/Shanghai",
        latest: { date: "2026-12-10", state: "completed" },
        capabilities: { edit: true },
      },
      { kind: "daily-digest", id: "digest", state: "needs-review" },
    ],
  });
  assert.equal(rows[0].title, "复核基金日报");
  assert.equal(rows[0].stateLabel, "已启用");
  assert.equal(rows[0].when, "08:00 · Asia/Shanghai");
  assert.equal(rows[0].lastRun, "2026-12-10 · 已完成");
  assert.equal(rows[0].capabilities.edit, true);
  assert.equal(rows[1].title, "邮件摘要");
  assert.equal(rows[1].lastRun, "还没有执行记录");
});

test("unavailable data cannot look like an authoritative empty list", () => {
  assert.throws(() =>
    scheduleRows({ error: "SCHEDULE_MANAGEMENT_UNAVAILABLE" }),
  );
  assert.throws(() =>
    scheduleRows({ schemaVersion: "schedule-management-view@1" }),
  );
  assert.deepEqual(
    scheduleRows({ schemaVersion: "schedule-management-view@1", items: [] }),
    [],
  );
});

test("reads the required list first before opening a competing details connection", async () => {
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const calls = [];
  const result = readScheduleManagement({
    readMain: async () => {
      calls.push("main");
      await held;
      return { items: [{ kind: "daily-watch", id: "watch" }] };
    },
    readDetails: async () => {
      calls.push("details");
      return {
        items: [{ id: "watch", question: "合成追踪" }],
        digest: { available: true },
      };
    },
  });
  await Promise.resolve();
  assert.deepEqual(calls, ["main"]);
  release();
  const projection = await result;
  assert.deepEqual(calls, ["main", "details"]);
  assert.equal(projection.data.items[0].title, "合成追踪");
  assert.equal(projection.digestAvailable, true);
});

test("failed, stale or unavailable details cannot erase the verified required list", async () => {
  const data = { items: [{ kind: "daily-watch", id: "watch" }] };
  const result = await readScheduleManagement({
    readMain: async () => data,
    readDetails: async () => {
      throw Error("fixture details unavailable");
    },
  });
  assert.deepEqual(result, {
    data: { ...data, detailsUnavailable: true },
    digestAvailable: false,
  });
  assert.deepEqual(
    await readScheduleManagement({
      readMain: async () => data,
      readDetails: () => assert.fail("stale tab"),
      isCurrent: () => false,
    }),
    { data, digestAvailable: false },
  );
  await assert.rejects(
    readScheduleManagement({
      readMain: async () => {
        throw Error("authoritative list unavailable");
      },
      readDetails: () => assert.fail("redundant detail fetch"),
    }),
    /authoritative list unavailable/,
  );
});
