-- 总览筛选：cert_type = ANY(...)。
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_table_rows_cert_type_idx ON source_table_rows (cert_type);
