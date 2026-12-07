-- 总览搜索：summary ILIKE '%词%'。
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_table_rows_summary_trgm_idx ON source_table_rows USING gin (summary gin_trgm_ops);
