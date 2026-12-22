// 信源表配置：把「部署级环境变量（连接/凭据/硬开关/兜底默认）」与「后台可调日程」摆在一屏，
// 并标出当前生效规则与来源，避免同名配置在 env 与页面之间看起来重复、难以判断谁生效。
import type { ReactNode } from "react";
import type { AdminSourceTableResponse } from "@aihot/contracts/admin";
import { Badge, Card } from "../ui";
import { IconExternal, IconInfo } from "../../../components/icons";
import { bj } from "../format";
import { everyLabel } from "./cron";

const ENV = {
  appToken: "FEISHU_SOURCE_TABLE_APP_TOKEN",
  tableId: "FEISHU_SOURCE_TABLE_TABLE_ID",
  webUrl: "FEISHU_SOURCE_TABLE_WEB_URL",
  deployEnabled: "SOURCE_TABLE_SYNC_ENABLED",
  defaultCron: "SOURCE_TABLE_SYNC_CRON",
} as const;

function ConfigTile({
  label,
  badge,
  children,
  env,
  source,
  note,
}: {
  label: ReactNode;
  badge?: ReactNode;
  children: ReactNode;
  env?: ReactNode;
  source?: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-tile bg-well/40 p-3 ring-1 ring-line-soft">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-ui-caption-lg font-medium text-ink-3">{label}</span>
        {badge}
      </div>
      <div className="mt-1.5 break-words text-ui-label-lg font-medium text-ink">{children}</div>
      {env && <div className="mt-1 break-all font-mono text-ui-caption-md text-ink-4">{env}</div>}
      {source && <div className="mt-1 text-ui-caption leading-snug text-ink-3">{source}</div>}
      {note && <div className="mt-1 text-ui-caption leading-relaxed text-ink-4">{note}</div>}
    </div>
  );
}

