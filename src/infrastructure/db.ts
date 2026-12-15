import type {
  Article,
  ArticleWithSource,
  Job,
  JobKind,
  PublishedArticle,
  RevisionRow,
  SourceRow,
  Topic,
} from "../domain/article";
import type { FeedCursor } from "../domain/pagination";
import { searchableText, validateExplanation, type Explanation } from "../domain/explanation";
import { estimateReadingMinutes } from "../domain/source";
import { LEAD_WINDOW_DAYS } from "../domain/selection";

type ArticleRow = {
  id: string;
  source_id: string;
  canonical_url: string;
  original_title: string;
  published_at: string;
  discovered_at: string;
  author: string | null;
  summary: string | null;
  slug: string;
  status: string;
  context_headline: string | null;
  dek: string | null;
  topic_id: string | null;
  reading_minutes: number | null;
  published_revision_id: string | null;
  last_error: string | null;
  selection_score: number;
  selection_reason: string | null;
  duplicate_of: string | null;
  created_at: string;
  updated_at: string;
};

type ArticleSourceRow = ArticleRow & {
  source_name: string;
  source_site_url: string;
  source_host: string;
  topic_label: string | null;
};

type RevisionDbRow = {
  id: string;
  article_id: string;
  snapshot_id: string;
  status: string;
  content_json: string;
  provenance_json: string;
  model_id: string;
  prompt_version: string;
  schema_version: string;
  created_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
  review_note: string | null;
};

function mapRevision(row: RevisionDbRow): RevisionRow {
  return {
    id: row.id,
    articleId: row.article_id,
    snapshotId: row.snapshot_id,
    status: row.status as RevisionRow["status"],
    contentJson: row.content_json,
    provenanceJson: row.provenance_json,
    modelId: row.model_id,
    promptVersion: row.prompt_version,
    schemaVersion: row.schema_version,
    createdAt: row.created_at,
    reviewedAt: row.reviewed_at,
    reviewedBy: row.reviewed_by,
    reviewNote: row.review_note,
  };
}

function mapArticle(row: ArticleRow): Article {
  return {
    id: row.id,
    sourceId: row.source_id,
    canonicalUrl: row.canonical_url,
    originalTitle: row.original_title,
    publishedAt: row.published_at,
    discoveredAt: row.discovered_at,
    author: row.author,
    summary: row.summary,
    slug: row.slug,
    status: row.status as Article["status"],
    contextHeadline: row.context_headline,
    dek: row.dek,
    topicId: row.topic_id,
    readingMinutes: row.reading_minutes,
    publishedRevisionId: row.published_revision_id,
    lastError: row.last_error,
    selectionScore: row.selection_score,
    selectionReason: row.selection_reason,
    duplicateOf: row.duplicate_of,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapArticleWithSource(row: ArticleSourceRow): ArticleWithSource {
  return {
    ...mapArticle(row),
    sourceName: row.source_name,
    sourceSiteUrl: row.source_site_url,
    sourceHost: row.source_host,
    topicLabel: row.topic_label,
  };
}

const ARTICLE_SELECT = `
  SELECT a.*, s.name AS source_name, s.site_url AS source_site_url, s.host AS source_host,
         t.label AS topic_label
  FROM articles a
  JOIN sources s ON s.id = a.source_id
  LEFT JOIN topics t ON t.id = a.topic_id
`;

export async function listFeedArticles(
  db: D1Database,
  options: { cursor?: FeedCursor | null; topic?: string | null; limit?: number },
): Promise<ArticleWithSource[]> {
  const page = await listFeedPage(db, options);
  return page.items;
}

export async function listFeedPage(
  db: D1Database,
  options: { cursor?: FeedCursor | null; topic?: string | null; source?: string | null; limit?: number },
): Promise<{ items: ArticleWithSource[]; hasMore: boolean }> {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 50);
  const bindings: unknown[] = [];
  const where: string[] = ["a.status = 'published'"];

  if (options.topic) {
    where.push(`EXISTS (
      SELECT 1 FROM article_topics at WHERE at.article_id = a.id AND at.topic_id = ?
    )`);
    bindings.push(options.topic);
  }

  if (options.source) {
    where.push("a.source_id = ?");
    bindings.push(options.source);
  }

  if (options.cursor) {
    // Composite range predicate: SQLite can seek the (published_at, id) index
    // instead of walking every newer row (verified with EXPLAIN QUERY PLAN).
    where.push("(a.published_at, a.id) < (?, ?)");
    bindings.push(options.cursor.publishedAt, options.cursor.id);
  }

  bindings.push(limit + 1);
  const result = await db
    .prepare(
      `${ARTICLE_SELECT}
       WHERE ${where.join(" AND ")}
       ORDER BY a.published_at DESC, a.id DESC
       LIMIT ?`,
    )
    .bind(...bindings)
    .all<ArticleSourceRow>();

  const rows = (result.results ?? []).map(mapArticleWithSource);
  return {
    items: rows.slice(0, limit),
    hasMore: rows.length > limit,
  };
}

const SEARCH_TERM = /[a-z0-9]+/g;
// FTS5 boolean keywords are dropped so natural-language "or"/"and" do not
// become operator-shaped terms. Everything else is quoted and prefixed.
const FTS_KEYWORDS = new Set(["and", "or", "not", "near"]);

/**
 * Full-text search over published explainers.
 *
 * The query is tokenized to alphanumeric terms and each term becomes a quoted
 * FTS5 prefix (`"http"*`). User punctuation never reaches FTS5 syntax, so
 * operators such as OR, *, and "--" are inert. Terms shorter than two
 * characters cannot match a prefix index and are dropped, which also makes an
 * empty or one-character query return no rows.
 */
export type SearchSort = "relevance" | "newest";
export const SEARCH_PAGE_SIZE = 20;
export const SEARCH_MAX_PAGE = 10;

// bm25() weights follow the search_index column order:
// article_id, slug (both UNINDEXED), title, dek, body. A title hit outranks a
// dek hit, which outranks a passing mention in the body.
const SEARCH_RANK = "bm25(search_index, 0.0, 0.0, 10.0, 4.0, 1.0)";

function searchMatch(query: string): string | null {
  const terms = [
    ...new Set(
      (query.toLowerCase().match(SEARCH_TERM) ?? []).filter(
        (term) => term.length > 1 && !FTS_KEYWORDS.has(term),
      ),
    ),
  ];
  return terms.length === 0 ? null : terms.map((term) => `"${term}"*`).join(" AND ");
}

/**
 * One page of search results, best match first by default. Relevance is
 * FTS5 bm25 with title and dek weighted over body; ties and the "newest"
 * sort fall back to publication date. Pages are offset-based (a bm25 score
 * is not a stable cursor) and capped at SEARCH_MAX_PAGE.
 */
export type SearchResult = ArticleWithSource & { snippet: string | null };

export async function searchArticlePage(
  db: D1Database,
  query: string,
  options: {
    page?: number;
    limit?: number;
    sort?: SearchSort;
    topic?: string | null;
    source?: string | null;
  } = {},
): Promise<{ items: SearchResult[]; total: number; hasMore: boolean }> {
  const match = searchMatch(query);
  if (!match) return { items: [], total: 0, hasMore: false };
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? SEARCH_PAGE_SIZE), 1), 50);
  const page = Math.min(Math.max(Math.trunc(options.page ?? 1), 1), SEARCH_MAX_PAGE);
  const order = options.sort === "newest"
    ? "a.published_at DESC, a.id DESC"
    : "h.score ASC, a.published_at DESC, a.id DESC";

  const extraWhere: string[] = [];
  const extraBindings: unknown[] = [];
  if (options.topic) {
    extraWhere.push(
      "EXISTS (SELECT 1 FROM article_topics at WHERE at.article_id = a.id AND at.topic_id = ?)",
    );
    extraBindings.push(options.topic);
  }
  if (options.source) {
    extraWhere.push("a.source_id = ?");
    extraBindings.push(options.source);
  }
  const filterSql = extraWhere.length > 0 ? ` AND ${extraWhere.join(" AND ")}` : "";

  const [rows, count] = await Promise.all([
    db
      .prepare(
        `WITH h AS (
           SELECT article_id, ${SEARCH_RANK} AS score,
                  COALESCE(
                    NULLIF(snippet(search_index, 4, '\u0001', '\u0002', '…', 22), ''),
                    snippet(search_index, 3, '\u0001', '\u0002', '…', 22)
                  ) AS match_snippet
           FROM search_index WHERE search_index MATCH ?
         )
         SELECT a.*, s.name AS source_name, s.site_url AS source_site_url, s.host AS source_host,
                t.label AS topic_label, h.match_snippet
         FROM h
         JOIN articles a ON a.id = h.article_id
         JOIN sources s ON s.id = a.source_id
         LEFT JOIN topics t ON t.id = a.topic_id
         WHERE a.status = 'published'${filterSql}
         ORDER BY ${order}
         LIMIT ? OFFSET ?`,
      )
      .bind(match, ...extraBindings, limit + 1, (page - 1) * limit)
      .all<ArticleSourceRow & { match_snippet: string | null }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS total FROM articles a
         WHERE a.status = 'published'${filterSql}
           AND a.id IN (SELECT article_id FROM search_index WHERE search_index MATCH ?)`,
      )
      .bind(...extraBindings, match)
      .first<{ total: number }>(),
  ]);
  const records: SearchResult[] = (rows.results ?? []).map((row) => ({
    ...mapArticleWithSource(row),
    snippet: row.match_snippet?.includes("\u0001") ? row.match_snippet : null,
  }));
  const hasMore = records.length > limit && page < SEARCH_MAX_PAGE;
  return { items: records.slice(0, limit), total: count?.total ?? 0, hasMore };
}

export async function searchArticles(
  db: D1Database,
  query: string,
  limit = SEARCH_PAGE_SIZE,
): Promise<ArticleWithSource[]> {
  return (await searchArticlePage(db, query, { limit })).items;
}

export async function listPendingArticles(
  db: D1Database,
  limit = 4,
): Promise<ArticleWithSource[]> {
  const result = await db
    .prepare(
      `${ARTICLE_SELECT}
       WHERE a.status IN ('discovered', 'extracting', 'generating', 'review')
       ORDER BY a.published_at DESC, a.id DESC
       LIMIT ?`,
    )
    .bind(limit)
    .all<ArticleSourceRow>();
  return (result.results ?? []).map(mapArticleWithSource);
}

export async function getFeedLead(db: D1Database): Promise<PublishedArticle | null> {
  const windowStart = new Date(Date.now() - LEAD_WINDOW_DAYS * 86_400_000).toISOString();
  const select = `SELECT a.*, s.name AS source_name, s.site_url AS source_site_url, s.host AS source_host,
                        t.label AS topic_label,
                        r.content_json AS revision_content, r.provenance_json AS revision_provenance
                 FROM articles a
                 JOIN sources s ON s.id = a.source_id
                 LEFT JOIN topics t ON t.id = a.topic_id
                 JOIN explanation_revisions r ON r.id = a.published_revision_id`;
  let result = await db
    .prepare(
      `${select}
       WHERE a.status = 'published' AND a.duplicate_of IS NULL AND a.published_at >= ?
       ORDER BY a.selection_score DESC, a.published_at DESC, a.id DESC
       LIMIT 1`,
    )
    .bind(windowStart)
    .first<ArticleSourceRow & { revision_content: string; revision_provenance: string }>();

  if (!result) {
    result = await db
      .prepare(
        `${select}
         WHERE a.status = 'published'
         ORDER BY a.published_at DESC, a.id DESC
         LIMIT 1`,
      )
      .first<ArticleSourceRow & { revision_content: string; revision_provenance: string }>();
  }

  if (!result) return null;
  return {
    ...mapArticleWithSource(result),
    revisionId: result.published_revision_id ?? "",
    revisionContent: result.revision_content,
    revisionProvenance: result.revision_provenance,
  };
}

export async function getPublishedArticleBySlug(
  db: D1Database,
  slug: string,
): Promise<PublishedArticle | null> {
  const result = await db
    .prepare(
      `SELECT a.*, s.name AS source_name, s.site_url AS source_site_url, s.host AS source_host,
              t.label AS topic_label,
              r.content_json AS revision_content, r.provenance_json AS revision_provenance
       FROM articles a
       JOIN sources s ON s.id = a.source_id
       LEFT JOIN topics t ON t.id = a.topic_id
       JOIN explanation_revisions r ON r.id = a.published_revision_id
       WHERE a.slug = ? AND a.status = 'published'
       LIMIT 1`,
    )
    .bind(slug)
    .first<ArticleSourceRow & { revision_content: string; revision_provenance: string }>();

  if (!result) return null;
  return {
    ...mapArticleWithSource(result),
    revisionId: result.published_revision_id ?? "",
    revisionContent: result.revision_content,
    revisionProvenance: result.revision_provenance,
  };
}

// Cheap indexed lookup for the article page cache key. Returns null for
// missing or unpublished slugs so callers can bypass the cache entirely.
export async function getPublishedRevisionIdBySlug(
  db: D1Database,
  slug: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT published_revision_id FROM articles
       WHERE slug = ? AND status = 'published' AND published_revision_id IS NOT NULL
       LIMIT 1`,
    )
    .bind(slug)
    .first<{ published_revision_id: string | null }>();
  return row?.published_revision_id ?? null;
}

