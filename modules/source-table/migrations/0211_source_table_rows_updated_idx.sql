-- 总览默认排序：updated_on DESC NULLS LAST, code ASC NULLS LAST（read.ts 的 SORTS.updated）。
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_table_rows_updated_idx ON source_table_rows (updated_on DESC NULLS LAST, code ASC NULLS LAST);
