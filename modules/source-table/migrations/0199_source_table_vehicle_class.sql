-- 飞书「信源表_v2.0」新增「车型分类」单选（乘用车 / 商用车 / 两者兼有 / 未明确）。
-- 历史行先留空，等下一轮同步从飞书带回；页面按「—」显示。
ALTER TABLE source_table_rows ADD COLUMN IF NOT EXISTS vehicle_class text;