export async function listRelatedArticles(
  db: D1Database,
  articleId: string,
  topicId: string | null,
  limit = 3,
): Promise<ArticleWithSource[]> {
  const result = topicId
    ? await db
        .prepare(
          `${ARTICLE_SELECT}
           JOIN article_topics at ON at.article_id = a.id
           WHERE a.status = 'published' AND a.id != ? AND at.topic_id = ?
           ORDER BY a.published_at DESC
           LIMIT ?`,
        )
        .bind(articleId, topicId, limit)
        .all<ArticleSourceRow>()
    : await db
        .prepare(
          `${ARTICLE_SELECT}
           WHERE a.status = 'published' AND a.id != ?
           ORDER BY a.published_at DESC
           LIMIT ?`,
        )
        .bind(articleId, limit)
        .all<ArticleSourceRow>();

  const related = (result.results ?? []).map(mapArticleWithSource);
  if (related.length >= limit) return related.slice(0, limit);

  const seen = new Set(related.map((article) => article.id));
  seen.add(articleId);
  const fallback = await db
    .prepare(
      `${ARTICLE_SELECT}
       WHERE a.status = 'published' AND a.id != ?
       ORDER BY a.published_at DESC
       LIMIT ?`,
    )
    .bind(articleId, limit + seen.size + 1)
    .all<ArticleSourceRow>();

  for (const row of fallback.results ?? []) {
    if (related.length >= limit) break;
    const article = mapArticleWithSource(row);
    if (seen.has(article.id)) continue;
    seen.add(article.id);
    related.push(article);
  }
  return related.slice(0, limit);
}

export async function getAdjacentArticles(
  db: D1Database,
  publishedAt: string,
  articleId: string,
): Promise<{ newer: ArticleWithSource | null; older: ArticleWithSource | null }> {
  const [newer, older] = await Promise.all([
    db
      .prepare(
        `${ARTICLE_SELECT}
         WHERE a.status = 'published'
           AND (a.published_at, a.id) > (?, ?)
         ORDER BY a.published_at ASC, a.id ASC
         LIMIT 1`,
      )
      .bind(publishedAt, articleId)
      .first<ArticleSourceRow>(),
    db
      .prepare(
        `${ARTICLE_SELECT}
         WHERE a.status = 'published'
           AND (a.published_at, a.id) < (?, ?)
         ORDER BY a.published_at DESC, a.id DESC
         LIMIT 1`,
      )
      .bind(publishedAt, articleId)
      .first<ArticleSourceRow>(),
  ]);

  return {
    newer: newer ? mapArticleWithSource(newer) : null,
    older: older ? mapArticleWithSource(older) : null,
  };
}

export async function listTopics(db: D1Database): Promise<Array<Topic & { count: number }>> {
  const result = await db
    .prepare(
      `SELECT t.id, t.label, t.description, t.sort_order,
              COUNT(a.id) AS count
       FROM topics t
       LEFT JOIN article_topics at ON at.topic_id = t.id
       LEFT JOIN articles a ON a.id = at.article_id AND a.status = 'published'
       GROUP BY t.id
       ORDER BY t.sort_order ASC, t.label ASC`,
    )
    .all<{
      id: string;
      label: string;
      description: string | null;
      sort_order: number;
      count: number;
    }>();

  return (result.results ?? []).map((row) => ({
    id: row.id,
    label: row.label,
    description: row.description,
    sortOrder: row.sort_order,
    count: row.count,
  }));
}

export async function getTopic(db: D1Database, id: string): Promise<Topic | null> {
  const row = await db
    .prepare("SELECT id, label, description, sort_order FROM topics WHERE id = ?")
    .bind(id)
    .first<{ id: string; label: string; description: string | null; sort_order: number }>();
  return row
    ? { id: row.id, label: row.label, description: row.description, sortOrder: row.sort_order }
    : null;
}

export async function listSources(
  db: D1Database,
): Promise<Array<SourceRow & { articleCount: number; explainedCount: number }>> {
  const result = await db
    .prepare(
      `SELECT s.id, s.name, s.site_url, s.feed_url, s.host, s.status,
              COUNT(a.id) AS article_count,
              SUM(CASE WHEN a.status = 'published' THEN 1 ELSE 0 END) AS explained_count
       FROM sources s
       LEFT JOIN articles a ON a.source_id = s.id
       GROUP BY s.id
       HAVING COUNT(a.id) > 0
       ORDER BY explained_count DESC, s.name ASC`,
    )
    .all<{
      id: string;
      name: string;
      site_url: string;
      feed_url: string | null;
      host: string;
      status: "active" | "paused";
      article_count: number;
      explained_count: number;
    }>();

  return (result.results ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    siteUrl: row.site_url,
    feedUrl: row.feed_url,
    host: row.host,
    status: row.status,
    articleCount: row.article_count,
    explainedCount: row.explained_count,
  }));
}

