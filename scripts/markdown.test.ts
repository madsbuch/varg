/** Mímir's Markdown, read into blocks the chat renders as elements. */
import { describe, expect, test } from "bun:test";
import { parseInline, parseMarkdown } from "../src/lib/markdown";

// Spec: counsel.CHT-7
describe("markdown", () => {
  test("the blocks a model writes", () => {
    const blocks = parseMarkdown(
      [
        "## Today",
        "",
        "Legs are **fresh**.",
        "",
        "- Back squat 5 × 5",
        "- Lunges",
        "",
        "1. Warm up",
        "2. Work",
        "",
        "| Day | Workout |",
        "| --- | --- |",
        "| Mon | Murph |",
        "",
        "```",
        "a | b",
        "```",
        "> rest well",
        "---",
      ].join("\n"),
    );
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "paragraph", "list", "list", "table", "code", "quote", "rule"]);
    const table = blocks[4];
    expect(table?.kind === "table" ? table.rows.length : 0).toBe(1);
    const ordered = blocks[3];
    expect(ordered?.kind === "list" && ordered.ordered).toBe(true);
    const code = blocks[5];
    expect(code?.kind === "code" ? code.text : "").toBe("a | b");
  });

  test("inline marks, and markers that are only text", () => {
    expect(parseInline("**5 × 5** at *80 %* with `RPE 8`")).toEqual([
      { kind: "strong", children: [{ kind: "text", text: "5 × 5" }] },
      { kind: "text", text: " at " },
      { kind: "em", children: [{ kind: "text", text: "80 %" }] },
      { kind: "text", text: " with " },
      { kind: "code", text: "RPE 8" },
    ]);
    expect(parseInline("tpl_varg_18 and 3 * 4")).toEqual([{ kind: "text", text: "tpl_varg_18 and 3 * 4" }]);
    expect(parseInline("[the docs](https://example.com)")).toEqual([{ kind: "text", text: "the docs" }]);
  });

  test("markup never becomes HTML: it is text", () => {
    expect(parseMarkdown("<script>alert(1)</script>")).toEqual([
      { kind: "paragraph", children: [{ kind: "text", text: "<script>alert(1)</script>" }] },
    ]);
  });
});
