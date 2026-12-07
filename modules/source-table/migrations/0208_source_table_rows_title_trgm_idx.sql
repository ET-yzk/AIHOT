-- 总览搜索：title ILIKE '%词%'。
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_table_rows_title_trgm_idx ON source_table_rows USING gin (title gin_trgm_ops);