export async function getCounts(
  db: D1Database,
): Promise<{ published: number; sources: number; topics: number; inReview: number }> {
  const row = await db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM articles WHERE status = 'published') AS published,
        (SELECT COUNT(*) FROM sources WHERE status = 'active') AS sources,
        (SELECT COUNT(*) FROM topics) AS topics,
        (SELECT COUNT(*) FROM explanation_revisions WHERE status = 'draft') AS in_review`,
    )
    .first<{ published: number; sources: number; topics: number; in_review: number }>();

  return {
    published: row?.published ?? 0,
    sources: row?.sources ?? 0,
    topics: row?.topics ?? 0,
    inReview: row?.in_review ?? 0,
  };
}

export async function getPipelineStatus(db: D1Database, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const [counts, budget, recent] = await Promise.all([
    db.prepare("SELECT state, COUNT(*) AS count FROM jobs GROUP BY state")
      .all<{ state: string; count: number }>(),
    db.prepare("SELECT used_neurons, reserved_neurons FROM ai_budget WHERE day = ?")
      .bind(day).first<{ used_neurons: number; reserved_neurons: number }>(),
    db.prepare(`SELECT j.id, j.kind, j.state, SUBSTR(a.original_title, 1, 200) AS articleTitle,
        j.updated_at AS updatedAt,
        CASE
          WHEN LOWER(j.last_error) LIKE '%budget%' THEN 'AI budget exhausted'
          WHEN LOWER(j.last_error) LIKE '%not in the source excerpt%'
            OR LOWER(j.last_error) LIKE '%quote does not appear%' THEN 'Not grounded in source'
          WHEN LOWER(j.last_error) LIKE '%validat%' THEN 'Validation failed'
          WHEN LOWER(j.last_error) LIKE '%malformed%' THEN 'Malformed model output'
          WHEN LOWER(j.last_error) LIKE '%fetch%' OR LOWER(j.last_error) LIKE '%extract%' THEN 'Source retrieval failed'
          ELSE 'Processing error'
        END AS reason
      FROM jobs j LEFT JOIN articles a ON a.id = j.article_id
      WHERE j.state IN ('failed', 'deferred')
      ORDER BY j.updated_at DESC, j.id DESC LIMIT 10`)
      .all<{ id: string; kind: JobKind; state: string; articleTitle: string | null; updatedAt: string; reason: string }>(),
  ]);
  const jobs = { pending: 0, running: 0, deferred: 0, failed: 0 };
  for (const row of counts.results ?? []) {
    if (Object.hasOwn(jobs, row.state)) jobs[row.state as keyof typeof jobs] = row.count;
  }
  return {
    day, jobs,
    usedNeurons: budget?.used_neurons ?? 0,
    reservedNeurons: budget?.reserved_neurons ?? 0,
    recent: recent.results ?? [],
  };
}

export type SnapshotStorageCandidate = {
  snapshotId: string;
  articleId: string;
  articleSlug: string;
  fetchedAt: string;
  payloadBytes: number;
};

export type SnapshotStorageReport = {
  generatedAt: string;
  cutoff: string;
  days: number;
  limit: number;
  snapshots: { total: number; referenced: number; unreferenced: number; candidates: number };
  payloadBytes: { total: number; referenced: number; unreferenced: number; candidates: number };
  sample: SnapshotStorageCandidate[];
  note: string;
};

const STORAGE_PAYLOAD_NOTE =
  "Payload estimates are UTF-8 bytes for article_snapshots.blocks_json only; they are not total D1 database size.";

export async function getSnapshotStorageReport(
  db: D1Database,
  options: { days?: number; limit?: number; now?: Date } = {},
): Promise<SnapshotStorageReport> {
  const days = Number.isFinite(options.days) ? Math.max(1, Math.trunc(options.days!)) : 30;
  const limit = Number.isFinite(options.limit) ? Math.min(200, Math.max(1, Math.trunc(options.limit!))) : 20;
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();

  const candidateWhere = `
    julianday(s.fetched_at) IS NOT NULL
    AND julianday(s.fetched_at) < julianday(?)
    AND NOT EXISTS (SELECT 1 FROM explanation_revisions r WHERE r.snapshot_id = s.id)
    AND NOT EXISTS (
      SELECT 1 FROM jobs j
      WHERE j.article_id = s.article_id AND j.state IN ('pending', 'running', 'deferred')
    )
    AND EXISTS (
      SELECT 1 FROM article_snapshots newer
      WHERE newer.article_id = s.article_id
        AND (
          julianday(newer.fetched_at) > julianday(s.fetched_at)
          OR (julianday(newer.fetched_at) = julianday(s.fetched_at) AND newer.id > s.id)
        )
    )
    AND NOT EXISTS (
      SELECT 1 FROM article_snapshots bad
      WHERE bad.article_id = s.article_id AND julianday(bad.fetched_at) IS NULL
    )
  `;

  const [totals, candidateTotals, sample] = await Promise.all([
    db.prepare(
      `SELECT
        COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN EXISTS (
          SELECT 1 FROM explanation_revisions r WHERE r.snapshot_id = s.id
        ) THEN 1 ELSE 0 END), 0) AS referenced,
        COALESCE(SUM(CASE WHEN EXISTS (
          SELECT 1 FROM explanation_revisions r WHERE r.snapshot_id = s.id
        ) THEN 0 ELSE 1 END), 0) AS unreferenced,
        COALESCE(SUM(LENGTH(CAST(s.blocks_json AS BLOB))), 0) AS total_bytes,
        COALESCE(SUM(CASE WHEN EXISTS (
          SELECT 1 FROM explanation_revisions r WHERE r.snapshot_id = s.id
        ) THEN LENGTH(CAST(s.blocks_json AS BLOB)) ELSE 0 END), 0) AS referenced_bytes,
        COALESCE(SUM(CASE WHEN EXISTS (
          SELECT 1 FROM explanation_revisions r WHERE r.snapshot_id = s.id
        ) THEN 0 ELSE LENGTH(CAST(s.blocks_json AS BLOB)) END), 0) AS unreferenced_bytes
      FROM article_snapshots s`,
    ).first<{
      total: number;
      referenced: number;
      unreferenced: number;
      total_bytes: number;
      referenced_bytes: number;
      unreferenced_bytes: number;
    }>(),
    db.prepare(
      `SELECT COUNT(*) AS candidates, COALESCE(SUM(LENGTH(CAST(s.blocks_json AS BLOB))), 0) AS candidate_bytes
       FROM article_snapshots s
       WHERE ${candidateWhere}`,
    ).bind(cutoff).first<{ candidates: number; candidate_bytes: number }>(),
    db.prepare(
      `SELECT s.id AS snapshotId, s.article_id AS articleId, a.slug AS articleSlug,
              s.fetched_at AS fetchedAt, LENGTH(CAST(s.blocks_json AS BLOB)) AS payloadBytes
       FROM article_snapshots s
       JOIN articles a ON a.id = s.article_id
       WHERE ${candidateWhere}
       ORDER BY julianday(s.fetched_at) ASC, s.id ASC
       LIMIT ?`,
    ).bind(cutoff, limit).all<SnapshotStorageCandidate>(),
  ]);

  const total = Number(totals?.total ?? 0);
  const referenced = Number(totals?.referenced ?? 0);
  const unreferenced = Number(totals?.unreferenced ?? 0);
  const candidates = Number(candidateTotals?.candidates ?? 0);
  return {
    generatedAt: now.toISOString(),
    cutoff,
    days,
    limit,
    snapshots: { total, referenced, unreferenced, candidates },
    payloadBytes: {
      total: Number(totals?.total_bytes ?? 0),
      referenced: Number(totals?.referenced_bytes ?? 0),
      unreferenced: Number(totals?.unreferenced_bytes ?? 0),
      candidates: Number(candidateTotals?.candidate_bytes ?? 0),
    },
    sample: (sample.results ?? []).map((row) => ({
      snapshotId: row.snapshotId,
      articleId: row.articleId,
      articleSlug: row.articleSlug,
      fetchedAt: row.fetchedAt,
      payloadBytes: Number(row.payloadBytes),
    })),
    note: STORAGE_PAYLOAD_NOTE,
  };
}

export async function listReviewQueue(
  db: D1Database,
  limit = 40,
): Promise<Array<RevisionRow & { originalTitle: string; sourceName: string; slug: string }>> {
  const result = await db
    .prepare(
      `SELECT r.*, a.original_title, a.slug, s.name AS source_name
       FROM explanation_revisions r
       JOIN articles a ON a.id = r.article_id
       JOIN sources s ON s.id = a.source_id
       WHERE r.status IN ('draft', 'rejected')
       ORDER BY r.created_at ASC
       LIMIT ?`,
    )
    .bind(limit)
    .all<
      RevisionDbRow & { original_title: string; source_name: string; slug: string }
    >();

  return (result.results ?? []).map((row) => ({
    ...mapRevision(row),
    originalTitle: row.original_title,
    sourceName: row.source_name,
    slug: row.slug,
  }));
}

export type SkippedArticle = {
  id: string;
  originalTitle: string;
  canonicalUrl: string;
  sourceName: string;
  selectionScore: number;
  selectionReason: string | null;
  skippedAt: string;
};

export async function listRecentSkippedArticles(
  db: D1Database,
  limit = 20,
): Promise<SkippedArticle[]> {
  const result = await db
    .prepare(
      `SELECT a.id, a.original_title, a.canonical_url, s.name AS source_name,
              a.selection_score, a.selection_reason, a.updated_at
       FROM articles a
       JOIN sources s ON s.id = a.source_id
       WHERE a.status = 'skipped'
       ORDER BY a.updated_at DESC, a.id DESC
       LIMIT ?`,
    )
    .bind(Math.min(Math.max(limit, 1), 100))
    .all<{
      id: string;
      original_title: string;
      canonical_url: string;
      source_name: string;
      selection_score: number;
      selection_reason: string | null;
      updated_at: string;
    }>();

  return (result.results ?? []).map((row) => ({
    id: row.id,
    originalTitle: row.original_title,
    canonicalUrl: row.canonical_url,
    sourceName: row.source_name,
    selectionScore: row.selection_score,
    selectionReason: row.selection_reason,
    skippedAt: row.updated_at,
  }));
}

export type RecentSourceArticle = {
  id: string;
  originalTitle: string;
  slug: string;
  publishedAt: string;
  status: string;
};

export async function listRecentSourceArticles(
  db: D1Database,
  sourceId: string,
  articleId: string,
  since: string,
): Promise<RecentSourceArticle[]> {
  const result = await db
    .prepare(
      `SELECT id, original_title, slug, published_at, status
       FROM articles
       WHERE source_id = ?
         AND id != ?
         AND published_at >= ?
         AND status IN ('discovered', 'extracting', 'generating', 'review', 'published')
       ORDER BY published_at DESC, id DESC
       LIMIT 50`,
    )
    .bind(sourceId, articleId, since)
    .all<{
      id: string;
      original_title: string;
      slug: string;
      published_at: string;
      status: string;
    }>();

  return (result.results ?? []).map((row) => ({
    id: row.id,
    originalTitle: row.original_title,
    slug: row.slug,
    publishedAt: row.published_at,
    status: row.status,
  }));
}

export async function getRevisionDetail(
  db: D1Database,
  revisionId: string,
): Promise<
  | (RevisionRow & {
      originalTitle: string;
      canonicalUrl: string;
      sourceName: string;
      articleStatus: string;
    })
  | null
> {
  const row = await db
    .prepare(
      `SELECT r.*, a.original_title, a.canonical_url, a.status AS article_status, s.name AS source_name
       FROM explanation_revisions r
       JOIN articles a ON a.id = r.article_id
       JOIN sources s ON s.id = a.source_id
       WHERE r.id = ?`,
    )
    .bind(revisionId)
    .first<
      RevisionDbRow & {
        original_title: string;
        canonical_url: string;
        article_status: string;
        source_name: string;
      }
    >();

  if (!row) return null;
  return {
    ...mapRevision(row),
    originalTitle: row.original_title,
    canonicalUrl: row.canonical_url,
    sourceName: row.source_name,
    articleStatus: row.article_status,
  };
}

export async function getArticleRow(db: D1Database, id: string): Promise<Article | null> {
  const row = await db.prepare("SELECT * FROM articles WHERE id = ?").bind(id).first<ArticleRow>();
  return row ? mapArticle(row) : null;
}

export async function approveRevision(
  db: D1Database,
  revisionId: string,
  reviewer: string,
  note: string | null,
): Promise<{ articleId: string; slug: string } | null> {
  const revision = await db
    .prepare(
      `SELECT r.id, r.article_id, r.content_json, a.slug
       FROM explanation_revisions r
       JOIN articles a ON a.id = r.article_id
       WHERE r.id = ? AND r.status = 'draft'`,
    )
    .bind(revisionId)
    .first<{ id: string; article_id: string; content_json: string; slug: string }>();

  if (!revision) return null;

  let parsedContent: unknown;
  try {
    parsedContent = JSON.parse(revision.content_json);
  } catch {
    return null;
  }
  const validated = validateExplanation(parsedContent);
  if (!validated.ok) return null;

  const results = await db.batch(publicationStatements(db, revisionId, revision.article_id, validated.value, reviewer, note));
  return (results[0]?.meta.changes ?? 0) > 0 ? { articleId: revision.article_id, slug: revision.slug } : null;
}

// Keeps the plain FTS5 index in step with publication. Delete-then-insert is
// idempotent, so a correction or a repeated publish never duplicates a row.
// Both statements are gated on this transaction's review row, so a failed or
// stale approval cannot index anything.
function searchIndexStatements(
  db: D1Database,
  articleId: string,
  revisionId: string,
  reviewId: string,
  body: string,
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `DELETE FROM search_index
          WHERE article_id = ? AND EXISTS (SELECT 1 FROM reviews WHERE id = ?)`,
      )
      .bind(articleId, reviewId),
    db
      .prepare(
        `INSERT INTO search_index (article_id, slug, title, dek, body)
         SELECT a.id, a.slug, COALESCE(a.context_headline, a.original_title),
                COALESCE(a.dek, ''), ?
         FROM articles a
         JOIN explanation_revisions r ON r.id = a.published_revision_id
         WHERE a.id = ? AND r.id = ? AND a.status = 'published'
           AND EXISTS (SELECT 1 FROM reviews WHERE id = ?)`,
      )
      .bind(body, articleId, revisionId, reviewId),
  ];
}

function publicationStatements(
  db: D1Database,
  revisionId: string,
  articleId: string,
  explanation: Explanation,
  reviewer: string,
  note: string | null,
  lease?: Job,
): D1PreparedStatement[] {
  const { readingMinutes, contextHeadline, dek, topic: topicId } = explanation;
  const now = new Date().toISOString();
  const reviewId = crypto.randomUUID();
  return [
    db.prepare(`INSERT INTO reviews (id, revision_id, decision, note, reviewer, created_at)
      SELECT ?, id, 'approved', ?, ?, ? FROM explanation_revisions WHERE id = ? AND status = 'draft'
      ${lease ? `AND changes() = 1 AND article_id = ? AND ${CURRENT_LEASE_SQL}` : ""}`)
       .bind(reviewId, note, reviewer, now, revisionId,
         ...(lease ? [lease.articleId, ...leaseValues(lease)] : [])),
    db
      .prepare(
        `UPDATE explanation_revisions
         SET status = 'published', reviewed_at = ?, reviewed_by = ?, review_note = ?
          WHERE id = ? AND status = 'draft' AND EXISTS (SELECT 1 FROM reviews WHERE id = ?)`,
      )
      .bind(now, reviewer, note, revisionId, reviewId),
    db.prepare(`UPDATE explanation_revisions SET status = 'approved'
      WHERE article_id = ? AND status = 'published' AND id != ?
      AND EXISTS (SELECT 1 FROM reviews WHERE id = ?)`)
       .bind(articleId, revisionId, reviewId),
    db
      .prepare(
        `UPDATE articles
         SET status = 'published', published_revision_id = ?, reading_minutes = ?,
             context_headline = ?, dek = ?, topic_id = ?, updated_at = ?
          WHERE id = ? AND EXISTS (SELECT 1 FROM reviews WHERE id = ?)`,
      )
       .bind(revisionId, readingMinutes, contextHeadline, dek, topicId, now, articleId, reviewId),
    db
      .prepare(
        `INSERT INTO article_topics (article_id, topic_id)
          SELECT ?, ? WHERE EXISTS (SELECT 1 FROM topics WHERE id = ?)
          AND EXISTS (SELECT 1 FROM reviews WHERE id = ?)
         ON CONFLICT DO NOTHING`,
      )
       .bind(articleId, topicId, topicId, reviewId),
    db
      .prepare(
        `INSERT INTO api_changes (article_id, revision_id, type, occurred_at)
          SELECT ?, ?, CASE WHEN EXISTS (SELECT 1 FROM api_changes WHERE article_id = ?)
            THEN 'corrected' ELSE 'published' END, ?
          WHERE EXISTS (SELECT 1 FROM articles WHERE id = ?)
            AND EXISTS (SELECT 1 FROM reviews WHERE id = ?)`,
      )
      .bind(articleId, revisionId, articleId, now, articleId, reviewId),
    ...searchIndexStatements(db, articleId, revisionId, reviewId, searchableText(explanation)),
    db
      .prepare(
        `UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)
          WHERE key = 'publication_version' AND EXISTS (SELECT 1 FROM reviews WHERE id = ?)`,
      ).bind(reviewId),
  ];
}

export async function rejectRevision(
  db: D1Database,
  revisionId: string,
  reviewer: string,
  note: string,
): Promise<boolean> {
  const now = new Date().toISOString();
  const reviewId = crypto.randomUUID();
  const results = await db.batch([
    db.prepare(`INSERT INTO reviews (id, revision_id, decision, note, reviewer, created_at)
      SELECT ?, id, 'rejected', ?, ?, ? FROM explanation_revisions WHERE id = ? AND status = 'draft'`)
      .bind(reviewId, note, reviewer, now, revisionId),
    db.prepare(
       `UPDATE explanation_revisions
       SET status = 'rejected', reviewed_at = ?, reviewed_by = ?, review_note = ?
        WHERE id = ? AND status = 'draft' AND EXISTS (SELECT 1 FROM reviews WHERE id = ?)`,
    )
    .bind(now, reviewer, note, revisionId, reviewId),
    db.prepare(`UPDATE articles SET status = 'failed', updated_at = ?
      WHERE status = 'review' AND published_revision_id IS NULL
      AND id = (SELECT article_id FROM explanation_revisions WHERE id = ?)
      AND EXISTS (SELECT 1 FROM reviews WHERE id = ?)
      AND NOT EXISTS (SELECT 1 FROM explanation_revisions WHERE article_id = articles.id AND status = 'draft')`)
      .bind(now, revisionId, reviewId),
    ...requeueDuplicateStatements(db, null, now, reviewId),
  ]);
  return (results[0]?.meta.changes ?? 0) > 0;
}

/**
 * Take a published explainer down. The published revision becomes rejected
 * with the editor's note, the article leaves every public surface (pages,
 * search, feeds, API), the API change feed records a 'withdrawn' event, and
 * the publication version moves so cached pages refresh. The article is
 * marked failed with a revision on file, so the failed-article retry never
 * brings it back; a new snapshot or a manual decision is needed for that.
 * Every statement is gated on this transaction's review row.
 */
export async function withdrawArticle(
  db: D1Database,
  slug: string,
  reviewer: string,
  note: string,
): Promise<{ articleId: string; slug: string } | null> {
  const now = new Date().toISOString();
  const reviewId = crypto.randomUUID();
  const article = `(SELECT r.article_id FROM reviews v JOIN explanation_revisions r ON r.id = v.revision_id WHERE v.id = ?)`;
  const results = await db.batch([
    db.prepare(`INSERT INTO reviews (id, revision_id, decision, note, reviewer, created_at)
      SELECT ?, a.published_revision_id, 'rejected', ?, ?, ?
      FROM articles a
      JOIN explanation_revisions r ON r.id = a.published_revision_id AND r.status = 'published'
      WHERE a.slug = ? AND a.status = 'published'`)
      .bind(reviewId, note, reviewer, now, slug),
    db.prepare(`UPDATE explanation_revisions
      SET status = 'rejected', reviewed_at = ?, reviewed_by = ?, review_note = ?
      WHERE id = (SELECT revision_id FROM reviews WHERE id = ?) AND status = 'published'`)
      .bind(now, reviewer, `Withdrawn: ${note}`, reviewId),
    db.prepare(`UPDATE articles
      SET status = 'failed', published_revision_id = NULL, last_error = ?, updated_at = ?
      WHERE id = ${article}`)
      .bind(`Withdrawn: ${note}`.slice(0, 500), now, reviewId),
    db.prepare(`DELETE FROM search_index WHERE article_id = ${article}`).bind(reviewId),
    db.prepare(`INSERT INTO api_changes (article_id, revision_id, type, occurred_at)
      SELECT r.article_id, r.id, 'withdrawn', ?
      FROM reviews v JOIN explanation_revisions r ON r.id = v.revision_id WHERE v.id = ?`)
      .bind(now, reviewId),
    db.prepare(`UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)
      WHERE key = 'publication_version' AND EXISTS (SELECT 1 FROM reviews WHERE id = ?)`)
      .bind(reviewId),
  ]);
  if ((results[0]?.meta.changes ?? 0) === 0) return null;
  const row = await db
    .prepare(`SELECT r.article_id FROM reviews v JOIN explanation_revisions r ON r.id = v.revision_id WHERE v.id = ?`)
    .bind(reviewId)
    .first<{ article_id: string }>();
  return row ? { articleId: row.article_id, slug } : null;
}

export async function getPublicationVersion(db: D1Database): Promise<string> {
  const row = await db.prepare("SELECT value FROM meta WHERE key = 'publication_version'").first<{ value: string }>();
  return row?.value ?? "0";
}

export type SiteState = {
  published: number;
  sources: number;
  topics: number;
  inReview: number;
  publicationVersion: string;
};

// Resolved values only, keyed by database handle: Workers must not share
// in-flight I/O promises across requests, and tests use fresh handles.
const siteStateMemo = new WeakMap<D1Database, { value: SiteState; at: number }>();

export async function getSiteState(
  db: D1Database,
  options: { maxAgeMs?: number } = {},
): Promise<SiteState> {
  const { maxAgeMs } = options;
  if (maxAgeMs !== undefined) {
    const memo = siteStateMemo.get(db);
    if (memo && Date.now() - memo.at < maxAgeMs) return memo.value;
  }
  const row = await db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM articles WHERE status = 'published') AS published,
        (SELECT COUNT(*) FROM sources WHERE status = 'active') AS sources,
        (SELECT COUNT(*) FROM topics) AS topics,
        (SELECT COUNT(*) FROM explanation_revisions WHERE status = 'draft') AS in_review,
        (SELECT value FROM meta WHERE key = 'publication_version') AS publication_version`,
    )
    .first<{
      published: number;
      sources: number;
      topics: number;
      in_review: number;
      publication_version: string | null;
    }>();

  const state: SiteState = {
    published: row?.published ?? 0,
    sources: row?.sources ?? 0,
    topics: row?.topics ?? 0,
    inReview: row?.in_review ?? 0,
    publicationVersion: row?.publication_version ?? "0",
  };
  if (maxAgeMs !== undefined) siteStateMemo.set(db, { value: state, at: Date.now() });
  return state;
}

