// 后台日程展示用的 5 段 cron 解析、校验与下次运行时间（北京时间；换算统一走 contracts/time）。
import { SOURCE_TABLE_SCHEDULE_PRESETS } from "@aihot/contracts/admin";
import { beijingParts } from "@aihot/contracts/time";

export interface SchedulePreset {
  label: string;
  cron: string;
}

export const SCHEDULE_PRESETS: ReadonlyArray<SchedulePreset> = SOURCE_TABLE_SCHEDULE_PRESETS;

const FIELD_LABELS = ["分钟", "小时", "日", "月", "星期"] as const;

interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  doms: Set<number>;
  months: Set<number>;
  dows: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseField(token: string, min: number, max: number, isDow: boolean): { values: Set<number>; wildcard: boolean } {
  const values = new Set<number>();
  const wildcard = token === "*";
  if (token === "") throw new Error("不能为空");
  for (const part of token.split(",")) {
    if (part === "") throw new Error("存在空的列表项");
    const pieces = part.split("/");
    if (pieces.length > 2) throw new Error(`「${part}」包含多个 / 步长`);
    const base = pieces[0]!;
    const stepText = pieces[1];
    let step = 1;
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText)) throw new Error(`步长「${stepText}」必须是正整数`);
      step = Number(stepText);
      if (!Number.isInteger(step) || step <= 0) throw new Error("步长必须大于 0");
    }
    let start: number;
    let end: number;
    if (base === "*") {
      start = min;
      end = max;
    } else if (base.includes("-")) {
      const bounds = base.split("-");
      if (bounds.length !== 2 || !/^\d+$/.test(bounds[0]!) || !/^\d+$/.test(bounds[1]!)) throw new Error(`「${part}」格式不正确`);
      start = Number(bounds[0]);
      end = Number(bounds[1]);
      if (start < min || end > max) throw new Error(`「${part}」超出取值范围（${min}-${max}）`);
      if (start > end) throw new Error(`「${part}」的区间起始大于结束`);
    } else {
      if (!/^\d+$/.test(base)) throw new Error(`「${part}」只支持数字、*、逗号、范围和 /步长`);
      start = Number(base);
      if (start < min || start > max) throw new Error(`「${part}」超出取值范围（${min}-${max}）`);
      end = stepText !== undefined ? max : start;
    }
    for (let value = start; value <= end; value += step) values.add(isDow && value === 7 ? 0 : value);
  }
  if (!values.size) throw new Error("不能为空");
  return { values, wildcard };
}

export function parseCron(expr: string): ParsedCron {
  const trimmed = expr.trim();
  const parts = trimmed === "" ? [] : trimmed.split(/\s+/);
  if (parts.length !== 5) throw new Error(`需要 5 段 cron（分 时 日 月 周），当前为 ${parts.length} 段`);
  const parse = (index: number, min: number, max: number, isDow: boolean) => {
    try {
      return parseField(parts[index]!, min, max, isDow);
    } catch (error) {
      throw new Error(`第 ${index + 1} 段（${FIELD_LABELS[index]}）${errorText(error)}`);
    }
  };
  const minutes = parse(0, 0, 59, false);
  const hours = parse(1, 0, 23, false);
  const doms = parse(2, 1, 31, false);
  const months = parse(3, 1, 12, false);
  const dows = parse(4, 0, 7, true);
  return {
    minutes: minutes.values,
    hours: hours.values,
    doms: doms.values,
    months: months.values,
    dows: dows.values,
    domWildcard: doms.wildcard,
    dowWildcard: dows.wildcard,
  };
}

function cronMatches(parsed: ParsedCron, ms: number): boolean {
  const p = beijingParts(ms);
  if (!parsed.months.has(p.month) || !parsed.hours.has(p.hour) || !parsed.minutes.has(p.minute)) return false;
  const dom = parsed.doms.has(p.day);
  const dow = parsed.dows.has(p.weekday);
  return !parsed.domWildcard && !parsed.dowWildcard ? dom || dow : dom && dow;
}

export type CronValidation = { ok: true; cron: string } | { ok: false; error: string };

/** 校验：5 段、可解析、相邻触发间隔不小于 15 分钟（扫描连续 2 天内的匹配分钟）。 */
export function validateCron(expr: string): CronValidation {
  const cron = expr.trim();
  if (!cron) return { ok: false, error: "请填写 cron 表达式" };
  let parsed: ParsedCron;
  try {
    parsed = parseCron(cron);
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
  const start = Math.floor(Date.now() / 60_000) * 60_000;
  let previous: number | null = null;
  for (let i = 1; i <= 2 * 24 * 60; i++) {
    const t = start + i * 60_000;
    if (!cronMatches(parsed, t)) continue;
    if (previous !== null) {
      const gap = Math.round((t - previous) / 60_000);
      if (gap < 15) return { ok: false, error: `触发间隔不能小于 15 分钟（当前约 ${gap} 分钟）` };
    }
    previous = t;
  }
  return { ok: true, cron };
}

/** 从 fromMs 的下一分钟起，按北京时间语义找接下来 count 次运行时刻；最多向后看 366 天。 */
export function nextRunTimes(cron: string, count = 3, fromMs = Date.now()): string[] {
  const parsed = parseCron(cron);
  const out: string[] = [];
  if (count <= 0) return out;
  const start = Math.floor(fromMs / 60_000) * 60_000;
  const limit = 366 * 24 * 60;
  for (let i = 1; i <= limit && out.length < count; i++) {
    const t = start + i * 60_000;
    if (cronMatches(parsed, t)) out.push(new Date(t).toISOString());
  }
  return out;
}

export function presetForCron(cron: string): SchedulePreset | undefined {
  const trimmed = cron.trim();
  return SCHEDULE_PRESETS.find((preset) => preset.cron === trimmed);
}

export function everyLabel(cron: string): string {
  const trimmed = cron.trim();
  const preset = presetForCron(trimmed);
  if (preset) return preset.label;
  const multi = /^\*\/(\d+) \* \* \* \*$/.exec(trimmed);
  if (multi) {
    const minutes = Number(multi[1]);
    if (minutes > 0 && minutes % 60 === 0) return `每 ${minutes / 60} 小时`;
    return `每 ${minutes} 分钟`;
  }
  const hourly = /^0 \*\/(\d+) \* \* \*$/.exec(trimmed);
  if (hourly) {
    const hours = Number(hourly[1]);
    if (Number.isFinite(hours) && hours > 0) return `每 ${hours} 小时`;
  }
  if (/^0 \* \* \* \*$/.test(trimmed)) return "每小时";
  const daily = /^(\d+) (\d+) \* \* \*$/.exec(trimmed);
  if (daily) return `每天 ${daily[2]!.padStart(2, "0")}:${daily[1]!.padStart(2, "0")}`;
  return trimmed || "—";
}
