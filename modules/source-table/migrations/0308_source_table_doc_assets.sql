-- 解读文档里下载到站内的白名单图片，正文的 img src 指向 /api/site/source-table/media/<token>。
CREATE TABLE IF NOT EXISTS source_table_doc_assets (
  token text PRIMARY KEY,
  content_type text NOT NULL,
  body bytea NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
