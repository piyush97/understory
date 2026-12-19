import type { Context } from "hono";
import type { AppEnv } from "../../shared/env";
import { cachedTopics } from "../lib/cache";
import { Layout } from "../components/layout";
import { IconArrowRight, IconRss } from "../components/icons";
import { plural } from "../lib/format";
import { topicFeedPath } from "./meta";

export async function renderTopics(c: Context<AppEnv>) {
  const allTopics = await cachedTopics(c);
  const topics = allTopics.filter((topic) => topic.count > 0);

  return c.render(
    <Layout
      title="Topics"
      description="Browse Understory explainers by subject, from AI infrastructure to query engines."
      path="/topics"
      site={c.get("site")}
      siteUrl={c.env.SITE_URL}
      active="topics"
    >
      <div class="page page--index">
        <header class="page-head">
          <h1>Topics</h1>
          <p>
            Every explainer is filed under one subject. The counts reflect published explainers, not
            the queue.
          </p>
        </header>

        <div class="topic-index">
          {topics.map((topic, index) => (
            <a class="topic-row" href={`/?topic=${encodeURIComponent(topic.id)}`}>
              <span class="topic-row__num" aria-hidden="true">
                {String(index + 1).padStart(2, "0")}
              </span>
              <span class="topic-row__body">
                <span class="topic-row__title">{topic.label}</span>
                {topic.description ? (
                  <span class="topic-row__description">{topic.description}</span>
                ) : null}
              </span>
              <span class="topic-row__count">
                {plural(topic.count, "explainer")}
                <IconArrowRight size={14} />
              </span>
            </a>
          ))}
        </div>

        {topics.length > 0 ? (
          <section class="topic-feeds" aria-labelledby="topic-feeds-title">
            <h2 id="topic-feeds-title" class="field-label">
              Follow a topic by RSS
            </h2>
            <p>
              Every topic has its own feed of the newest 50 explainers. The{" "}
              <a class="text-link" href="/feed.xml">site feed</a> carries all of them.
            </p>
            <ul class="topic-feeds__list">
              {topics.map((topic) => (
                <li>
                  <a class="text-link" href={topicFeedPath(topic.id)}>
                    <IconRss size={12} /> {topic.label}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <p class="page-note">
          Only topics with at least one published explainer are listed. A new subject appears after
          its first explainer is published.
        </p>
      </div>
    </Layout>,
  );
}
