-- 总览筛选：archived_state = ANY(...)。
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_table_rows_archived_state_idx ON source_table_rows (archived_state);
