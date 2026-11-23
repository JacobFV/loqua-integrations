import { describe, expect, it } from "vitest";
import { buildMessage, extractChunks, piecesFromTranslation, planEdit, type Elem } from "../src/index.js";
import { buildDocRequests } from "../src/docs.js";

const bold = { bold: true };

describe("text chunks", () => {
  it("excludes the paragraph newline and splits on barriers; indices are UTF-16", () => {
    const elems: Elem[] = [
      { start: 1, end: 8, text: "Hi \u{1F600}ab", style: {} }, // 3 + 2 + 2 = 7 units
      { start: 8, end: 9 }, // inline element
      { start: 9, end: 15, text: "tail\n", style: bold }, // 5 chars -> end 14? keep consistent below
    ];
    elems[2]!.end = 14;
    const chunks = extractChunks(elems, { barriers: true });
    expect(chunks.map((c) => [c.start, c.end, c.text])).toEqual([
      [1, 8, "Hi \u{1F600}ab"],
      [9, 13, "tail"],
    ]);
    expect(chunks[0]!.end - chunks[0]!.start).toBe(chunks[0]!.text.length);
  });

  it("merges adjacent equal-style runs and picks the dominant style as plain text", () => {
    const [c] = extractChunks(
      [
        { start: 0, end: 3, text: "abc", style: bold },
        { start: 3, end: 6, text: "def", style: bold },
        { start: 6, end: 8, text: "gh", style: {} },
      ],
      { barriers: true },
    );
    expect(c!.runs.length).toBe(2);
    expect(buildMessage(c!).message).toBe("abcdef<0>gh</0>");
  });

  it("escapes ICU syntax in source text and unescapes it again", () => {
    const [c] = extractChunks([{ start: 0, end: 13, text: "a {b} <c> 'd'", style: {} }], { barriers: true });
    const built = buildMessage(c!);
    expect(built.message).toBe("a '{'b'}' '<'c> 'd''");
    const pieces = piecesFromTranslation(built, built.message)!;
    expect(pieces).toEqual([{ text: "a {b} <c> 'd'", style: {} }]);
  });

  it("rejects translations that lose or invent tags", () => {
    const [c] = extractChunks([{ start: 0, end: 4, text: "x", style: {} }, { start: 1, end: 3, text: "yy", style: bold }], { barriers: true });
    const built = buildMessage(c!);
    expect(piecesFromTranslation(built, "x yy")).toBeNull();
    expect(piecesFromTranslation(built, "x <0>yy</0> <1>z</1>")).toBeNull();
    expect(piecesFromTranslation(built, "<0>yy</0> x")).toHaveLength(2);
    expect(piecesFromTranslation(built, "x <0>yy {n}</0>")).toBeNull();
  });

  it("converts newlines in a translation to soft line breaks so paragraph structure cannot change", () => {
    const [c] = extractChunks([{ start: 0, end: 2, text: "ab", style: {} }], { barriers: true });
    expect(piecesFromTranslation(buildMessage(c!), "a\nb")![0]!.text).toBe("a\u000bb");
  });

  it("planEdit styles are contiguous absolute ranges over the inserted text", () => {
    const [c] = extractChunks([{ start: 10, end: 13, text: "abc", style: {} }], { barriers: true });
    const edit = planEdit(c!, [{ text: "x\u{1F600}", style: {} }, { text: "yz", style: bold }]);
    expect(edit).toMatchObject({ start: 10, end: 13, insert: "x\u{1F600}yz" });
    expect(edit.styles.map((s) => [s.start, s.end])).toEqual([[10, 13], [13, 15]]);
  });

  it("Docs request order: segments grouped, strictly descending start within each, delete before insert before style", () => {
    const mk = (start: number, end: number) => ({ start, end, insert: "n", styles: [{ start, end: start + 1, style: {} }] });
    const reqs = buildDocRequests([
      { ctx: {}, edit: mk(5, 8) },
      { ctx: { segmentId: "h" }, edit: mk(1, 2) },
      { ctx: {}, edit: mk(20, 30) },
      { ctx: {}, edit: mk(12, 12) },
    ]);
    const kinds = reqs.map((r) => Object.keys(r)[0]);
    expect(kinds).toEqual([
      "deleteContentRange", "insertText", "updateTextStyle", // 20
      "insertText", "updateTextStyle", // 12 (nothing to delete)
      "deleteContentRange", "insertText", "updateTextStyle", // 5
      "deleteContentRange", "insertText", "updateTextStyle", // header 1 (segment "h" sorts after "")
    ]);
    const starts = reqs.filter((r) => "insertText" in r).map((r) => (r as { insertText: { location: { index: number; segmentId?: string } } }).insertText.location);
    expect(starts).toEqual([{ index: 20 }, { index: 12 }, { index: 5 }, { segmentId: "h", index: 1 }]);
  });
});
