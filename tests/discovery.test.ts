import { describe, expect, it, vi, afterEach } from "vitest";
import { parseHTML } from "linkedom";
import { parseDiscoveryHtml, parseFeedXml, parseHeadingDate, parseOpml } from "../src/pipeline/discovery";
import { extractArticle } from "../src/pipeline/extract";

afterEach(() => {
  vi.unstubAllGlobals();
});

const page = `
  <h2>Tuesday, October 20, 2026</h2>
  <div class="entries">
    <div class="entry">
      <span class="source"><a href="http://www.codenameone.com/blog.html">CodeName One</a></span>
      <span class="title"><a href="https://www.codenameone.com/blog/desktop-tools/?utm_source=rss">Give Your Desktop App a Useful Title Bar</a></span>
    </div>
    <div class="entry">
      <span class="source"><a href="https://robots.thoughtbot.com/">Thoughtbot</a></span>
      <span class="title"><a href="https://feed.thoughtbot.com/link/24077/17501068/design-systems">Design systems in an AI era; what changes?</a></span>
    </div>
  </div>
  <h2>Monday, October 19, 2026</h2>
  <div class="entries">
    <div class="entry">
      <span class="source"><a href="https://example.com">Example &amp; Co</a></span>
      <span class="title"><a href="https://example.com/post">A &lt;b&gt;real&lt;/b&gt; post &amp; more</a></span>
    </div>
  </div>
`;

describe("discovery page parsing", () => {
  it("parses dates from the heading and attaches them to entries", () => {
    const posts = parseDiscoveryHtml(page);
    expect(posts).toHaveLength(3);
    expect(posts[0]).toMatchObject({
      title: "Give Your Desktop App a Useful Title Bar",
      sourceName: "CodeName One",
      publishedAt: "2026-10-20T12:00:00.000Z",
    });
    expect(posts[0]?.url).toBe(
      "https://www.codenameone.com/blog/desktop-tools",
    );
    expect(posts[2]?.publishedAt).toBe("2026-10-19T12:00:00.000Z");
  });

  it("decodes entities in titles and source names", () => {
    const posts = parseDiscoveryHtml(page);
    expect(posts[2]?.title).toBe("A <b>real</b> post & more");
    expect(posts[2]?.sourceName).toBe("Example & Co");
  });

  it("deduplicates repeated links", () => {
    const posts = parseDiscoveryHtml(page + page);
    expect(posts).toHaveLength(3);
  });

  it("ignores malformed dates rather than inventing one", () => {
    expect(parseHeadingDate("Tuesday, October 20, 2026")).toBe(
      "2026-10-20T12:00:00.000Z",
    );
    expect(parseHeadingDate("Tuesday, Febtober 20, 2026")).toBeNull();
    expect(parseHeadingDate("Yesterday")).toBeNull();
  });
});

describe("OPML parsing", () => {
  it("reads single and double quoted outline attributes", () => {
    const outlines = parseOpml(`
      <opml version="2.0">
        <body>
          <outline text="Cloudflare Blog" title="Cloudflare Blog" type="rss"
            xmlUrl="https://blog.cloudflare.com/rss/" htmlUrl="https://blog.cloudflare.com/" />
          <outline title='Example' type='rss' xmlUrl='https://example.com/feed.xml' htmlUrl='https://www.example.com/' />
        </body>
      </opml>
    `);
    expect(outlines).toEqual([
      {
        name: "Cloudflare Blog",
        siteUrl: "https://blog.cloudflare.com/",
        feedUrl: "https://blog.cloudflare.com/rss/",
        host: "blog.cloudflare.com",
      },
      {
        name: "Example",
        siteUrl: "https://www.example.com/",
        feedUrl: "https://example.com/feed.xml",
        host: "example.com",
      },
    ]);
  });

  it("drops outlines with no feed or invalid site URL", () => {
    expect(parseOpml('<outline title="No feed" htmlUrl="https://example.com/" />')).toEqual([]);
    expect(
      parseOpml('<outline title="Bad" xmlUrl="https://example.com/feed" htmlUrl="javascript:x" />'),
    ).toEqual([]);
  });
});

