-- 飞书解读文档的站内快照：按链接地址存最后一次成功正文与最近一次抓取结果；刷新失败保留旧正文。
CREATE TABLE IF NOT EXISTS source_table_docs (
  url text PRIMARY KEY,
  revision_id text,
  content_html text,
  synced_at timestamptz,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  error text
);
