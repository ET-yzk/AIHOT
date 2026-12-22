// 同步日程设置：后台保存的 settings['source_table.schedule'] 覆盖环境变量默认；
// 部署级开关（SOURCE_TABLE_SYNC_ENABLED）是硬开关，暂停只停自动同步，不影响手动刷新。
import { sql, type Db } from "@aihot/backend/db";
import { floorToMinute, matchesCron, nextRunTimes, parseCron } from "@aihot/backend/jobs/scheduler";
import { syncConfig } from "./config.ts";
import { badRequest } from "./errors.ts";

export const SCHEDULE_KEY = "source_table.schedule";
export const MIN_SCHEDULE_INTERVAL_MINUTES = 15;
export const MAX_SCHEDULE_REASON_LENGTH = 200;

export interface SourceTableScheduleSetting {
  cron: string;
  enabled: boolean;
  updatedAt: string;
  updatedBy: string;
}

export interface EffectiveSourceTableSchedule {
  /** 表单/展示用的 cron（后台保存值，否则环境变量默认）。 */
  cron: string;
  /** 后台保存的启用/暂停；无保存时为 true（部署默认启用）。 */
  enabled: boolean;
  /** 实际会被调度器使用的 cron；部署级禁用或已暂停时为 null。 */
  effectiveCron: string | null;
  source: "settings" | "env";
  deployEnabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  defaultCron: string;
}

const FIELD_LABELS = ["分钟", "小时", "日", "月", "星期"] as const;

function parseableCron(cron: string): boolean {
  try {
    parseCron(cron);
    return true;
  } catch {
    return false;
  }
}

export async function readScheduleSetting(db: Db = sql): Promise<SourceTableScheduleSetting | null> {
  const [row] = await db<{ value: Partial<SourceTableScheduleSetting> | null }[]>`
    SELECT value FROM settings WHERE key = ${SCHEDULE_KEY}`;
  const value = row?.value;
  if (!value || typeof value !== "object") return null;
  if (typeof value.cron !== "string" || typeof value.enabled !== "boolean") return null;
  return {
    cron: value.cron,
    enabled: value.enabled,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : new Date().toISOString(),
    updatedBy: typeof value.updatedBy === "string" ? value.updatedBy : "admin",
  };
}

