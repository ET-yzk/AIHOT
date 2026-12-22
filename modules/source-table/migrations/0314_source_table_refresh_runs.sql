-- 法规信源手动/定时刷新任务：同一时刻至多一个 queued/running 记录（claimRun 的 advisory lock 保证）。
-- targets 存本次目标：rows 为 { record_ids: [...] }，docs 为 { urls: [...], force: bool }，table 为 {}。
CREATE TABLE IF NOT EXISTS source_table_refresh_runs (
  id bigserial PRIMARY KEY,
  trigger_kind text NOT NULL,
  scope text NOT NULL,
  status text NOT NULL,
  actor text NOT NULL,
  targets jsonb NOT NULL DEFAULT '{}'::jsonb,
  summary jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
