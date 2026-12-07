-- 总览筛选：business_categories && ARRAY[...]（数组重叠）。
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_table_rows_business_categories_idx ON source_table_rows USING gin (business_categories);
