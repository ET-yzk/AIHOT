-- 业务解读链接（飞书文档链接）：页面「业务解读」标签读取。
ALTER TABLE source_table_rows ADD COLUMN IF NOT EXISTS business_interpretation_url text;
