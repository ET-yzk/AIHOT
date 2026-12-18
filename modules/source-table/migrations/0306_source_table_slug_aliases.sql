-- 法规编号改正后 slug 会变；旧 slug 记在这里，重定向到该记录当前的 slug。
CREATE TABLE IF NOT EXISTS source_table_slug_aliases (
  slug text PRIMARY KEY,
  record_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