export async function listAllPublished(
  db: D1Database,
): Promise<Array<{ slug: string; publishedAt: string; updatedAt: string; topicId: string | null }>> {
  // updatedAt is when the published revision went live; pipeline jobs touch
  // articles.updated_at without changing what readers see.
  const result = await db
    .prepare(
      `SELECT a.slug, a.published_at, COALESCE(r.reviewed_at, a.published_at) AS updated_at, a.topic_id
       FROM articles a
       LEFT JOIN explanation_revisions r ON r.id = a.published_revision_id
       WHERE a.status = 'published'
       ORDER BY a.published_at DESC, a.id DESC`,
    )
    .all<{ slug: string; published_at: string; updated_at: string; topic_id: string | null }>();
  return (result.results ?? []).map((row) => ({
    slug: row.slug,
    publishedAt: row.published_at,
    updatedAt: row.updated_at,
    topicId: row.topic_id,
  }));
}

export type DiscoveryEntry = {
  slug: string;
  headline: string;
  dek: string | null;
  sourceName: string;
  topicLabel: string | null;
  publishedAt: string;
};

// Lean listing for /llms.txt: no revision bodies.
export async function listPublishedIndex(db: D1Database, limit = 2000): Promise<DiscoveryEntry[]> {
  const result = await db
    .prepare(
      `SELECT a.slug, COALESCE(a.context_headline, a.original_title) AS headline, a.dek,
              s.name AS source_name, t.label AS topic_label, a.published_at
       FROM articles a
       JOIN sources s ON s.id = a.source_id
       LEFT JOIN topics t ON t.id = a.topic_id
       WHERE a.status = 'published'
       ORDER BY a.published_at DESC, a.id DESC
       LIMIT ?`,
    )
    .bind(Math.min(Math.max(limit, 1), 5000))
    .all<{ slug: string; headline: string; dek: string | null; source_name: string; topic_label: string | null; published_at: string }>();
  return (result.results ?? []).map((row) => ({
    slug: row.slug,
    headline: row.headline,
    dek: row.dek,
    sourceName: row.source_name,
    topicLabel: row.topic_label,
    publishedAt: row.published_at,
  }));
}

