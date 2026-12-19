import type { Context } from "hono";
import type { AppEnv } from "../../shared/env";
import type { ArticleWithSource, PublishedArticle } from "../../domain/article";
import type { Explanation, Section, SourceRef } from "../../domain/explanation";
import { getPublishedArticleBySlug, getAdjacentArticles, listRelatedArticles } from "../../infrastructure/db";
import { Layout } from "../components/layout";
import { Blocks } from "../components/blocks";
import { DiagramPlate } from "../components/diagram";
import { bookmarkJson } from "../lib/bookmark";
import { parseExplanation, parseProvenance } from "../lib/content";
import { absoluteUrl, formatDate, plural } from "../lib/format";
import {
  IconArrowLeft,
  IconArrowRight,
  IconArrowUpRight,
  IconBookmark,
  IconLink,
} from "../components/icons";
import { renderNotFound } from "./not-found";

export async function renderArticle(c: Context<AppEnv>) {
  const slug = c.req.param("slug");
  if (!slug) return renderNotFound(c);

  const article = await getPublishedArticleBySlug(c.env.DB, slug);
  if (!article) return renderNotFound(c);

  const explanation = parseExplanation(article.revisionContent);
  if (!explanation) return renderNotFound(c);

  const provenance = parseProvenance(article.revisionProvenance);
  const [related, adjacent] = await Promise.all([
    listRelatedArticles(c.env.DB, article.id, article.topicId, 3),
    getAdjacentArticles(c.env.DB, article.publishedAt, article.id),
  ]);

  const diagramSectionIndex = pickDiagramSectionIndex(explanation.sections);
  const sourcesById = new Map(explanation.sources.map((s) => [s.id, s]));

  return c.render(
    <Layout
      title={explanation.contextHeadline}
      description={explanation.dek}
      path={`/articles/${article.slug}`}
      site={c.get("site")}
      siteUrl={c.env.SITE_URL}
      active={null}
      ogType="article"
      jsonLd={articleJsonLd(c.env.SITE_URL, article, explanation, provenance.generatedAt ?? null)}
    >
      <article class="article-page">
        <ArticleHeader article={article} explanation={explanation} />

        <div class="article-layout">
          <ContentsRail explanation={explanation} />

          <div class="article-main">
            <MobileToc explanation={explanation} />
            <SummarySheet explanation={explanation} />

            {explanation.sections.map((section, index) => (
              <>
                <SectionView section={section} number={index + 1} sources={sourcesById} />
                {index === diagramSectionIndex ? (
                  <DiagramPlate diagram={explanation.diagram} figure="1" />
                ) : null}
              </>
            ))}

            <TranslationPanel explanation={explanation} sources={sourcesById} />
            <TradeoffPanel explanation={explanation} />
            <UsefulPanel explanation={explanation} />
            <SourcesPanel sources={explanation.sources} />
            <SheetRecord
              article={article}
              explanation={explanation}
              provenance={provenance}
              reportUrl={correctionReportUrl(c.env.CORRECTIONS_URL, c.env.SITE_URL, article, explanation)}
            />
            <ArticleFooter adjacent={adjacent} />
          </div>

          <SheetRail article={article} explanation={explanation} />
        </div>

        {related.length > 0 ? (
          <RelatedStrip articles={related} />
        ) : null}
      </article>
    </Layout>,
  );
}

function pickDiagramSectionIndex(sections: Section[]): number {
  const match = sections.findIndex((section) =>
    /mechanism|how|architect|design|pipeline|flow|work|system|protocol|engine|request|query|storage/i.test(
      `${section.id} ${section.title}`,
    ),
  );
  if (match !== -1) return match;
  return Math.min(1, Math.max(0, sections.length - 1));
}

