// 同步日程：cron 校验、15 分钟间隔下限、展示文案、settings 覆盖环境默认与部署级硬开关。
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { SOURCE_TABLE_SCHEDULE_PRESETS } from "@aihot/contracts/admin";
import { beijingTime } from "@aihot/contracts/time";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { everyLabel, maskToken } from "../config.ts";
import {
  SCHEDULE_KEY,
  effectiveCronForScheduler,
  effectiveSchedule,
  nextRunsFor,
  readScheduleSetting,
  validateCron,
  validateScheduleInput,
  writeScheduleSetting,
} from "../schedule.ts";

const original = { enabled: config.sourceTableSyncEnabled, cron: config.sourceTableSyncCron };

beforeEach(async () => {
  config.sourceTableSyncEnabled = true;
  config.sourceTableSyncCron = "0 */6 * * *";
  await sql`DELETE FROM settings WHERE key = ${SCHEDULE_KEY}`;
});

after(async () => {
  config.sourceTableSyncEnabled = original.enabled;
  config.sourceTableSyncCron = original.cron;
  await sql`DELETE FROM settings WHERE key = ${SCHEDULE_KEY}`;
  await closeDb();
});

test("validateCron 接受预设与自定义表达式，拒绝格式错误和小于 15 分钟的间隔", () => {
  for (const preset of SOURCE_TABLE_SCHEDULE_PRESETS) {
    assert.equal(validateCron(preset.cron).ok, true, preset.cron);
  }
  assert.deepEqual(validateCron(" 0 2 * * * "), { ok: true, cron: "0 2 * * *" });
  assert.equal(validateCron("").ok, false);
  const fields = validateCron("0 2 * *");
  assert.equal(fields.ok, false);
  assert.match(fields.ok ? "" : fields.error, /5 段/);
  const badValue = validateCron("60 * * * *");
  assert.equal(badValue.ok, false);
  assert.match(badValue.ok ? "" : badValue.error, /超出取值范围/);
  const badStep = validateCron("*/0 * * * *");
  assert.equal(badStep.ok, false);
  assert.match(badStep.ok ? "" : badStep.error, /步长必须大于 0/);
  const tooFrequent = validateCron("*/10 * * * *");
  assert.equal(tooFrequent.ok, false);
  assert.match(tooFrequent.ok ? "" : tooFrequent.error, /15 分钟/);
  const listGap = validateCron("0,5 * * * *");
  assert.equal(listGap.ok, false);
  assert.match(listGap.ok ? "" : listGap.error, /15 分钟/);
  assert.equal(validateCron("*/15 * * * *").ok, true);
  assert.equal(validateCron("0 2 * * 1-5").ok, true);
});

test("validateScheduleInput 校验字段、理由与 cron", () => {
  assert.deepEqual(validateScheduleInput({ enabled: true, cron: " 0 2 * * * ", reason: "  调整  " }), {
    enabled: true,
    cron: "0 2 * * *",
    reason: "调整",
  });
  const bad = (input: unknown, pattern: RegExp) =>
    assert.throws(
      () => validateScheduleInput(input),
      (error: unknown) => {
        assert.equal((error as { statusCode?: number }).statusCode, 400);
        assert.match((error as Error).message, pattern);
        return true;
      },
    );
  bad(null, /JSON 对象/);
  bad({ enabled: "yes", cron: "0 2 * * *", reason: "x" }, /enabled 必须是布尔值/);
  bad({ enabled: true, cron: 2, reason: "x" }, /cron 必须是字符串/);
  bad({ enabled: true, cron: "0 2 * * *", reason: "   " }, /请填写变更理由/);
  bad({ enabled: true, cron: "0 2 * * *", reason: "x".repeat(201) }, /不能超过 200/);
  bad({ enabled: true, cron: "*/5 * * * *", reason: "x" }, /15 分钟/);
});

test("effectiveSchedule：后台 settings 覆盖 env 默认，部署级硬开关关闭时一律 null", async () => {
  const env = await effectiveSchedule();
  assert.equal(env.source, "env");
  assert.equal(env.cron, "0 */6 * * *");
  assert.equal(env.enabled, true);
  assert.equal(env.effectiveCron, "0 */6 * * *");
  assert.equal(env.deployEnabled, true);
  assert.equal(env.updatedBy, null);
  assert.equal(await effectiveCronForScheduler(), "0 */6 * * *");

  await writeScheduleSetting({ cron: "0 2 * * *", enabled: false, updatedAt: "2026-12-22T00:00:00.000Z", updatedBy: "tester" }, "tester");
  const paused = await effectiveSchedule();
  assert.equal(paused.source, "settings");
  assert.equal(paused.cron, "0 2 * * *");
  assert.equal(paused.enabled, false);
  assert.equal(paused.effectiveCron, null);
  assert.equal(paused.updatedBy, "tester");
  assert.equal(await effectiveCronForScheduler(), null);

  await writeScheduleSetting({ cron: "0 2 * * *", enabled: true, updatedAt: "2026-12-22T00:01:00.000Z", updatedBy: "tester" }, "tester");
  assert.equal(await effectiveCronForScheduler(), "0 2 * * *");

  config.sourceTableSyncEnabled = false;
  const deployOff = await effectiveSchedule();
  assert.equal(deployOff.deployEnabled, false);
  assert.equal(deployOff.effectiveCron, null);
  assert.equal(await effectiveCronForScheduler(), null);
  config.sourceTableSyncEnabled = true;

  // 非法已保存 cron 回退到环境默认，不让坏值卡死调度器。
  await sql`UPDATE settings SET value = jsonb_set(value, '{cron}', '"not-a-cron"') WHERE key = ${SCHEDULE_KEY}`;
  const fallback = await effectiveSchedule();
  assert.equal(fallback.source, "env");
  assert.equal(fallback.cron, "0 */6 * * *");
  assert.equal(fallback.effectiveCron, "0 */6 * * *");
  assert.equal((await readScheduleSetting())?.cron, "not-a-cron");
});

test("everyLabel、nextRunsFor 与 maskToken", () => {
  assert.equal(everyLabel("0 */6 * * *"), "每 6 小时");
  assert.equal(everyLabel("0 0 * * *"), "每 24 小时（00:00）");
  assert.equal(everyLabel("0 2 * * *"), "每天 02:00");
  assert.equal(everyLabel("*/30 * * * *"), "每 30 分钟");
  assert.equal(everyLabel("0 * * * *"), "每 1 小时");
  assert.equal(everyLabel("15 4 * * *"), "每天 04:15");
  assert.equal(everyLabel("bad"), "bad");
  assert.deepEqual(nextRunsFor(null), []);
  assert.deepEqual(nextRunsFor("bad"), []);
  const runs = nextRunsFor("0 2 * * *", 3);
  assert.equal(runs.length, 3);
  for (const run of runs) {
    assert.equal(beijingTime(run), "02:00");
    assert.ok(Date.parse(run) > Date.now());
  }
  assert.equal(maskToken(null), null);
  assert.equal(maskToken("short"), "••••");
  assert.equal(maskToken("bascn_test_token_1234"), "bascn••••1234");
});
