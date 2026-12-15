import { describe, expect, it } from "vitest";
import type { Explanation } from "../src/domain/explanation";
import { searchableText } from "../src/domain/explanation";
import { readFileSync } from "node:fs";
import { explanation as base, seed, seedRevision, sqliteDb } from "./helpers/sqlite";

// Every optional field of the explanation schema at once, so a future schema
// change that searchableText() or the 0006 migration forgets to index fails here.
function fullFields(): Explanation {
  const e = structuredClone(base);
  e.oneSentence = "onesentence marker sentence";
  e.diagram.caption = "diagramcaption marker";
  e.diagram.conceptual = !e.diagram.conceptual;
  for (const node of e.diagram.nodes) node.detail = `nodedetail ${node.id} marker`;
  for (const edge of e.diagram.edges) edge.label = `edgelabel ${edge.from} ${edge.to} marker`;
  for (const section of e.sections) {
    section.blocks.push({ type: "p", runs: [{ text: "backgroundrun marker", background: true }] });
    section.blocks.push({ type: "code", language: "ts", code: "codemarker code", caption: "codecaption marker" });
    section.blocks.push({ type: "quote", runs: [{ text: "quotemarker quote" }], attribution: "quoteattribution marker" });
    section.blocks.push({ type: "note", tone: "warning", title: "notemarker title", runs: [{ text: "notemarker body" }] });
    section.blocks.push({ type: "note", tone: "background", title: "bgnotemarker title", runs: [{ text: "bgnotemarker body" }] });
    section.blocks.push({ type: "list", ordered: true, items: [[{ text: "listmarker item" }]] });
  }
  e.eli5.body.push({ type: "note", tone: "note", title: "eli5notemarker title", runs: [{ text: "eli5notemarker body" }] });
  for (const source of e.sources) {
    source.note = `sourcenote ${source.id} marker`;
    source.sectionPath = `sectionpath ${source.id} marker`;
  }
  return e;
}

describe("searchableText full field coverage", () => {
  it("indexes every optional field and keeps migration parity", async () => {
    const db = sqliteDb();
    try {
      seed(db);
      const full = fullFields();
      db.sqlite
        .prepare("INSERT INTO article_snapshots (id, article_id, source_hash, blocks_json, word_count, extractor_version, fetched_at) VALUES ('snapshot-full', 'article', 'hash-full', '[]', 300, 'test', ?)")
        .run(new Date().toISOString());
      seedRevision(db, "draft", "revision-full", full, "snapshot-full");
      const { approveRevision } = await import("../src/infrastructure/db");
      expect(await approveRevision(db.db, "revision-full", "reviewer", null)).not.toBeNull();

      const live = db.sqlite.prepare("SELECT body FROM search_index").get() as { body: string };
      for (const marker of ["onesentence marker sentence","diagramcaption marker","nodedetail","edgelabel","backgroundrun marker","codemarker code","codecaption marker","quotemarker quote","quoteattribution marker","notemarker title","notemarker body","bgnotemarker title","bgnotemarker body","listmarker item","eli5notemarker title","eli5notemarker body","sourcenote","sectionpath"])
        expect(live.body, marker).toContain(marker);
      for (const token of ["schemaVersion","evidenceIds","\"tldr\"","https"])
        expect(live.body, token).not.toContain(token);

      db.sqlite.exec(readFileSync(new URL("../migrations/0006_search_plaintext.sql", import.meta.url), "utf8"));
      const rebuilt = db.sqlite.prepare("SELECT body FROM search_index").get() as { body: string };
      const words = (s: string) => [...new Set(s.toLowerCase().match(/[a-z0-9]+/g))].sort();
      expect(words(rebuilt.body)).toEqual(words(live.body));
    } finally {
      db.sqlite.close();
    }
  });
});