function ArticleHeader({
  article,
  explanation,
}: {
  article: PublishedArticle;
  explanation: Explanation;
}) {
  return (
    <header class="article-head">
      <nav class="breadcrumb" aria-label="Breadcrumb">
        <a href="/">Index</a>
        <span aria-hidden="true">/</span>
        {article.topicId ? (
          <a href={`/?topic=${encodeURIComponent(article.topicId)}`}>
            {article.topicLabel ?? "Topic"}
          </a>
        ) : (
          <span>Engineering</span>
        )}
      </nav>

      <h1 class="article-head__title">{explanation.contextHeadline}</h1>
      <p class="article-head__dek">{explanation.dek}</p>

      <div class="article-head__byline">
        <span>
          <a
            class="byline-source"
            href={`/?source=${encodeURIComponent(article.sourceId)}`}
          >
            {article.sourceName}
          </a>
        </span>
        {article.author && article.author.trim().toLowerCase() !== article.sourceName.trim().toLowerCase() ? (
          <>
            <span class="sep">/</span>
            <span>{article.author}</span>
          </>
        ) : null}
        <span class="sep">/</span>
        <span>{formatDate(article.publishedAt)}</span>
        <span class="sep">/</span>
        <span>{explanation.readingMinutes} min read</span>
      </div>

      <div class="article-actions">
        <a
          class="button button--primary"
          href={article.canonicalUrl}
          target="_blank"
          rel="noopener"
        >
          Read original <IconArrowUpRight size={12} />
        </a>
        <button
          type="button"
          class="button button--quiet save-button js-only"
          data-bookmark={bookmarkJson(article)}
          aria-pressed="false"
          aria-label={`Save ${explanation.contextHeadline}`}
        >
          <IconBookmark size={14} />
          <span class="save-button__label">Save</span>
        </button>
        <button
          type="button"
          class="button button--quiet copy-button js-only"
          data-copy-link
          aria-label="Copy a link to this explainer"
        >
          <IconLink size={14} />
          <span>Copy link</span>
        </button>
      </div>
    </header>
  );
}

function tocItems(explanation: Explanation) {
  return [
    { href: "#summary", label: "Summary", number: "00" },
    ...explanation.sections.map((section, index) => ({
      href: `#${section.id}`,
      label: section.title,
      number: String(index + 1).padStart(2, "0"),
    })),
    { href: "#eli5", label: "Plain-language model", number: "E" },
    { href: "#tradeoffs", label: "Trade-offs", number: "T" },
    { href: "#sources", label: "Sources", number: "S" },
  ];
}

function MobileToc({ explanation }: { explanation: Explanation }) {
  const items = tocItems(explanation);
  return (
    <details class="mobile-toc">
      <summary class="mobile-toc__summary">Contents ({items.length})</summary>
      <ol class="contents-list">
        {items.map((item) => (
          <li>
            <a href={item.href}>
              <span class="contents-list__num">{item.number}</span>
              <span>{item.label}</span>
            </a>
          </li>
        ))}
      </ol>
    </details>
  );
}

function ContentsRail({ explanation }: { explanation: Explanation }) {
  const items = tocItems(explanation);

  return (
    <aside class="contents-rail" aria-label="Contents">
      <p class="rail-label">Contents</p>
      <ol class="contents-list">
        {items.map((item) => (
          <li>
            <a href={item.href}>
              <span class="contents-list__num">{item.number}</span>
              <span>{item.label}</span>
            </a>
          </li>
        ))}
      </ol>
      <a class="contents-rail__top" href="#main">
        Back to top <IconArrowUpRight size={11} />
      </a>
    </aside>
  );
}

