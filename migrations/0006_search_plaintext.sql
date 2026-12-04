-- Rebuild the search index from explainer prose instead of raw content JSON.
--
-- The old index stored content_json, so JSON key names ("tldr", "type",
-- "schemaVersion", ...) and identifiers (source ids, URLs, evidenceIds) became
-- searchable tokens that matched nearly every article. Publication now indexes
-- searchableText() (src/domain/explanation.ts); this migration brings the
-- existing published rows in line by extracting the same readable fields with
-- json_tree, which D1 supports.
--
-- The key exclusion list below MUST stay in sync with searchableText(). A
-- parity test in tests/search.test.ts fails if the two drift apart.
--
-- Like 0004, this is re-runnable: it clears and rebuilds from the current
-- published set, which is also the recovery path if the index ever drifts.

DELETE FROM search_index;

INSERT INTO search_index (article_id, slug, title, dek, body)
SELECT a.id, a.slug,
       COALESCE(a.context_headline, a.original_title),
       COALESCE(a.dek, ''),
       (SELECT group_concat(j.value, char(10))
          FROM json_tree(r.content_json) j
         WHERE j.type = 'text'
           AND j.key NOT IN ('schemaVersion','id','type','cite','kind','url','topic',
                             'from','to','language','tone','publishedAt')
           AND j.path NOT LIKE '%evidenceIds%')
FROM articles a
JOIN explanation_revisions r ON r.id = a.published_revision_id
WHERE a.status = 'published';
