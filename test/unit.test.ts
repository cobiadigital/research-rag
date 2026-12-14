import { describe, expect, it } from "vitest";
import { chunkText } from "../src/chunk";
import { parseEmbeddings, embedInput } from "../src/embed";
import { reciprocalRankFusion, toFtsQuery } from "../src/fusion";
import { htmlToText } from "../src/html";

describe("chunkText", () => {
  it("keeps short text as one chunk", () => {
    expect(chunkText("Hello   world.\n\n\n\nBye")).toEqual(["Hello world.\n\nBye"]);
  });
  it("splits long text under the limit with overlap", () => {
    const para = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} talks about topic ${i % 7}.`).join(" ");
    const text = [para, para, para].join("\n\n");
    const chunks = chunkText(text, { maxChars: 500, overlapChars: 100 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(500);
    // Consecutive chunks share some text.
    const tail = chunks[0].slice(-40);
    expect(chunks[1].includes(tail.split(" ").slice(-3).join(" "))).toBe(true);
  });
  it("hard-splits text with no boundaries", () => {
    const chunks = chunkText("x".repeat(3200), { maxChars: 1000, overlapChars: 0 });
    expect(chunks.every((c) => c.length <= 1000)).toBe(true);
    expect(chunks.join("").length).toBe(3200);
  });
});

describe("toFtsQuery", () => {
  it("quotes terms and drops stopwords", () => {
    expect(toFtsQuery("what is the RFC-9110 spec?")).toBe('"RFC-9110" OR "spec"');
  });
  it("keeps phrases", () => {
    expect(toFtsQuery('"reciprocal rank" fusion')).toBe('"reciprocal rank" OR "fusion"');
  });
  it("neutralizes FTS syntax", () => {
    const q = toFtsQuery('foo* AND (bar OR "baz') ?? "";
    expect(q).not.toMatch(/\*|\(|\)/);
  });
  it("returns null for empty input", () => {
    expect(toFtsQuery("  ?? ")).toBeNull();
  });
});

describe("reciprocalRankFusion", () => {
  it("rewards items found by both lists", () => {
    const r = reciprocalRankFusion([{ ids: ["a", "b", "c"] }, { ids: ["c", "d"] }]);
    expect(r[0].id).toBe("c");
    expect(r.find((x) => x.id === "c")!.ranks).toEqual([3, 1]);
  });
});

describe("htmlToText", () => {
  it("extracts title and readable text", () => {
    const { title, text } = htmlToText(
      "<html><head><title>My &amp; Page</title><style>x{}</style></head><body><nav>menu</nav><h1>Head</h1><p>One&nbsp;two</p><script>bad()</script><ul><li>a</li><li>b</li></ul></body></html>",
    );
    expect(title).toBe("My & Page");
    expect(text).toContain("# Head");
    expect(text).toContain("One two");
    expect(text).toContain("- a");
    expect(text).not.toContain("bad()");
    expect(text).not.toContain("menu");
  });
});

describe("embeddings", () => {
  it("parses both response shapes", () => {
    expect(parseEmbeddings({ data: [[1, 2]] }, 1)).toEqual([[1, 2]]);
    expect(parseEmbeddings({ data: [{ embedding: [3] }] }, 1)).toEqual([[3]]);
    expect(() => parseEmbeddings({ data: [] }, 1)).toThrow();
  });
  it("uses the right input field per model", () => {
    expect(embedInput("@cf/google/embeddinggemma-2", ["a"])).toEqual({ input: ["a"] });
    expect(embedInput("@cf/baai/bge-base-en-v1.5", ["a"])).toEqual({ text: ["a"] });
  });
});