function SummarySheet({ explanation }: { explanation: Explanation }) {
  return (
    <section class="summary-sheet" id="summary" aria-labelledby="summary-title">
      <div class="summary-sheet__head">
        <h2 id="summary-title">TL;DR</h2>
        <span class="field-label">At a glance</span>
      </div>
      <p class="summary-sheet__sentence">{explanation.oneSentence}</p>
      <ol class="summary-list">
        {explanation.tldr.map((item, index) => (
          <li>
            <span class="summary-list__num" aria-hidden="true">
              {String(index + 1).padStart(2, "0")}
            </span>
            <p>{item}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function SectionView({
  section,
  number,
  sources,
}: {
  section: Section;
  number: number;
  sources: Map<string, SourceRef>;
}) {
  return (
    <section class="article-section" id={section.id} aria-labelledby={`${section.id}-title`}>
      <h2 id={`${section.id}-title`}>
        <span class="article-section__num" aria-hidden="true">
          {String(number).padStart(2, "0")}
        </span>
        {section.title}
      </h2>
      <Blocks blocks={section.blocks} sources={sources} />
    </section>
  );
}

function TranslationPanel({
  explanation,
  sources,
}: {
  explanation: Explanation;
  sources: Map<string, SourceRef>;
}) {
  return (
    <section class="translation-panel" id="eli5" aria-labelledby="eli5-title">
      <div class="translation-panel__head">
        <h2 id="eli5-title">Plain-language model</h2>
        <span class="field-label">ELI5</span>
      </div>
      <div class="translation-panel__body">
        <Blocks blocks={explanation.eli5.body} sources={sources} />
      </div>
      <p class="translation-panel__limit">
        <span class="field-label">Where the analogy stops</span>
        <span>{explanation.eli5.limit}</span>
      </p>
    </section>
  );
}

function TradeoffPanel({ explanation }: { explanation: Explanation }) {
  return (
    <section class="article-section tradeoff-section" id="tradeoffs" aria-labelledby="tradeoffs-title">
      <h2 id="tradeoffs-title">Trade-offs</h2>
      <div class="tradeoff-list">
        {explanation.tradeoffs.map((tradeoff, index) => (
          <div class="tradeoff">
            <div class="tradeoff__title">
              <span class="tradeoff__num" aria-hidden="true">
                {String(index + 1).padStart(2, "0")}
              </span>
              <h3>{tradeoff.title}</h3>
            </div>
            <p>{tradeoff.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function UsefulPanel({ explanation }: { explanation: Explanation }) {
  const showCaveats = explanation.caveats.length > 0;
  return (
    <section class="article-section useful-section" id="useful" aria-labelledby="useful-title">
      <div class={showCaveats ? "useful-grid" : "useful-grid useful-grid--single"}>
        <div>
          <h2 id="useful-title">When this matters</h2>
          <ul class="check-list">
            {explanation.whenUseful.map((item) => (
              <li>{item}</li>
            ))}
          </ul>
        </div>
        {showCaveats ? (
          <div>
            <h2 id="limits-title">What to keep in mind</h2>
            <ul class="limit-list" aria-labelledby="limits-title">
              {explanation.caveats.map((item) => (
                <li>{item}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function SourcesPanel({ sources }: { sources: SourceRef[] }) {
  return (
    <section class="sources-panel" id="sources" aria-labelledby="sources-title">
      <div class="section-head">
        <h2 id="sources-title">Sources</h2>
        <span class="section-head__meta">{plural(sources.length, "reference")}</span>
      </div>
      <ol class="source-list">
        {sources.map((source) => (
          <li id={`source-${source.id}`}>
            <span class="source-list__id">{source.id}</span>
            <div class="source-list__body">
              <a href={source.url} target="_blank" rel="noopener">
                {source.label} <IconArrowUpRight size={11} />
              </a>
              {source.sectionPath ? <p class="source-list__path mono">Section: {source.sectionPath}</p> : null}
              {source.note ? <p>{source.note}</p> : null}
            </div>
          </li>
        ))}
      </ol>
      <p class="sources-panel__note">
        Citations in the text point to these entries. Claims attributed to the article come from
        the linked source; background material is marked as such. Quotes are kept short and linked.
      </p>
    </section>
  );
}

/**
 * A prefilled GitHub "new issue" link that names the exact revision, so a
 * correction can be checked against the immutable copy the reader saw.
 * Returns null when CORRECTIONS_URL is unset or not an https URL.
 */
export function correctionReportUrl(
  base: string | undefined,
  siteUrl: string,
  article: PublishedArticle,
  explanation: Explanation,
): string | null {
  if (!base) return null;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const page = absoluteUrl(siteUrl, `/articles/${article.slug}`);
  url.searchParams.set("title", `Correction: ${explanation.contextHeadline}`.slice(0, 200));
  url.searchParams.set(
    "body",
    [
      `Explainer: ${page}`,
      `Revision: ${article.revisionId}`,
      `Original article: ${article.canonicalUrl}`,
      "",
      "What is wrong:",
      "",
      "",
      "What the original article says instead (quote or section):",
      "",
    ].join("\n"),
  );
  return url.toString();
}

function SheetRecord({
  article,
  explanation,
  provenance,
  reportUrl,
}: {
  article: PublishedArticle;
  explanation: Explanation;
  provenance: ReturnType<typeof parseProvenance>;
  reportUrl: string | null;
}) {
  return (
    <section class="sheet-record" id="sheet-record" aria-labelledby="record-title">
      <div class="section-head">
        <h2 id="record-title">Revision record</h2>
        <span class="section-head__meta">Immutable copy</span>
      </div>
      <dl class="record-grid">
        <div>
          <dt>Original title</dt>
          <dd>
            <a href={article.canonicalUrl} target="_blank" rel="noopener">
              {article.originalTitle}
            </a>
          </dd>
        </div>
        <div>
          <dt>Publisher</dt>
          <dd>{article.sourceName}</dd>
        </div>
        <div>
          <dt>Original date</dt>
          <dd>{formatDate(article.publishedAt)}</dd>
        </div>
        <div>
          <dt>Reading time</dt>
          <dd>{plural(explanation.readingMinutes, "minute")}</dd>
        </div>
        <div>
          <dt>Editorial</dt>
          <dd>{provenance.reviewedBy ?? "Understory editorial"}</dd>
        </div>
        <div>
          <dt>Revision</dt>
          <dd class="mono">{article.revisionId}</dd>
        </div>
        <div>
          <dt>Source snapshot</dt>
          <dd class="mono">{provenance.sourceSnapshotId ?? "fixture"}</dd>
        </div>
        <div>
          <dt>Pipeline</dt>
          <dd class="mono">
            {provenance.modelId ?? "editorial"} / {provenance.promptVersion ?? "v1"}
          </dd>
        </div>
      </dl>
      <p class="sheet-record__note">
        Published revisions are immutable. A new source snapshot or a substantive correction
        creates a new revision rather than editing this one.
      </p>
      {reportUrl ? (
        <p class="sheet-record__note sheet-record__report">
          Spotted something the source does not support?{" "}
          <a class="text-link" href={reportUrl} target="_blank" rel="noopener">
            Report a problem with this explainer
          </a>
          . The report opens a public GitHub issue that names this revision.
        </p>
      ) : null}
    </section>
  );
}

function ArticleFooter({
  adjacent,
}: {
  adjacent: { newer: ArticleWithSource | null; older: ArticleWithSource | null };
}) {
  return (
    <nav class="article-footer-nav" aria-label="More explainers">
      {adjacent.newer ? (
        <a class="article-footer-nav__item" href={`/articles/${adjacent.newer.slug}`}>
          <span class="field-label">
            <IconArrowLeft size={12} /> Newer explainer
          </span>
          <span>{adjacent.newer.contextHeadline ?? adjacent.newer.originalTitle}</span>
        </a>
      ) : (
        <span />
      )}
      {adjacent.older ? (
        <a class="article-footer-nav__item article-footer-nav__item--right" href={`/articles/${adjacent.older.slug}`}>
          <span class="field-label">
            Older explainer <IconArrowRight size={12} />
          </span>
          <span>{adjacent.older.contextHeadline ?? adjacent.older.originalTitle}</span>
        </a>
      ) : (
        <span />
      )}
    </nav>
  );
}

function SheetRail({
  article,
  explanation,
}: {
  article: PublishedArticle;
  explanation: Explanation;
}) {
  return (
    <aside class="sheet-rail" aria-label="Article details">
      <div class="sheet-card">
        <div class="sheet-card__head">
          <span class="field-label">Revision</span>
          <span class="mono">{article.revisionId.slice(-10)}</span>
        </div>
        <dl class="sheet-fields">
          <div>
            <dt>Source</dt>
            <dd>
              <a href={article.sourceSiteUrl} target="_blank" rel="noopener">
                {article.sourceName} <IconArrowUpRight size={10} />
              </a>
            </dd>
          </div>
          <div>
            <dt>Original</dt>
            <dd>
              <a href={article.canonicalUrl} target="_blank" rel="noopener">
                Read at the publisher <IconArrowUpRight size={10} />
              </a>
            </dd>
          </div>
          <div>
            <dt>Published</dt>
            <dd>{formatDate(article.publishedAt)}</dd>
          </div>
          <div>
            <dt>Reading time</dt>
            <dd>{explanation.readingMinutes} min</dd>
          </div>
          <div>
            <dt>Diagram</dt>
            <dd>
              <a href="#diagram">{explanation.diagram.title}</a>
            </dd>
          </div>
        </dl>
      </div>

      <div class="reading-note">
        <span class="field-label">Reading note</span>
        <p>
          The explainer separates what the source reports from general background. Follow the
          numbered citations to the source list.
        </p>
      </div>
    </aside>
  );
}

function RelatedStrip({ articles }: { articles: ArticleWithSource[] }) {
  return (
    <section class="related-strip" aria-labelledby="related-title">
      <div class="section-head">
        <h2 id="related-title">Nearby</h2>
        <span class="section-head__meta">Other explainers</span>
      </div>
      <div class="related-grid">
        {articles.map((article) => (
          <a class="related-card" href={`/articles/${article.slug}`}>
            <span class="related-card__source">{article.sourceName}</span>
            <span class="related-card__title">
              {article.contextHeadline ?? article.originalTitle}
            </span>
            <span class="related-card__meta">
              {formatDate(article.publishedAt)}
              {article.readingMinutes ? ` / ${article.readingMinutes} min` : ""}
            </span>
          </a>
        ))}
      </div>
    </section>
  );
}

export function articleJsonLd(
  siteUrl: string,
  article: PublishedArticle,
  explanation: Explanation,
  modifiedAt: string | null,
): Record<string, unknown> {
  const pageUrl = new URL(`/articles/${article.slug}`, siteUrl).toString();
  const home = new URL("/", siteUrl).toString();
  const publisher = {
    "@type": "Organization",
    name: "Understory",
    url: home,
    logo: { "@type": "ImageObject", url: new URL("/assets/favicon.svg", siteUrl).toString() },
  };
  const crumbs: Array<{ name: string; item: string }> = [{ name: "Index", item: home }];
  if (article.topicId && article.topicLabel) {
    crumbs.push({ name: article.topicLabel, item: new URL(`/?topic=${encodeURIComponent(article.topicId)}`, siteUrl).toString() });
  }
  crumbs.push({ name: explanation.contextHeadline, item: pageUrl });
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Article",
        "@id": `${pageUrl}#article`,
        headline: explanation.contextHeadline,
        description: explanation.dek,
        abstract: explanation.oneSentence,
        datePublished: article.publishedAt,
        dateModified: modifiedAt ?? article.publishedAt,
        inLanguage: "en",
        mainEntityOfPage: pageUrl,
        url: pageUrl,
        image: new URL("/assets/og.png", siteUrl).toString(),
        author: { "@type": "Person", name: article.author ?? article.sourceName },
        publisher,
        isBasedOn: article.canonicalUrl,
        ...(article.topicLabel ? { about: article.topicLabel, articleSection: article.topicLabel } : {}),
        timeRequired: `PT${explanation.readingMinutes}M`,
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: crumbs.map((crumb, index) => ({ "@type": "ListItem", position: index + 1, name: crumb.name, item: crumb.item })),
      },
    ],
  };
}
