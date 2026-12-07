-- 总览筛选：lifecycle = ANY(...)。
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_table_rows_lifecycle_idx ON source_table_rows (lifecycle);
