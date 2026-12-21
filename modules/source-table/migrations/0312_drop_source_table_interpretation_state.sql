-- 旧的单值解读状态已拆成法规/业务两列，不再读取。
ALTER TABLE source_table_rows DROP COLUMN IF EXISTS interpretation_state;
