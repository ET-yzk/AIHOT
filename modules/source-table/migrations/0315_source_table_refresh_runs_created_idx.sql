-- 运行历史按 created_at 倒序分页；保留最近 200 条（收尾时裁剪）。
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_table_refresh_runs_created_idx ON source_table_refresh_runs (created_at DESC);
