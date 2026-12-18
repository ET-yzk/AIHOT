-- 法规解读链接（飞书文档链接）：与原文链接分开存，页面「法规解读」标签读取。
ALTER TABLE source_table_rows ADD COLUMN IF NOT EXISTS regulation_interpretation_url text;
