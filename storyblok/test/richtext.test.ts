import { describe, expect, it } from "vitest";
import { collectBlocks, decodeInline, encodeInline, extractFields, rebuildRichtext, type RichNode } from "../src/index.js";
import { components, pageContent, richDoc, upper } from "./helpers.js";

const paragraph = () => (richDoc().content as RichNode[])[1]!;

describe("richtext encoding", () => {
  it("encodes mark runs as numbered tags and atoms as self-closing", () => {
    const enc = encodeInline(paragraph().content!);
    expect(enc.message).toBe("Read the <0><1>docs</1></0> and <2>learn</2><3/>now '{'not a var'}' '<' 5");
    expect(enc.marks.get("1")!.type).toBe("link");
    expect(enc.atoms.get("3")!.type).toBe("hard_break");
  });

  it("merges adjacent text nodes sharing a mark into one tag", () => {
    const enc = encodeInline([
      { type: "text", text: "a", marks: [{ type: "bold" }] },
      { type: "text", text: "b", marks: [{ type: "bold" }, { type: "italic" }] },
      { type: "text", text: "c" },
    ]);
    expect(enc.message).toBe("<0>a<1>b</1></0>c");
  });

  it("round-trips identity", () => {
    const nodes = paragraph().content!;
    const enc = encodeInline(nodes);
    expect(decodeInline(enc.message, enc, enc.message)).toEqual(nodes);
  });

  it("round-trips with a translator that reorders the tag runs", () => {
    const nodes = paragraph().content!;
    const enc = encodeInline(nodes);
    const reordered = "<2>aprende</2> y lee la <0><1>documentacion</1></0><3/>ahora";
    const out = decodeInline(reordered, enc, enc.message);
    expect(out[0]).toEqual({ type: "text", text: "aprende", marks: [{ type: "italic" }] });
    expect(out[2]).toEqual({
      type: "text",
      text: "documentacion",
      marks: [{ type: "bold" }, { type: "link", attrs: { href: "https://example.com/docs", linktype: "url", target: "_blank" } }],
    });
    expect(out[3]).toEqual({ type: "hard_break" });
  });

  it("rejects translations that drop or invent tags", () => {
    const enc = encodeInline(paragraph().content!);
    expect(() => decodeInline("sin etiquetas", enc, enc.message)).toThrow(/Incompatible/);
    expect(() => decodeInline(enc.message + "<9>x</9>", enc, enc.message)).toThrow();
  });
});

describe("richtext documents", () => {
  it("collects prose blocks only (not code, empty paragraphs or list wrappers)", () => {
    const blocks = collectBlocks(richDoc() as RichNode);
    expect(blocks.map((b) => b.path.join("."))).toEqual(["0", "1", "2.0.0", "2.1.0"]);
  });

  it("rebuilds keeping keys, attrs, code blocks and embedded bloks", () => {
    const doc = richDoc() as RichNode;
    const blocks = collectBlocks(doc);
    const out = rebuildRichtext(doc, blocks, blocks.map((b) => upper(b.encoding.message)), () => {});
    const c = out.content!;
    expect(c[0]!.attrs).toEqual({ level: 2 });
    expect(c[0]!.content![0]!.text).toBe("WELCOME HOME");
    expect(c[1]!.content!.find((n) => n.marks?.some((m) => m.type === "link"))!.marks![1]!.attrs!.href).toBe("https://example.com/docs");
    expect(c[3]).toEqual(doc.content![3]);
    expect(c[5]).toBe(doc.content![5]);
    expect(doc.content![0]!.content![0]!.text).toBe("Welcome home"); // input untouched
  });

  it("keeps a source block (and warns) when its translation is unusable", () => {
    const doc = richDoc() as RichNode;
    const blocks = collectBlocks(doc);
    const warnings: string[] = [];
    const out = rebuildRichtext(doc, blocks, [undefined, "no tags at all", "ok", "ok"], (m) => warnings.push(m));
    expect(out.content![0]).toEqual(doc.content![0]);
    expect(out.content![1]).toEqual(doc.content![1]);
    expect(warnings).toHaveLength(2);
  });

  it("extracts embedded bloks inside richtext as separate fields", () => {
    const fields = extractFields(pageContent(), components);
    expect(fields.some((f) => f.component === "teaser" && f.key === "headline" && f.value === "Embedded headline")).toBe(true);
  });
});
