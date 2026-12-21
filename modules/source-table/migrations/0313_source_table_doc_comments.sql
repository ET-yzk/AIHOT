-- 解读文档评论：随文档快照同步保存飞书云文档评论（引用片段 + 正文），供阅读页侧栏展示。
CREATE TABLE IF NOT EXISTS source_table_doc_comments (
  url text NOT NULL,
  comment_id text NOT NULL,
  quote text,
  content text NOT NULL,
  is_solved boolean NOT NULL DEFAULT false,
  created_at timestamptz,
  synced_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (url, comment_id)
);
