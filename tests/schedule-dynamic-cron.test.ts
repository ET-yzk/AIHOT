// 动态 cron 调度：每分钟 tick 前读取 cronSource，合法变更即时生效并写 registry，
// null 暂停但不删 registry，非法值/异常保留上一次有效 cron，启动失败回退静态 cron。
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { getBoss, stopBoss } from "@aihot/backend/jobs/queue";
import { startScheduler, stopScheduler, WORKER_SCHEDULES_KEY } from "@aihot/backend/jobs/scheduler";
import { pollFor } from "./poll.ts";

after(async () => {
  await stopScheduler(5_000);
  await stopBoss();
  await closeDb();
});

async function registryEntry(name: string) {
  const [row] = await sql<{ value: Record<string, { cron: string; createdAt: string; lastSlot?: string }> }[]>`
    SELECT value FROM settings WHERE key = ${WORKER_SCHEDULES_KEY}`;
  return row?.value?.[name] ?? null;
}

test("cronSource：合法变更即时生效并持久化、null 暂停保留 registry、非法值与异常保留上次有效 cron", async () => {
  const boss = await getBoss({ supervise: true });
  const baseNow = Date.parse("2026-06-15T09:55:00Z"); // 17:55 Beijing
  let runs = 0;
  let mode: "cron" | "pause" | "invalid" | "throw" = "cron";
  let currentCron = "0 */6 * * *";
  let sourceCalls = 0;
  const handle = await startScheduler(
    boss,
    [
      {
        name: "test.dynamic-cron",
        cron: "0 */6 * * *",
        cronSource: async () => {
          sourceCalls += 1;
          if (mode === "throw") throw new Error("settings unavailable");
          if (mode === "pause") return null;
          if (mode === "invalid") return "not a cron";
          return currentCron;
        },
        run: async () => {
          runs += 1;
          return { ran: runs };
        },
      },
    ],
    { now: () => baseNow, autoTick: false },
  );

  assert.equal(runs, 0);
  assert.ok(sourceCalls >= 1, "启动时读取一次 cronSource");
  assert.equal((await registryEntry("test.dynamic-cron"))?.cron, "0 */6 * * *");

  // 18:00 Beijing 命中 0 */6 * * * -> 执行一次
  await handle.tickAt(Date.parse("2026-06-15T10:00:00Z"));
  assert.equal(runs, 1);
  assert.equal((await registryEntry("test.dynamic-cron"))?.cron, "0 */6 * * *");

  // 改为每天 02:00：下一个 tick 立即生效并持久化，当前分钟不匹配不执行
  currentCron = "0 2 * * *";
  await handle.tickAt(Date.parse("2026-06-15T10:01:00Z"));
  assert.equal(runs, 1);
  const changed = await registryEntry("test.dynamic-cron");
  assert.equal(changed?.cron, "0 2 * * *");
  assert.equal(changed?.lastSlot, "2026-06-15T10:01:00.000Z");

  // 次日 02:00 Beijing（18:00Z）按新日程执行
  await handle.tickAt(Date.parse("2026-06-15T18:00:00Z"));
  assert.equal(runs, 2);

  // 暂停：null 不触发，registry 条目仍在
  mode = "pause";
  await handle.tickAt(Date.parse("2026-06-16T18:00:00Z"));
  assert.equal(runs, 2, "暂停后不触发");
  const pausedEntry = await registryEntry("test.dynamic-cron");
  assert.ok(pausedEntry, "暂停不删除 registry 条目");
  assert.equal(pausedEntry!.cron, "0 2 * * *");

  // 恢复：同一分钟命中则立即执行，并刷新 lastSlot
  mode = "cron";
  await handle.tickAt(Date.parse("2026-06-17T18:00:00Z"));
  assert.equal(runs, 3);
  const resumedEntry = await registryEntry("test.dynamic-cron");
  assert.equal(resumedEntry?.cron, "0 2 * * *");
  assert.equal(resumedEntry?.lastSlot, "2026-06-17T18:00:00.000Z");

  // 非法值：保留上一次有效 cron，仍按 02:00 触发，不污染 registry
  mode = "invalid";
  await handle.tickAt(Date.parse("2026-06-18T18:00:00Z"));
  assert.equal(runs, 4);
  assert.equal((await registryEntry("test.dynamic-cron"))?.cron, "0 2 * * *");

  // 读取异常：保留上一次有效 cron，仍按 02:00 触发
  mode = "throw";
  await handle.tickAt(Date.parse("2026-06-19T18:00:00Z"));
  assert.equal(runs, 5);
  assert.equal((await registryEntry("test.dynamic-cron"))?.cron, "0 2 * * *");

  await handle.stop(2_000);
});