export async function writeScheduleSetting(
  setting: SourceTableScheduleSetting,
  actor: string,
  db: Db = sql,
): Promise<void> {
  await db`
    INSERT INTO settings (key, value, updated_by) VALUES (${SCHEDULE_KEY}, ${db.json(setting as never)}, ${actor})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
}

export async function effectiveSchedule(db: Db = sql): Promise<EffectiveSourceTableSchedule> {
  const cfg = syncConfig();
  const raw = await readScheduleSetting(db);
  const saved = raw && parseableCron(raw.cron) ? raw : null;
  const cron = saved?.cron ?? cfg.cron;
  const enabled = saved?.enabled ?? true;
  const effectiveCron = cfg.enabled && enabled ? cron : null;
  return {
    cron,
    enabled,
    effectiveCron,
    source: saved ? "settings" : "env",
    deployEnabled: cfg.enabled,
    updatedAt: saved?.updatedAt ?? null,
    updatedBy: saved?.updatedBy ?? null,
    defaultCron: cfg.cron,
  };
}

/** 调度器每分钟调用：返回当前生效 cron；部署级禁用或后台暂停时返回 null。 */
export async function effectiveCronForScheduler(): Promise<string | null> {
  return (await effectiveSchedule()).effectiveCron;
}

function validateField(token: string, min: number, max: number, isDow: boolean, index: number): string | null {
  const label = FIELD_LABELS[index]!;
  if (token === "") return `第 ${index + 1} 段（${label}）不能为空`;
  for (const part of token.split(",")) {
    if (part === "") return `第 ${index + 1} 段（${label}）存在空的列表项`;
    const pieces = part.split("/");
    if (pieces.length > 2) return `第 ${index + 1} 段（${label}）「${part}」包含多个 / 步长`;
    const base = pieces[0]!;
    const stepText = pieces[1];
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText)) return `第 ${index + 1} 段（${label}）步长「${stepText}」必须是正整数`;
      step = Number(stepText);
      if (!Number.isInteger(step) || step <= 0) return `第 ${index + 1} 段（${label}）步长必须大于 0`;
    }
    let start: number;
    let end: number;
    if (base === "*") {
      start = min;
      end = max;
    } else if (base.includes("-")) {
      const bounds = base.split("-");
      if (bounds.length !== 2 || !/^\d+$/.test(bounds[0]!) || !/^\d+$/.test(bounds[1]!)) {
        return `第 ${index + 1} 段（${label}）「${part}」格式不正确`;
      }
      start = Number(bounds[0]);
      end = Number(bounds[1]);
      if (start < min || end > max) return `第 ${index + 1} 段（${label}）「${part}」超出取值范围（${min}-${max}）`;
      if (start > end) return `第 ${index + 1} 段（${label}）「${part}」区间起始大于结束`;
    } else {
      if (!/^\d+$/.test(base)) return `第 ${index + 1} 段（${label}）「${part}」只支持数字、*、逗号、范围和 /步长`;
      start = Number(base);
      if (start < min || start > max) return `第 ${index + 1} 段（${label}）「${part}」超出取值范围（${min}-${max}）`;
      end = stepText !== undefined ? max : start;
    }
    // 星期允许 7 代表周日；范围本身已在上方按 0-7 校验。
    if (isDow && (start < 0 || end > 7)) return `第 ${index + 1} 段（${label}）「${part}」超出取值范围（0-7）`;
  }
  return null;
}

export type CronValidation = { ok: true; cron: string } | { ok: false; error: string };

/** 校验 5 段 cron、可解析，且任意相邻两次触发间隔不小于 15 分钟（扫描连续 2 天的匹配分钟）。 */
export function validateCron(expr: string): CronValidation {
  const cron = expr.trim();
  if (cron === "") return { ok: false, error: "请填写 cron 表达式" };
  const parts = cron.split(/\s+/);
  if (parts.length !== 5) return { ok: false, error: `需要 5 段 cron（分 时 日 月 周），当前为 ${parts.length} 段` };
  const bounds: Array<[number, number, boolean]> = [[0, 59, false], [0, 23, false], [1, 31, false], [1, 12, false], [0, 7, true]];
  for (let i = 0; i < parts.length; i++) {
    const [min, max, isDow] = bounds[i]!;
    const problem = validateField(parts[i]!, min, max, isDow, i);
    if (problem) return { ok: false, error: problem };
  }
  let parsed: ReturnType<typeof parseCron>;
  try {
    parsed = parseCron(cron);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? `无法解析 cron 表达式：${error.message}` : "无法解析 cron 表达式" };
  }
  const start = floorToMinute(Date.now());
  let previous: number | null = null;
  for (let i = 1; i <= 2 * 24 * 60; i++) {
    const at = start + i * 60_000;
    if (!matchesCron(parsed, at)) continue;
    if (previous !== null) {
      const gap = Math.round((at - previous) / 60_000);
      if (gap < MIN_SCHEDULE_INTERVAL_MINUTES) {
        return { ok: false, error: `触发间隔不能小于 15 分钟（当前约 ${gap} 分钟）` };
      }
    }
    previous = at;
  }
  return { ok: true, cron };
}

export function validateScheduleInput(input: unknown): { enabled: boolean; cron: string; reason: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("请求体必须是 JSON 对象");
  const b = input as Record<string, unknown>;
  if (typeof b.enabled !== "boolean") throw badRequest("enabled 必须是布尔值");
  if (typeof b.cron !== "string") throw badRequest("cron 必须是字符串");
  if (typeof b.reason !== "string") throw badRequest("请填写变更理由");
  const reason = b.reason.trim();
  if (reason === "") throw badRequest("请填写变更理由");
  if (reason.length > MAX_SCHEDULE_REASON_LENGTH) throw badRequest(`理由不能超过 ${MAX_SCHEDULE_REASON_LENGTH} 字`);
  const checked = validateCron(b.cron);
  if (!checked.ok) throw badRequest(checked.error);
  return { enabled: b.enabled, cron: checked.cron, reason };
}

/** 供后台展示的接下来 N 次运行时间；非法 cron 时返回空数组。 */
export function nextRunsFor(cron: string | null, count = 3): string[] {
  if (!cron) return [];
  try {
    return nextRunTimes(cron, count);
  } catch {
    return [];
  }
}