describe("RSS and Atom feed parsing", () => {
  it("parses RSS 2.0 items with CDATA and content:encoded", () => {
    const rss = `<?xml version="1.0"?>
      <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
        <channel>
          <item>
            <title><![CDATA[How We Sharded Postgres]]></title>
            <link>https://example.com/posts/sharding?utm_source=rss</link>
            <pubDate>Tue, 20 Oct 2026 12:00:00 GMT</pubDate>
            <description>Short summary</description>
            <content:encoded><![CDATA[<p>First paragraph &amp; details.</p><p>Second paragraph.</p>]]></content:encoded>
          </item>
        </channel>
      </rss>`;
    const entries = parseFeedXml(rss, "https://example.com/feed.xml");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({
      title: "How We Sharded Postgres",
      url: "https://example.com/posts/sharding",
      publishedAt: "2026-10-20T12:00:00.000Z",
      content: "First paragraph & details.\n\nSecond paragraph.",
    });
  });

  it("parses Atom entries with alternate links and strips malformed items", () => {
    const atom = `<?xml version="1.0"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>Atom Post</title>
          <link rel="self" href="https://example.com/self" />
          <link rel="alternate" href="/posts/atom-post" />
          <published>2026-10-21T08:30:00Z</published>
          <content type="html">&lt;p&gt;Body text.&lt;/p&gt;</content>
        </entry>
        <entry>
          <title>Bad</title>
          <link href="javascript:alert(1)" />
        </entry>
      </feed>`;
    const entries = parseFeedXml(atom, "https://example.com/atom.xml");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.url).toBe("https://example.com/posts/atom-post");
    expect(entries[0]?.publishedAt).toBe("2026-10-21T08:30:00.000Z");
  });
});

describe("article extraction header handling", () => {
  it("strips top-level site header but preserves article header headings", async () => {
    // Minimal HTMLRewriter shim backed by linkedom to exercise extractArticle's selector handlers in Node.
    class NodeHtmlRewriter {
      private handlers: Array<{ selector: string; handler: { element?: (el: unknown) => void; text?: (chunk: { text: string }) => void } }> = [];
      on(selector: string, handler: { element?: (el: unknown) => void; text?: (chunk: { text: string }) => void }) {
        this.handlers.push({ selector, handler });
        return this;
      }
      transform(response: Response) {
        return {
          text: async () => {
            const html = await response.text();
            const { document } = parseHTML(html);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const walk = (node: any) => {
              const endCallbacks: Array<() => void> = [];
              let removed = false;
              for (const { selector, handler } of this.handlers) {
                const parts = selector.split(",").map((s) => s.trim()).filter(Boolean);
                if (parts.some((p) => { try { return Boolean(node.matches?.(p)); } catch { return false; } })) {
                  handler.element?.({
                    remove: () => { removed = true; },
                    getAttribute: (n: string) => node.getAttribute(n),
                    onEndTag: (cb: () => void) => { endCallbacks.push(cb); },
                  });
                }
              }
              if (!removed) {
                for (const child of Array.from(node.childNodes ?? []) as Array<any>) {
                  if (child.nodeType === 1) walk(child);
                  else if (child.nodeType === 3) {
                    const text = String(child.textContent ?? "");
                    for (const { handler } of this.handlers) {
                      handler.text?.({ text });
                    }
                  }
                }
              }
              for (const cb of endCallbacks) cb();
            };
            if (document.documentElement) walk(document.documentElement);
            return "";
          },
        };
      }
    }
    vi.stubGlobal("HTMLRewriter", NodeHtmlRewriter);

    const html = `
      <html><body>
        <header><nav><a href="/">Home</a></nav><p>Site banner chrome</p></header>
        <article>
          <header>
            <h1>Inside the Storage Engine</h1>
            <p>Subtitle inside article header that explains the core architecture.</p>
          </header>
          <p>Main article body paragraph with concrete details about pages and locks.</p>
        </article>
      </body></html>`;
    const extracted = await extractArticle(html, "https://example.com/post");
    const texts = extracted.blocks.map((b) => b.text).join(" ");
    expect(texts).not.toContain("Site banner chrome");
    expect(texts).toContain("Inside the Storage Engine");
    expect(texts).toContain("Subtitle inside article header");
    expect(texts).toContain("Main article body paragraph");
  });
});
