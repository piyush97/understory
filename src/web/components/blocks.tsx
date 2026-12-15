import type { Child } from "hono/jsx";
import type { Block, Inline, SourceRef } from "../../domain/explanation";

export function InlineRuns({
  runs,
  sources,
}: {
  runs: Inline[];
  sources?: Map<string, SourceRef>;
}) {
  return (
    <>
      {runs.map((run) => {
        let content: Child = run.text;
        if (run.code) content = <code>{run.text}</code>;
        else if (run.strong) content = <strong>{run.text}</strong>;
        else if (run.em) content = <em>{run.text}</em>;

        if (run.background) {
          content = (
            <span class="run-background" title="General background, not from the source">
              {content}
            </span>
          );
        }

        const source = run.cite ? sources?.get(run.cite) : undefined;

        return (
          <>
            {content}
            {run.cite ? (
              <sup class="cite">
                <a
                  class="cite__link"
                  href={`#source-${run.cite}`}
                  aria-label={`See source ${run.cite.slice(1)}`}
                  data-cite-id={run.cite}
                  data-cite-label={source?.label}
                  data-cite-url={source?.url}
                  data-cite-note={source?.note}
                  data-cite-path={source?.sectionPath}
                >
                  {run.cite.slice(1)}
                </a>
              </sup>
            ) : null}
          </>
        );
      })}
    </>
  );
}

export function Blocks({
  blocks,
  sources,
}: {
  blocks: Block[];
  sources?: Map<string, SourceRef>;
}) {
  return (
    <>
      {blocks.map((block) => (
        <BlockView block={block} sources={sources} />
      ))}
    </>
  );
}

export function BlockView({
  block,
  sources,
}: {
  block: Block;
  sources?: Map<string, SourceRef>;
}) {
  switch (block.type) {
    case "p":
      return (
        <p>
          <InlineRuns runs={block.runs} sources={sources} />
        </p>
      );
    case "list": {
      const items = block.items.map((item) => (
        <li>
          <InlineRuns runs={item} sources={sources} />
        </li>
      ));
      return block.ordered ? <ol>{items}</ol> : <ul>{items}</ul>;
    }
    case "code":
      return (
        <figure class="code-block">
          <div class="code-block__head">
            <span class="code-block__lang">{block.language}</span>
            <button
              type="button"
              class="code-copy js-only"
              data-copy-code
              aria-label={`Copy ${block.language} code`}
            >
              Copy
            </button>
          </div>
          <pre>
            <code>{block.code}</code>
          </pre>
          {block.caption ? <figcaption>{block.caption}</figcaption> : null}
        </figure>
      );
    case "quote":
      return (
        <blockquote>
          <p>
            <InlineRuns runs={block.runs} sources={sources} />
          </p>
          {block.attribution ? <footer>{block.attribution}</footer> : null}
        </blockquote>
      );
    case "note":
      return (
        <aside class={`note note--${block.tone}`}>
          <p class="note__title">
            {block.tone === "background" ? <span class="note__tag">Background</span> : null}
            {block.title}
          </p>
          <div class="note__body">
            <InlineRuns runs={block.runs} sources={sources} />
          </div>
        </aside>
      );
  }
}
