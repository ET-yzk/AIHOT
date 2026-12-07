-- 总览搜索：code ILIKE '%词%'（pg_trgm 让前后通配也能走索引）。
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_table_rows_code_trgm_idx ON source_table_rows USING gin (code gin_trgm_ops);