// Newest published revisions for /llms-full.txt.
export async function listRecentPublishedContent(
  db: D1Database,
  limit = 50,
): Promise<Array<{ slug: string; canonicalUrl: string; sourceName: string; publishedAt: string; content: string }>> {
  const result = await db
    .prepare(
      `SELECT a.slug, a.canonical_url, s.name AS source_name, a.published_at, r.content_json
       FROM articles a
       JOIN sources s ON s.id = a.source_id
       JOIN explanation_revisions r ON r.id = a.published_revision_id
       WHERE a.status = 'published'
       ORDER BY a.published_at DESC, a.id DESC
       LIMIT ?`,
    )
    .bind(Math.min(Math.max(limit, 1), 100))
    .all<{ slug: string; canonical_url: string; source_name: string; published_at: string; content_json: string }>();
  return (result.results ?? []).map((row) => ({
    slug: row.slug,
    canonicalUrl: row.canonical_url,
    sourceName: row.source_name,
    publishedAt: row.published_at,
    content: row.content_json,
  }));
}

/* ------------------------------------------------------------------ */
/* Pipeline writes                                                     */
/* ------------------------------------------------------------------ */

export async function findArticleByUrl(db: D1Database, canonicalUrl: string): Promise<Article | null> {
  const row = await db
    .prepare("SELECT * FROM articles WHERE canonical_url = ?")
    .bind(canonicalUrl)
    .first<ArticleRow>();
  return row ? mapArticle(row) : null;
}

export async function findArticlesByUrls(
  db: D1Database,
  canonicalUrls: string[],
): Promise<Map<string, { id: string; status: string }>> {
  const found = new Map<string, { id: string; status: string }>();
  const unique = [...new Set(canonicalUrls)];
  for (let index = 0; index < unique.length; index += 90) {
    const chunk = unique.slice(index, index + 90);
    if (chunk.length === 0) continue;
    const result = await db
      .prepare(
        `SELECT id, canonical_url, status FROM articles WHERE canonical_url IN (${chunk.map(() => "?").join(", ")})`,
      )
      .bind(...chunk)
      .all<{ id: string; canonical_url: string; status: string }>();
    for (const row of result.results) found.set(row.canonical_url, { id: row.id, status: row.status });
  }
  return found;
}

export async function findArticleBySlug(db: D1Database, slug: string): Promise<Article | null> {
  const row = await db.prepare("SELECT * FROM articles WHERE slug = ?").bind(slug).first<ArticleRow>();
  return row ? mapArticle(row) : null;
}

export async function findSourceByHost(db: D1Database, host: string): Promise<SourceRow | null> {
  const row = await db
    .prepare("SELECT id, name, site_url, feed_url, host, status FROM sources WHERE host = ? LIMIT 1")
    .bind(host)
    .first<{
      id: string;
      name: string;
      site_url: string;
      feed_url: string | null;
      host: string;
      status: "active" | "paused";
    }>();
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    siteUrl: row.site_url,
    feedUrl: row.feed_url,
    host: row.host,
    status: row.status,
  };
}

export async function getSourceById(db: D1Database, id: string): Promise<SourceRow | null> {
  const row = await db
    .prepare("SELECT id, name, site_url, feed_url, host, status FROM sources WHERE id = ? LIMIT 1")
    .bind(id)
    .first<{
      id: string;
      name: string;
      site_url: string;
      feed_url: string | null;
      host: string;
      status: "active" | "paused";
    }>();
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    siteUrl: row.site_url,
    feedUrl: row.feed_url,
    host: row.host,
    status: row.status,
  };
}

export async function setSourceFeedUrl(
  db: D1Database,
  sourceId: string,
  feedUrl: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE sources SET feed_url = ?
       WHERE id = ? AND feed_url IS NULL
         AND NOT EXISTS (SELECT 1 FROM sources WHERE feed_url = ?)`,
    )
    .bind(feedUrl, sourceId, feedUrl)
    .run();
}

export async function insertArticle(
  db: D1Database,
  input: {
    id: string;
    sourceId: string;
    canonicalUrl: string;
    originalTitle: string;
    publishedAt: string;
    author?: string | null;
    summary?: string | null;
    slug: string;
    discoveredAt: string;
  },
): Promise<boolean> {
  const results = await db.batch([
    db.prepare(
      `INSERT INTO articles
        (id, source_id, canonical_url, original_title, published_at, discovered_at, author, summary, slug, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'discovered')
       ON CONFLICT (canonical_url) DO NOTHING`,
    )
    .bind(
      input.id,
      input.sourceId,
      input.canonicalUrl,
      input.originalTitle,
      input.publishedAt,
      input.discoveredAt,
      input.author ?? null,
      input.summary ?? null,
      input.slug,
    ),
    db.prepare(`INSERT INTO jobs (id, kind, article_id, payload_json, idempotency_key, next_run_at)
      SELECT 'job_extract_' || id, 'extract', id, '{}', 'extract:' || id, ? FROM articles
      WHERE canonical_url = ? AND status = 'discovered'
      ON CONFLICT (idempotency_key) DO NOTHING`)
      .bind(new Date().toISOString(), input.canonicalUrl),
  ]);
  return (results[0]?.meta.changes ?? 0) > 0;
}

export async function upsertSource(
  db: D1Database,
  input: { id: string; name: string; siteUrl: string; host: string; feedUrl?: string | null },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sources (id, name, site_url, host, feed_url)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         name = excluded.name,
         site_url = excluded.site_url,
         host = excluded.host,
         feed_url = COALESCE(excluded.feed_url, sources.feed_url)`,
    )
    .bind(input.id, input.name, input.siteUrl, input.host, input.feedUrl ?? null)
    .run();
}

export async function requeueDuplicates(
  db: D1Database,
  survivorId: string,
): Promise<number> {
  const results = await db.batch(requeueDuplicateStatements(db, survivorId, new Date().toISOString()));
  return results[1]?.meta.changes ?? 0;
}

function requeueDuplicateStatements(
  db: D1Database,
  survivorId: string | null,
  now: string,
  reviewId: string | null = null,
): D1PreparedStatement[] {
  const where = `articles.status = 'skipped' AND articles.duplicate_of = COALESCE(?, (
    SELECT r.article_id FROM reviews v JOIN explanation_revisions r ON r.id = v.revision_id
    WHERE v.id = ? AND v.decision = 'rejected'
  )) AND EXISTS (SELECT 1 FROM articles survivor
    WHERE survivor.id = articles.duplicate_of AND survivor.status IN ('failed', 'skipped')
      AND survivor.published_revision_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM explanation_revisions
        WHERE article_id = survivor.id AND status IN ('draft', 'published')))`;
  // Both statements select the same rows inside one transaction; reset jobs before clearing duplicate_of.
  return [
    db.prepare(`INSERT INTO jobs (id, kind, article_id, payload_json, idempotency_key, next_run_at, state, attempts)
      SELECT 'job_extract_' || id, 'extract', id, '{}', 'extract:' || id, ?, 'pending', 0
      FROM articles WHERE ${where}
      ON CONFLICT (idempotency_key) DO UPDATE SET
        state = 'pending', attempts = 0, lease_token = NULL, lease_expires_at = NULL,
        next_run_at = excluded.next_run_at, last_error = NULL, updated_at = excluded.next_run_at`)
      .bind(now, survivorId, reviewId),
    db.prepare(`UPDATE articles SET status = 'discovered', duplicate_of = NULL,
      selection_reason = NULL, last_error = NULL, updated_at = ? WHERE ${where}`)
      .bind(now, survivorId, reviewId),
  ];
}

