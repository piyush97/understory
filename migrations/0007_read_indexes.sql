-- Composite indexes that eliminate full published-article scans on source,
-- topic, source+topic, related-article, topic-count, source-count, and
-- burst-window pruning queries. Purely additive: no rows are modified.

CREATE INDEX IF NOT EXISTS articles_source_published_idx
  ON articles (status, source_id, published_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS articles_topic_published_idx
  ON articles (status, topic_id, published_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS articles_source_topic_published_idx
  ON articles (status, source_id, topic_id, published_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS articles_source_status_idx
  ON articles (source_id, status);

CREATE INDEX IF NOT EXISTS api_burst_window_idx
  ON api_burst (window_start);
