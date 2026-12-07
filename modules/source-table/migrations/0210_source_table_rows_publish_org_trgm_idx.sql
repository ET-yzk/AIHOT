-- 总览搜索：publish_org ILIKE '%词%'。
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_table_rows_publish_org_trgm_idx ON source_table_rows USING gin (publish_org gin_trgm_ops);