export type ArticleSelection = {
  score: number;
  reason: string | null;
  duplicateOf: string | null;
};

// A failed article qualifies for one automatic retry when nothing about it
// needs a person: no revision exists (a human rejection or a withdrawal
// leaves one), no job is in flight, and it was never retried before.
const RETRYABLE_FAILED_SQL = `a.status = 'failed' AND a.published_revision_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM explanation_revisions r WHERE r.article_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.article_id = a.id
    AND (j.state IN ('pending', 'running', 'deferred') OR j.idempotency_key = 'retry:' || a.id))`;

export const MAX_FAILED_RETRIES_PER_RUN = 50;

export async function countRetryableFailedArticles(db: D1Database): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS count FROM articles a WHERE ${RETRYABLE_FAILED_SQL}`)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

/**
 * Re-queue up to `limit` failed articles, oldest first, with a fresh extract
 * job: the source is fetched again and the selection gate, budget, and
 * validation all apply as for a new article. The retry job's idempotency key
 * ('retry:<article id>') caps every article at one retry. Returns the new job
 * ids so the caller can enqueue them; the ready-job sweep picks up any that
 * are not sent.
 */
export async function retryFailedArticles(
  db: D1Database,
  limit: number,
  now = new Date(),
): Promise<string[]> {
  const bounded = Math.min(Math.max(Math.trunc(limit), 0), MAX_FAILED_RETRIES_PER_RUN);
  if (bounded === 0) return [];
  const stamp = now.toISOString();
  await db.batch([
    db.prepare(`INSERT INTO jobs (id, kind, article_id, payload_json, idempotency_key, next_run_at)
      SELECT 'job_retry_' || a.id, 'extract', a.id, '{"reason":"retry-failed"}', 'retry:' || a.id, ?
      FROM articles a WHERE ${RETRYABLE_FAILED_SQL}
      ORDER BY a.published_at ASC, a.id ASC LIMIT ?
      ON CONFLICT (idempotency_key) DO NOTHING`)
      .bind(stamp, bounded),
    db.prepare(`UPDATE articles SET status = 'discovered', last_error = NULL, updated_at = ?
      WHERE status = 'failed' AND published_revision_id IS NULL
        AND EXISTS (SELECT 1 FROM jobs j WHERE j.idempotency_key = 'retry:' || articles.id
          AND j.state = 'pending' AND j.next_run_at = ?)`)
      .bind(stamp, stamp),
  ]);
  const queued = await db
    .prepare(`SELECT id FROM jobs WHERE kind = 'extract' AND state = 'pending'
      AND idempotency_key LIKE 'retry:%' AND next_run_at = ? ORDER BY id`)
    .bind(stamp)
    .all<{ id: string }>();
  return (queued.results ?? []).map((row) => row.id);
}

export async function setArticleStatus(
  db: D1Database,
  articleId: string,
  status: Article["status"],
  error: string | null,
  lease: Job,
  selection?: ArticleSelection,
): Promise<boolean> {
  const result = await db
    .prepare(`UPDATE articles SET status = ?, last_error = ?, updated_at = ?
      ${selection ? ", selection_score = ?, selection_reason = ?, duplicate_of = ?" : ""}
      WHERE id = ? AND id = ? AND status != 'published' AND published_revision_id IS NULL AND ${CURRENT_LEASE_SQL}
      ${status === "review" ? "AND EXISTS (SELECT 1 FROM explanation_revisions WHERE article_id = articles.id AND status = 'draft')" : ""}
      ${status === "failed" ? "AND NOT EXISTS (SELECT 1 FROM explanation_revisions WHERE article_id = articles.id AND status = 'draft')" : ""}`)
    .bind(
      status,
      error,
      new Date().toISOString(),
      ...(selection ? [selection.score, selection.reason, selection.duplicateOf] : []),
      articleId,
      lease.articleId,
      ...leaseValues(lease),
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function saveSnapshot(
  db: D1Database,
  input: {
    id: string;
    articleId: string;
    sourceHash: string;
    blocksJson: string;
    wordCount: number;
    extractorVersion: string;
    fetchedAt: string;
    finalUrl: string;
    httpStatus: number;
  },
  lease: Job,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO article_snapshots
        (id, article_id, source_hash, blocks_json, word_count, extractor_version, fetched_at, final_url, http_status)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ? = ? AND ${CURRENT_LEASE_SQL}
       ON CONFLICT (article_id, source_hash) DO NOTHING`,
    )
    .bind(
      input.id,
      input.articleId,
      input.sourceHash,
      input.blocksJson,
      input.wordCount,
      input.extractorVersion,
      input.fetchedAt,
      input.finalUrl,
      input.httpStatus,
      input.articleId, lease.articleId, ...leaseValues(lease),
    )
    .run();
}

export async function findSnapshotByHash(
  db: D1Database,
  articleId: string,
  sourceHash: string,
): Promise<{ id: string; blocks_json: string } | null> {
  return db
    .prepare("SELECT id, blocks_json FROM article_snapshots WHERE article_id = ? AND source_hash = ?")
    .bind(articleId, sourceHash)
    .first<{ id: string; blocks_json: string }>();
}

export async function getSnapshotById(
  db: D1Database,
  snapshotId: string,
): Promise<{
  id: string;
  articleId: string;
  blocksJson: string;
  wordCount: number;
  finalUrl: string | null;
} | null> {
  const row = await db
    .prepare(
      `SELECT id, article_id, blocks_json, word_count, final_url
       FROM article_snapshots WHERE id = ?`,
    )
    .bind(snapshotId)
    .first<{
      id: string;
      article_id: string;
      blocks_json: string;
      word_count: number;
      final_url: string | null;
    }>();
  return row
    ? {
        id: row.id,
        articleId: row.article_id,
        blocksJson: row.blocks_json,
        wordCount: row.word_count,
        finalUrl: row.final_url,
      }
    : null;
}

