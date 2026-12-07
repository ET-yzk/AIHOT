-- 总览筛选：vehicle_class = ANY(...)。
CREATE INDEX CONCURRENTLY IF NOT EXISTS source_table_rows_vehicle_class_idx ON source_table_rows (vehicle_class);
