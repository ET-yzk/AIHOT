-- 解读文档标题：随文档 meta 保存最近一次成功的飞书文档名；刷新失败时保留旧标题。
ALTER TABLE source_table_docs ADD COLUMN IF NOT EXISTS title text;