export async function getMeta(db: D1Database, key: string): Promise<string | null> {
  const row = await db.prepare("SELECT value FROM meta WHERE key = ?").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

export async function setMeta(db: D1Database, key: string, value: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO meta (key, value) VALUES (?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    .bind(key, value)
    .run();
}

export async function insertRevision(
  db: D1Database,
  input: {
    id: string;
    articleId: string;
    snapshotId: string;
    contentJson: string;
    provenanceJson: string;
    modelId: string;
    promptVersion: string;
    schemaVersion: string;
  },
  lease: Job,
  autoPublication?: { reviewer: string },
): Promise<boolean> {
  let explanation: Explanation | null = null;
  if (autoPublication) {
    const validated = validateExplanation(JSON.parse(input.contentJson));
    if (!validated.ok) throw new Error("Automatic publication requires a valid explanation.");
    explanation = validated.value;
  }
  const statement = db
    .prepare(
      `INSERT INTO explanation_revisions
        (id, article_id, snapshot_id, status, content_json, provenance_json, model_id, prompt_version, schema_version)
       SELECT ?, ?, ?, 'draft', ?, ?, ?, ?, ? WHERE ? = ? AND ${CURRENT_LEASE_SQL}
       ON CONFLICT (article_id, snapshot_id, model_id, prompt_version, schema_version) DO NOTHING`,
    )
    .bind(
      input.id,
      input.articleId,
      input.snapshotId,
      input.contentJson,
      input.provenanceJson,
      input.modelId,
      input.promptVersion,
      input.schemaVersion,
      input.articleId, lease.articleId, ...leaseValues(lease),
    );

  if (autoPublication && explanation) {
    // Only this transaction's newly inserted revision can authorize publication.
    // Conflicts, expired leases, and replaced workers cannot publish an old draft.
    const results = await db.batch([
      statement,
      ...publicationStatements(db, input.id, input.articleId, explanation,
        autoPublication.reviewer, "Automatically published after validation.", lease),
    ]);
    return (results[0]?.meta.changes ?? 0) > 0 && (results[1]?.meta.changes ?? 0) > 0;
  }
  const result = await statement.run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function findRevisionKey(
  db: D1Database,
  input: {
    articleId: string;
    snapshotId: string;
    modelId: string;
    promptVersion: string;
    schemaVersion: string;
  },
): Promise<{ id: string; status: string } | null> {
  return db
    .prepare(
      `SELECT id, status FROM explanation_revisions
       WHERE article_id = ? AND snapshot_id = ? AND model_id = ? AND prompt_version = ? AND schema_version = ?
       LIMIT 1`,
    )
    .bind(
      input.articleId,
      input.snapshotId,
      input.modelId,
      input.promptVersion,
      input.schemaVersion,
    )
    .first<{ id: string; status: string }>();
}

export async function createJob(
  db: D1Database,
  input: {
    id: string;
    kind: JobKind;
    articleId: string | null;
    payload?: Record<string, unknown>;
    idempotencyKey: string;
    nextRunAt?: string;
  },
  lease?: Job,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO jobs (id, kind, article_id, payload_json, idempotency_key, next_run_at)
       SELECT ?, ?, ?, ?, ?, ? WHERE ${lease ? `? = ? AND ${CURRENT_LEASE_SQL}` : "1"}
       ON CONFLICT (idempotency_key) DO NOTHING`,
    )
    .bind(
      input.id,
      input.kind,
      input.articleId,
      JSON.stringify(input.payload ?? {}),
      input.idempotencyKey,
      input.nextRunAt ?? new Date().toISOString(),
      ...(lease ? [input.articleId, lease.articleId, ...leaseValues(lease)] : []),
    )
    .run();
}

export async function listReadyJobs(db: D1Database, limit = 10): Promise<Job[]> {
  const now = new Date().toISOString();
  const result = await db
    .prepare(
      `SELECT * FROM jobs
       WHERE ((state = 'pending' AND next_run_at <= ?)
           OR (state = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?))
         AND attempts < 5
       ORDER BY next_run_at ASC
       LIMIT ?`,
    )
    .bind(now, now, limit)
    .all<{
      id: string;
      kind: JobKind;
      article_id: string | null;
      payload_json: string;
      state: Job["state"];
      attempts: number;
      idempotency_key: string;
      lease_token: string | null;
      lease_expires_at: string | null;
      next_run_at: string;
      last_error: string | null;
    }>();

  return (result.results ?? []).map((row) => ({
    id: row.id,
    kind: row.kind,
    articleId: row.article_id,
    payloadJson: row.payload_json,
    state: row.state,
    attempts: row.attempts,
    idempotencyKey: row.idempotency_key,
    leaseToken: row.lease_token,
    leaseExpiresAt: row.lease_expires_at,
    nextRunAt: row.next_run_at,
    lastError: row.last_error,
  }));
}

/**
 * Terminal-fail jobs that already used every allowed attempt. A Worker killed
 * mid-invocation (CPU or memory limit) never reaches failJob, so without this
 * sweep its expired lease would be reclaimed forever. Retire unreviewed
 * articles in the same transaction, then recover suppressed duplicates.
 */
export async function failExhaustedAttempts(db: D1Database): Promise<void> {
  const now = new Date().toISOString();
  const results = await db.batch<{ article_id: string | null }>([
    db.prepare(
      `UPDATE jobs
        SET state = 'failed', last_error = COALESCE(last_error, 'Attempts exhausted'),
            lease_token = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE attempts >= 5
          AND ((state = 'pending')
            OR (state = 'running' AND lease_expires_at IS NOT NULL
                AND lease_expires_at <= MAX(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))))
        RETURNING article_id`,
    )
    .bind(now, now),
    db.prepare(`UPDATE articles SET status = 'failed', last_error = 'Attempts exhausted', updated_at = ?
      WHERE status IN ('discovered', 'extracting', 'generating') AND published_revision_id IS NULL
        AND EXISTS (SELECT 1 FROM jobs WHERE article_id = articles.id
          AND state = 'failed' AND attempts >= 5 AND updated_at = ?)
        AND NOT EXISTS (SELECT 1 FROM jobs WHERE article_id = articles.id
          AND state IN ('pending', 'running', 'deferred'))
        AND NOT EXISTS (SELECT 1 FROM explanation_revisions WHERE article_id = articles.id
          AND status IN ('draft', 'published'))`).bind(now, now),
  ]);
  const articles = new Set((results[0]?.results ?? []).map((row) => row.article_id));
  for (const articleId of articles) if (articleId) await requeueDuplicates(db, articleId);
}

export async function claimJob(
  db: D1Database,
  jobId: string,
  leaseToken: string,
  leaseSeconds = 120,
): Promise<Job | null> {
  const now = new Date();
  const expires = new Date(now.getTime() + leaseSeconds * 1000).toISOString();
  const result = await db
    .prepare(
      `UPDATE jobs
       SET state = 'running', lease_token = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ?
        WHERE id = ? AND attempts < 5
          AND ((state = 'pending' AND next_run_at <= ?) OR (state = 'running' AND lease_expires_at <= ?))
       RETURNING *`,
    )
    .bind(leaseToken, expires, now.toISOString(), jobId, now.toISOString(), now.toISOString())
    .first<{
      id: string;
      kind: JobKind;
      article_id: string | null;
      payload_json: string;
      state: Job["state"];
      attempts: number;
      idempotency_key: string;
      lease_token: string | null;
      lease_expires_at: string | null;
      next_run_at: string;
      last_error: string | null;
    }>();

  if (!result) return null;
  return {
    id: result.id,
    kind: result.kind,
    articleId: result.article_id,
    payloadJson: result.payload_json,
    state: result.state,
    attempts: result.attempts,
    idempotencyKey: result.idempotency_key,
    leaseToken: result.lease_token,
    leaseExpiresAt: result.lease_expires_at,
    nextRunAt: result.next_run_at,
    lastError: result.last_error,
  };
}

export async function completeJob(
  db: D1Database,
  jobId: string,
  leaseToken: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE jobs
       SET state = 'done', lease_token = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND lease_token = ? AND state = 'running'
          AND lease_expires_at > MAX(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
    )
    .bind(new Date().toISOString(), jobId, leaseToken, new Date().toISOString())
    .run();
}

export async function failJob(
  db: D1Database,
  job: { id: string; attempts: number; leaseToken: string | null },
  error: string,
  options: { terminal?: boolean; retryAfterSeconds?: number } = {},
): Promise<void> {
  const now = new Date();
  const terminal = options.terminal === true || job.attempts >= 5;
  const delay = options.retryAfterSeconds ?? Math.min(3600, 30 * 2 ** Math.max(0, job.attempts - 1));
  const nextRun = new Date(now.getTime() + delay * 1000).toISOString();

  await db
    .prepare(
      `UPDATE jobs
       SET state = ?, last_error = ?, lease_token = NULL, lease_expires_at = NULL,
           next_run_at = ?, updated_at = ?
        WHERE id = ? AND lease_token = ? AND state = 'running'
          AND lease_expires_at > MAX(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
    )
    .bind(terminal ? "failed" : "pending", error.slice(0, 800), nextRun, now.toISOString(), job.id, job.leaseToken, now.toISOString())
    .run();
}

/**
 * Push a job back without burning an attempt. Used when the reason is outside
 * the job's control, such as the daily model budget being spent.
 */
export async function deferJob(
  db: D1Database,
  job: { id: string; leaseToken: string | null },
  nextRunAt: string,
  reason: string,
): Promise<void> {
  await db
    .prepare(
      `UPDATE jobs
       SET state = 'pending', attempts = MAX(0, attempts - 1), last_error = ?,
           lease_token = NULL, lease_expires_at = NULL, next_run_at = ?, updated_at = ?
        WHERE id = ? AND lease_token = ? AND state = 'running'
          AND lease_expires_at > MAX(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
    )
    .bind(reason.slice(0, 800), nextRunAt, new Date().toISOString(), job.id, job.leaseToken, new Date().toISOString())
    .run();
}

// Check ownership and expiry in each mutation, not a preceding read.
const CURRENT_LEASE_SQL = `EXISTS (SELECT 1 FROM jobs WHERE id = ? AND lease_token = ?
  AND article_id = ? AND state = 'running'
  AND lease_expires_at > MAX(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`;

function leaseValues(job: Job): Array<string | null> {
  return [job.id, job.leaseToken, job.articleId, new Date().toISOString()];
}

export async function renewJobLease(db: D1Database, job: Job, leaseSeconds = 240): Promise<boolean> {
  const now = new Date().toISOString();
  // Extend from the later of now and the current expiry so a renewal never
  // shortens a lease that was claimed with a longer window.
  const current = job.leaseExpiresAt ? Date.parse(job.leaseExpiresAt) : 0;
  const base = Number.isFinite(current) && current > Date.now() ? current : Date.now();
  const result = await db.prepare(`UPDATE jobs SET lease_expires_at = ?, updated_at = ?
    WHERE id = ? AND lease_token = ? AND state = 'running'
      AND lease_expires_at > MAX(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
    .bind(new Date(base + leaseSeconds * 1000).toISOString(), now, job.id, job.leaseToken, now).run();
  return (result.meta.changes ?? 0) > 0;
}

export async function reserveBudget(
  db: D1Database,
  day: string,
  estimatedNeurons: number,
  dailyBudget: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO ai_budget (day, reserved_neurons, used_neurons, generations, updated_at)
       SELECT ?, ?, 0, 1, ? WHERE ? <= ?
       ON CONFLICT (day) DO UPDATE SET
         reserved_neurons = reserved_neurons + excluded.reserved_neurons,
         generations = generations + 1,
         updated_at = excluded.updated_at
       WHERE ai_budget.reserved_neurons + ai_budget.used_neurons + excluded.reserved_neurons <= ?`,
    )
    .bind(day, estimatedNeurons, new Date().toISOString(), estimatedNeurons, dailyBudget, dailyBudget)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function recordBudgetUsage(
  db: D1Database,
  day: string,
  estimatedNeurons: number,
  actualNeurons: number | null,
): Promise<void> {
  await db
    .prepare(
      `UPDATE ai_budget
       SET used_neurons = used_neurons + ?, reserved_neurons = MAX(0, reserved_neurons - ?), updated_at = ?
       WHERE day = ?`,
    )
    .bind(actualNeurons ?? estimatedNeurons, estimatedNeurons, new Date().toISOString(), day)
    .run();
}

export async function releaseBudgetReservation(
  db: D1Database,
  day: string,
  estimatedNeurons: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE ai_budget
       SET reserved_neurons = MAX(0, reserved_neurons - ?), updated_at = ?
       WHERE day = ?`,
    )
    .bind(estimatedNeurons, new Date().toISOString(), day)
    .run();
}

/**
 * Charge orphaned holds at their reserved estimate: inference may already
 * have been billed. Never refund unknown usage. Check ownership in the UPDATE
 * itself so a concurrent claim/reservation cannot be erased. Even an expired
 * running job may still return usage; wait for it to finish or be retired.
 */
export async function reconcileStaleBudgetReservations(
  db: D1Database,
  now = new Date(),
): Promise<void> {
  await db
    .prepare(
      `UPDATE ai_budget
        SET used_neurons = used_neurons + reserved_neurons,
            reserved_neurons = 0, updated_at = ?
        WHERE day = ? AND reserved_neurons > 0
          AND NOT EXISTS (SELECT 1 FROM jobs WHERE kind = 'generate' AND state = 'running')`,
    )
    .bind(now.toISOString(), now.toISOString().slice(0, 10))
    .run();
}

export type RecentPublishedArticle = {
  id: string;
  slug: string;
  originalTitle: string;
  contextHeadline: string | null;
  sourceId: string;
  sourceName: string;
  publishedRevisionId: string;
  reviewedBy: string | null;
  publishedAt: string;
  reviewedAt: string | null;
};

export async function listRecentPublishedArticles(
  db: D1Database,
  limit = 20,
): Promise<RecentPublishedArticle[]> {
  const result = await db
    .prepare(
      `SELECT a.id, a.slug, a.original_title, a.context_headline, a.source_id,
              s.name AS source_name, a.published_revision_id, r.reviewed_by,
              a.published_at, r.reviewed_at
       FROM articles a
       JOIN sources s ON s.id = a.source_id
       JOIN explanation_revisions r ON r.id = a.published_revision_id
       WHERE a.status = 'published' AND a.published_revision_id IS NOT NULL
       ORDER BY COALESCE(r.reviewed_at, a.published_at) DESC, a.id DESC
       LIMIT ?`,
    )
    .bind(Math.min(Math.max(limit, 1), 100))
    .all<{
      id: string;
      slug: string;
      original_title: string;
      context_headline: string | null;
      source_id: string;
      source_name: string;
      published_revision_id: string;
      reviewed_by: string | null;
      published_at: string;
      reviewed_at: string | null;
    }>();

  return (result.results ?? []).map((row) => ({
    id: row.id,
    slug: row.slug,
    originalTitle: row.original_title,
    contextHeadline: row.context_headline,
    sourceId: row.source_id,
    sourceName: row.source_name,
    publishedRevisionId: row.published_revision_id,
    reviewedBy: row.reviewed_by,
    publishedAt: row.published_at,
    reviewedAt: row.reviewed_at,
  }));
}

export type AdminSourceRow = {
  id: string;
  name: string;
  host: string;
  siteUrl: string;
  feedUrl: string | null;
  status: "active" | "paused";
  publishedCount: number;
  failedCount: number;
  totalCount: number;
};

export async function listAdminSources(
  db: D1Database,
  limit = 60,
): Promise<AdminSourceRow[]> {
  const result = await db
    .prepare(
      `SELECT s.id, s.name, s.host, s.site_url, s.feed_url, s.status,
              COALESCE(SUM(CASE WHEN a.status = 'published' THEN 1 ELSE 0 END), 0) AS published_count,
              COALESCE(SUM(CASE WHEN a.status = 'failed' THEN 1 ELSE 0 END), 0) AS failed_count,
              COUNT(a.id) AS total_count
       FROM sources s
       LEFT JOIN articles a ON a.source_id = s.id
       GROUP BY s.id
       ORDER BY CASE WHEN s.status = 'paused' THEN 0 ELSE 1 END ASC,
                failed_count DESC, total_count DESC, s.name ASC
       LIMIT ?`,
    )
    .bind(Math.min(Math.max(limit, 1), 200))
    .all<{
      id: string;
      name: string;
      host: string;
      site_url: string;
      feed_url: string | null;
      status: "active" | "paused";
      published_count: number;
      failed_count: number;
      total_count: number;
    }>();

  return (result.results ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    host: row.host,
    siteUrl: row.site_url,
    feedUrl: row.feed_url,
    status: row.status,
    publishedCount: Number(row.published_count),
    failedCount: Number(row.failed_count),
    totalCount: Number(row.total_count),
  }));
}

export async function setSourceStatus(
  db: D1Database,
  sourceId: string,
  status: "active" | "paused",
): Promise<boolean> {
  const result = await db
    .prepare("UPDATE sources SET status = ? WHERE id = ?")
    .bind(status, sourceId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function enqueueArticleRegenerate(
  db: D1Database,
  articleId: string,
): Promise<{ jobId: string } | null> {
  const article = await getArticleRow(db, articleId);
  if (!article) return null;

  const now = new Date().toISOString();
  const jobId = `job_regen_${crypto.randomUUID().slice(0, 12)}`;
  const key = `regen:${articleId}:${Date.now()}:${crypto.randomUUID().slice(0, 6)}`;
  const payload = JSON.stringify({ regenerate: true, bypassSelection: true });

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO jobs (id, kind, article_id, payload_json, idempotency_key, next_run_at, state, attempts)
         VALUES (?, 'extract', ?, ?, ?, ?, 'pending', 0)`,
      )
      .bind(jobId, articleId, payload, key, now),
  ];
  if (article.status !== "published" && article.status !== "review") {
    statements.push(
      db
        .prepare(
          `UPDATE articles
           SET status = 'discovered', duplicate_of = NULL, selection_reason = NULL,
               last_error = NULL, updated_at = ?
           WHERE id = ? AND status NOT IN ('published', 'review')`,
        )
        .bind(now, articleId),
    );
  }
  await db.batch(statements);
  return { jobId };
}

export async function rescueSkippedArticle(
  db: D1Database,
  articleId: string,
): Promise<{ jobId: string } | null> {
  const now = new Date().toISOString();
  const jobId = `job_extract_${articleId}`;
  const results = await db.batch([
    db
      .prepare(
        `UPDATE articles
         SET status = 'discovered', duplicate_of = NULL, selection_reason = NULL,
             last_error = NULL, updated_at = ?
         WHERE id = ? AND status = 'skipped'`,
      )
      .bind(now, articleId),
    db
      .prepare(
        `INSERT INTO jobs (id, kind, article_id, payload_json, idempotency_key, next_run_at, state, attempts)
         SELECT ?, 'extract', id, '{"bypassSelection":true}', 'extract:' || id, ?, 'pending', 0
         FROM articles
         WHERE id = ? AND status = 'discovered' AND updated_at = ?
         ON CONFLICT (idempotency_key) DO UPDATE SET
           payload_json = '{"bypassSelection":true}',
           state = 'pending',
           attempts = 0,
           lease_token = NULL,
           lease_expires_at = NULL,
           next_run_at = excluded.next_run_at,
           last_error = NULL,
           updated_at = excluded.next_run_at`,
      )
      .bind(jobId, now, articleId, now),
  ]);
  return (results[0]?.meta.changes ?? 0) > 0 ? { jobId } : null;
}

export async function retryAdminJob(
  db: D1Database,
  jobId: string,
): Promise<{ jobId: string } | null> {
  const row = await db
    .prepare("SELECT id, kind, article_id, state FROM jobs WHERE id = ? AND state IN ('failed', 'deferred')")
    .bind(jobId)
    .first<{ id: string; kind: JobKind; article_id: string | null; state: string }>();
  if (!row) return null;

  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE jobs
         SET state = 'pending', attempts = 0, lease_token = NULL, lease_expires_at = NULL,
             next_run_at = ?, last_error = NULL, updated_at = ?
         WHERE id = ? AND state IN ('failed', 'deferred')`,
      )
      .bind(now, now, jobId),
  ];
  if (row.article_id && (row.kind === "extract" || row.kind === "generate")) {
    const nextArticleStatus = row.kind === "generate" ? "generating" : "discovered";
    statements.push(
      db
        .prepare(
          `UPDATE articles
           SET status = ?, last_error = NULL, updated_at = ?
           WHERE id = ? AND status = 'failed' AND published_revision_id IS NULL`,
        )
        .bind(nextArticleStatus, now, row.article_id),
    );
  }
  const results = await db.batch(statements);
  return (results[0]?.meta.changes ?? 0) > 0 ? { jobId } : null;
}

export type RetentionApplyResult = {
  cutoff: string;
  days: number;
  deleted: {
    article_snapshots: number;
    explanation_revisions: number;
    jobs: number;
  };
  totalDeleted: number;
};

/**
 * Apply retention cleanup using the exact safety predicates from
 * getSnapshotStorageReport and getRetentionReport.
 */
export async function applyRetention(
  db: D1Database,
  options: { days?: number; limit?: number; now?: Date } = {},
): Promise<RetentionApplyResult> {
  const days = Number.isFinite(options.days) ? Math.max(1, Math.trunc(options.days!)) : 90;
  const limit = Number.isFinite(options.limit) ? Math.min(200, Math.max(1, Math.trunc(options.limit!))) : 20;
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();

  const deletedJobs = await db
    .prepare(
      `DELETE FROM jobs
       WHERE id IN (
         SELECT j.id FROM jobs j
         WHERE j.state IN ('done', 'failed')
           AND julianday(j.updated_at) IS NOT NULL
           AND julianday(j.updated_at) < julianday(?)
         ORDER BY julianday(j.updated_at) ASC, j.id ASC
         LIMIT ?
       )`,
    )
    .bind(cutoff, limit)
    .run();

  const deletedRevisions = await db
    .prepare(
      `DELETE FROM explanation_revisions
       WHERE id IN (
         SELECT r.id FROM explanation_revisions r
         JOIN articles a ON a.id = r.article_id
         WHERE a.status = 'published'
           AND (a.published_revision_id IS NULL OR r.id <> a.published_revision_id)
           AND julianday(r.created_at) IS NOT NULL
           AND julianday(r.created_at) < julianday(?)
           AND NOT EXISTS (SELECT 1 FROM reviews v WHERE v.revision_id = r.id)
         ORDER BY julianday(r.created_at) ASC, r.id ASC
         LIMIT ?
       )`,
    )
    .bind(cutoff, limit)
    .run();

  const deletedSnapshots = await db
    .prepare(
      `DELETE FROM article_snapshots
       WHERE id IN (
         SELECT s.id FROM article_snapshots s
         WHERE julianday(s.fetched_at) IS NOT NULL
           AND julianday(s.fetched_at) < julianday(?)
           AND NOT EXISTS (SELECT 1 FROM explanation_revisions r WHERE r.snapshot_id = s.id)
           AND NOT EXISTS (
             SELECT 1 FROM jobs j
             WHERE j.article_id = s.article_id AND j.state IN ('pending', 'running', 'deferred')
           )
           AND EXISTS (
             SELECT 1 FROM article_snapshots newer
             WHERE newer.article_id = s.article_id
               AND (
                 julianday(newer.fetched_at) > julianday(s.fetched_at)
                 OR (julianday(newer.fetched_at) = julianday(s.fetched_at) AND newer.id > s.id)
               )
           )
           AND NOT EXISTS (
             SELECT 1 FROM article_snapshots bad
             WHERE bad.article_id = s.article_id AND julianday(bad.fetched_at) IS NULL
           )
         ORDER BY julianday(s.fetched_at) ASC, s.id ASC
         LIMIT ?
       )`,
    )
    .bind(cutoff, limit)
    .run();

  const jobs = Number(deletedJobs.meta?.changes ?? 0);
  const explanation_revisions = Number(deletedRevisions.meta?.changes ?? 0);
  const article_snapshots = Number(deletedSnapshots.meta?.changes ?? 0);
  return {
    cutoff,
    days,
    deleted: { article_snapshots, explanation_revisions, jobs },
    totalDeleted: article_snapshots + explanation_revisions + jobs,
  };
}
