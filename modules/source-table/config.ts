// 法规信源表的部署级配置读取与展示辅助：凭据/表格身份来自环境变量或 integrations 凭据分组，
// 页面只读展示（App Token 脱敏）；运行期日程由 schedule.ts 的 settings 覆盖。
import { SOURCE_TABLE_SCHEDULE_PRESETS } from "@aihot/contracts/admin";
import { config, credential } from "@aihot/backend/config";

export const SOURCE_TABLE_NAME = "信源表_v2.0";
export const SOURCE_TABLE_ENV = {
  appToken: "FEISHU_SOURCE_TABLE_APP_TOKEN",
  tableId: "FEISHU_SOURCE_TABLE_TABLE_ID",
  webUrl: "FEISHU_SOURCE_TABLE_WEB_URL",
} as const;

/** What the module needs from the environment; the admin shows missing variable names only. */
export interface SourceTableConfig {
  appToken: string | null;
  tableId: string | null;
  webUrl: string | null;
  enabled: boolean;
  cron: string;
  configured: boolean;
  missingEnv: string[];
}

export function syncConfig(): SourceTableConfig {
  const appToken = credential("integrations", SOURCE_TABLE_ENV.appToken);
  const tableId = credential("integrations", SOURCE_TABLE_ENV.tableId);
  const webUrl = credential("integrations", SOURCE_TABLE_ENV.webUrl);
  const missingEnv = [
    ...(appToken ? [] : [SOURCE_TABLE_ENV.appToken]),
    ...(tableId ? [] : [SOURCE_TABLE_ENV.tableId]),
  ];
  return {
    appToken,
    tableId,
    webUrl,
    enabled: config.sourceTableSyncEnabled,
    cron: config.sourceTableSyncCron,
    configured: Boolean(appToken && tableId),
    missingEnv,
  };
}

/** 页面只展示脱敏后的凭据标识（保留前 5 后 4 位）。 */
export function maskToken(value: string | null): string | null {
  if (!value) return null;
  if (value.length <= 9) return "••••";
  return `${value.slice(0, 5)}••••${value.slice(-4)}`;
}

/** 「每 6 小时」「每天 02:00」这样的展示文案；预设优先，其余按表达式推导。 */
export function everyLabel(cron: string): string {
  const trimmed = cron.trim();
  const preset = SOURCE_TABLE_SCHEDULE_PRESETS.find((item) => item.cron === trimmed);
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
  return trimmed;
}