export function ConfigCard({ state }: { state: AdminSourceTableResponse }) {
  const config = state.config;
  const schedule = state.schedule;
  const appTokenReady = Boolean(config.app_token_masked);
  const tableIdReady = Boolean(config.table_id);
  const webUrlReady = Boolean(config.web_url);
  const scheduleBadge = !state.deploy_enabled ? (
    <Badge tone="bad">部署级禁用</Badge>
  ) : !schedule.enabled ? (
    <Badge tone="warn">已暂停</Badge>
  ) : (
    <Badge tone="ok">启用</Badge>
  );
  const scheduleSource = schedule.updated_by
    ? `后台设置 · ${schedule.updated_by} 更新于 ${bj(schedule.updated_at, true)}`
    : "部署默认（尚未保存后台日程）";

  const effectiveText = !state.deploy_enabled
    ? "部署级开关已关闭：自动同步与手动刷新都不会运行，后台无法绕过。"
    : !state.configured
      ? "飞书连接未配置：定时同步会失败，手动刷新不可用；补齐缺失的环境变量并重启后再试。"
      : schedule.enabled
        ? `当前生效：后台日程「${schedule.cron}」（${everyLabel(schedule.cron)}）${schedule.updated_by ? "，由后台设置覆盖部署默认" : "，来自部署默认（后台尚未保存日程）"}。`
        : "后台日程已暂停：自动同步不会运行；手动刷新仍可用（前提是部署级开关开启）。";

  return (
    <div data-testid="config-card">
      <Card title="信源表配置" right={<span>环境变量只读 · 后台日程可改</span>}>
        <div className="space-y-4">
          <section>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h3 className="text-ui-caption-lg font-semibold tracking-wide text-ink-3">连接与凭据</h3>
              <span className="text-ui-caption leading-snug text-ink-4">
                来源：环境变量 / integrations 凭据分组（环境变量优先）· 页面只读，修改需更新部署并重启 api 与 worker
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <ConfigTile label="飞书表格" badge={<Badge tone="muted">只读镜像</Badge>} note="字段编辑请回飞书多维表格；站内只负责同步与快照">
                <span className="font-mono">{config.table_name}</span>
              </ConfigTile>
              <ConfigTile
                label="App Token（脱敏）"
                badge={appTokenReady ? <Badge tone="ok">已配置</Badge> : <Badge tone="bad">未配置</Badge>}
                env={ENV.appToken}
                note="Base 的 app_token；页面只展示脱敏值，完整值只保留在部署配置中"
              >
                <span className="font-mono">{config.app_token_masked ?? "—"}</span>
              </ConfigTile>
              <ConfigTile
                label="Table ID"
                badge={tableIdReady ? <Badge tone="ok">已配置</Badge> : <Badge tone="bad">未配置</Badge>}
                env={ENV.tableId}
                note="决定镜像哪一张多维表格；换表属于部署变更，需备份并重启"
              >
                <span className="font-mono">{config.table_id ?? "—"}</span>
              </ConfigTile>
              <ConfigTile
                label="表格链接"
                badge={webUrlReady ? <Badge tone="ok">已配置</Badge> : <Badge tone="muted">未配置</Badge>}
                env={ENV.webUrl}
                note="页头「打开飞书表格」与公开页数据源链接使用；留空则不显示外链"
              >
                {config.web_url ? (
                  <a
                    href={config.web_url}
                    target="_blank"
                    rel="noreferrer"
                    title={config.web_url}
                    className="inline-flex max-w-full items-center gap-1 text-accent hover:underline"
                  >
                    <span className="truncate">{config.web_url}</span>
                    <IconExternal size={13} className="shrink-0" />
                  </a>
                ) : (
                  <span className="text-ink-4">—</span>
                )}
              </ConfigTile>
            </div>
          </section>

          <section>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h3 className="text-ui-caption-lg font-semibold tracking-wide text-ink-3">同步策略与生效优先级</h3>
              <span className="text-ui-caption leading-snug text-ink-4">
                同一时刻只有一个生效日程；环境变量是部署开关与兜底默认，后台只改运行期日程
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              <ConfigTile
                label="部署级同步开关"
                badge={config.deploy_enabled ? <Badge tone="ok">已开启</Badge> : <Badge tone="bad">已关闭（部署级禁用）</Badge>}
                env={`${ENV.deployEnabled}=${String(config.deploy_enabled)}`}
                note="硬开关：关闭后自动同步与手动刷新都不可用，后台无法绕过；修改需改环境变量并重启 api/worker"
              >
                {config.deploy_enabled ? "允许自动同步与手动刷新" : "自动同步与手动刷新全部禁用"}
              </ConfigTile>
              <ConfigTile
                label="部署默认频率"
                badge={<Badge tone="muted">兜底默认</Badge>}
                env={ENV.defaultCron}
                note="仅在后台尚未保存日程时生效；后台保存过日程后，以「定时同步」里的设置为准"
              >
                <span className="font-mono">{config.default_cron}</span>
                <span className="ml-1.5 text-ui-caption-lg font-normal text-ink-3">（{everyLabel(config.default_cron)}）</span>
              </ConfigTile>
              <ConfigTile
                label="后台日程（运行时配置）"
                badge={scheduleBadge}
                env="settings['source_table.schedule']"
                source={scheduleSource}
                note="可在上方「定时同步」修改：保存需填写理由并写审计，≤ 1 个调度 tick（约 1 分钟）生效，无需重启"
              >
                <span className="font-mono">{schedule.enabled ? "启用" : "已暂停"}</span>
                <span className="ml-1.5 text-ui-label text-ink-2">·</span>
                <span className="ml-1.5 font-mono">{schedule.cron}</span>
                <span className="ml-1.5 text-ui-caption-lg font-normal text-ink-3">（{everyLabel(schedule.cron)}）</span>
              </ConfigTile>
            </div>
          </section>

          <div className="flex items-start gap-2 rounded-tile bg-bg-sunk/60 px-3 py-2.5 text-ui-caption leading-relaxed text-ink-3 ring-1 ring-line-soft">
            <IconInfo size={15} className="mt-0.5 shrink-0 text-ink-4" />
            <div className="min-w-0 space-y-0.5">
              <p>
                <span className="font-medium text-ink-2">生效规则：</span>
                {effectiveText}
              </p>
              <p className="text-ink-4">
                优先级：部署级开关（关闭则全禁）→ 后台日程（已保存即覆盖）→ 部署默认频率。环境变量只做部署事实与兜底；日常启停与调频只在「定时同步」里做。
              </p>
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
