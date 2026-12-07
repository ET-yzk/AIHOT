-- 总览筛选：region = ANY(...)。
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_table_rows_region_idx ON source_table_rows (region);
