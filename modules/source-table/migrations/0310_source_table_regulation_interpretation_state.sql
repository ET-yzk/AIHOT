-- 解读状态在飞书改为多选并按法规/业务拆分：新增法规解读状态列（AI解读 / 人工审核 / 人工解读）。
ALTER TABLE source_table_rows ADD COLUMN IF NOT EXISTS regulation_interpretation_state text;
