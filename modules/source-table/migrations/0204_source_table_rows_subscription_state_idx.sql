-- 总览筛选：subscription_state = ANY(...)。
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_table_rows_subscription_state_idx ON source_table_rows (subscription_state);