test("cronSource：启动时 null 暂停并保留 registry 元数据；启动抛错回退静态 cron", async () => {
  const boss = await getBoss({ supervise: true });
  const baseNow = Date.parse("2026-06-15T10:00:00Z"); // 18:00 Beijing
  await sql`
    INSERT INTO settings (key, value, updated_by)
    VALUES (${WORKER_SCHEDULES_KEY}, ${sql.json({
      "test.start-paused": { cron: "0 */6 * * *", createdAt: "2026-01-01T00:00:00.000Z", lastSlot: "2026-06-01T00:00:00.000Z" },
    } as never)}, 'test')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;

  let pausedRuns = 0;
  const pausedHandle = await startScheduler(
    boss,
    [
      {
        name: "test.start-paused",
        cron: "0 */6 * * *",
        cronSource: async () => null,
        run: async () => {
          pausedRuns += 1;
        },
      },
    ],
    { now: () => baseNow, autoTick: false },
  );
  const entry = await registryEntry("test.start-paused");
  assert.ok(entry);
  assert.equal(entry!.cron, "0 */6 * * *");
  assert.equal(entry!.createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(entry!.lastSlot, "2026-06-01T00:00:00.000Z");
  await pausedHandle.tickAt(Date.parse("2026-06-15T10:00:00Z"));
  assert.equal(pausedRuns, 0, "启动时暂停的日程不触发");
  await pausedHandle.stop(2_000);

  let fallbackRuns = 0;
  const fallbackHandle = await startScheduler(
    boss,
    [
      {
        name: "test.start-fallback",
        cron: "0 */6 * * *",
        cronSource: async () => {
          throw new Error("settings unavailable");
        },
        run: async () => {
          fallbackRuns += 1;
        },
      },
    ],
    { now: () => baseNow, autoTick: false },
  );
  await fallbackHandle.tickAt(Date.parse("2026-06-15T10:00:00Z"));
  assert.equal(fallbackRuns, 1, "启动读取失败回退静态 cron 并照常触发");
  assert.equal((await registryEntry("test.start-fallback"))?.cron, "0 */6 * * *");
  await fallbackHandle.stop(2_000);
});

test("autoTick 定时器路径每次 tick 前也刷新 cronSource", async () => {
  const boss = await getBoss({ supervise: true });
  let fakeNow = Date.parse("2026-06-15T10:01:59.800Z"); // 18:01:59.8 Beijing
  let runs = 0;
  const advance = setTimeout(() => {
    fakeNow = Date.parse("2026-06-15T10:02:00.000Z");
  }, 50);
  const handle = await startScheduler(
    boss,
    [
      {
        name: "test.auto-tick",
        cron: "1 18 * * *", // 静态兜底只匹配 18:01；autoTick 前读取 cronSource 后应按 18:02 生效
        cronSource: async () => "2 18 * * *",
        run: async () => {
          runs += 1;
          return { runs };
        },
      },
    ],
    { now: () => fakeNow, autoTick: true },
  );
  try {
    await pollFor(() => runs >= 1, "autoTick run with refreshed cron");
    assert.equal((await registryEntry("test.auto-tick"))?.cron, "2 18 * * *");
  } finally {
    clearTimeout(advance);
    await handle.stop(2_000);
  }
});
