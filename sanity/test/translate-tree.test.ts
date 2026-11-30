import { describe, expect, it } from "vitest";
import { genericTranslationTranslator, translateTree, type TranslateInput } from "../src/core/index.js";
import { articleDoc, schema } from "./helpers/fixtures.js";
import { fakeTranslator } from "./helpers/fake-translator.js";

describe("translateTree", () => {
  it("translates a whole document with a fake translator", async () => {
    const r = await translateTree(articleDoc(), { translator: fakeTranslator(), targetLocale: "es", schema });
    expect(r.warnings).toEqual([]);
    expect(r.doc.title).toBe("[es] Hello world");
    expect(r.doc.slug).toEqual(articleDoc().slug);
    expect(r.doc.internalNote).toBe("Do not translate me");
    expect(r.doc.body[1].children[0].text).toBe("[es]Read the ");
    expect(r.doc.body[1].children[1]).toMatchObject({ text: "[es]docs", marks: ["lnk1"] });
  });
  it("round-trips with marks reordered by the translator", async () => {
    const r = await translateTree(articleDoc(), { translator: fakeTranslator({ reorder: true }), targetLocale: "es", schema });
    const kids = r.doc.body[1].children;
    // original order: docs(link), bold(strong), bold-italic; the fake swapped the first two top-level tag runs
    const marked = kids.filter((c: any) => c.marks?.length).map((c: any) => [c.text, [...c.marks].sort()]);
    expect(marked).toEqual([
      ["[es]bold", ["strong"]],
      [" [es]then bold-italic", ["em", "strong"]],
      ["[es]docs", ["lnk1"]],
    ]);
    expect(r.doc.body[1].markDefs).toEqual(articleDoc().body[1].markDefs);
    expect(kids.some((c: any) => c._key === "m1")).toBe(true);
  });
  it("deduplicates identical messages and batches", async () => {
    const calls: TranslateInput[][] = [];
    const doc = { _type: "x", a: "Same", b: "Same", c: "Other" };
    await translateTree(doc, { translator: fakeTranslator({ calls }), targetLocale: "fr", batchSize: 2 });
    // contexts differ per field (a vs b), so nothing dedupes here
    expect(calls.flat()).toHaveLength(3);
    const calls2: TranslateInput[][] = [];
    await translateTree({ _type: "x", tags: ["Same", "Same", "Other"] }, { translator: fakeTranslator({ calls: calls2 }), targetLocale: "fr" });
    expect(calls2.flat().map((i) => i.source)).toEqual(["Same", "Other"]);
  });
  it("reports progress", async () => {
    const seen: number[][] = [];
    await translateTree({ _type: "x", a: "One", b: "Two", c: "Three" }, {
      translator: fakeTranslator(), targetLocale: "fr", batchSize: 2, onProgress: (d, t) => seen.push([d, t]),
    });
    expect(seen).toEqual([[2, 3], [3, 3]]);
  });
  it("keeps the source and warns when the translator fails", async () => {
    const r = await translateTree({ _type: "x", a: "One", b: "Two" }, {
      translator: fakeTranslator({ fail: (i) => i.source === "Two" }), targetLocale: "fr",
    });
    expect(r.doc).toMatchObject({ a: "[fr] One", b: "Two" });
    expect(r.warnings).toEqual([{ unitId: "b", message: "boom" }]);
  });
  it("rejects tag-incompatible translations of blocks", async () => {
    const doc = { _type: "x", body: [{ _type: "block", _key: "b", markDefs: [], children: [{ _type: "span", text: "a", marks: [] }, { _type: "span", text: "b", marks: ["strong"] }] }] };
    const r = await translateTree(doc, {
      targetLocale: "fr",
      translator: async () => [{ translation: "a b (tags lost)" }],
    });
    expect((r.doc as any).body[0].children.map((c: any) => c.text)).toEqual(["a", "b"]);
    expect(r.warnings[0]!.message).toMatch(/Missing tag <0>/);
  });
  it("throws in strict mode", async () => {
    await expect(
      translateTree({ _type: "x", a: "One" }, { translator: fakeTranslator({ fail: () => true }), targetLocale: "fr", strict: true }),
    ).rejects.toThrow(/boom/);
  });
  it("makes no translator call for a document without text", async () => {
    const calls: TranslateInput[][] = [];
    const r = await translateTree({ _type: "x", n: 1 }, { translator: fakeTranslator({ calls }), targetLocale: "fr" });
    expect(calls).toEqual([]);
    expect(r.units).toEqual([]);
  });
});

describe("genericTranslationTranslator", () => {
  it("maps translateMany results and forwards context/dataFormat", async () => {
    const seen: any[] = [];
    const t = genericTranslationTranslator({
      translateMany: async (reqs, loc) => {
        seen.push([reqs, loc]);
        return reqs.map((r, i) => (i === 1 ? { hash: "h", success: false, cached: false, error: "nope" } : { hash: "h", success: true, cached: false, translation: "T:" + r.source }));
      },
    });
    const out = await t([{ source: "a", context: "c", dataFormat: "STRING" }, { source: "b" }], "de");
    expect(out).toEqual([{ translation: "T:a" }, { error: "nope" }]);
    expect(seen[0]).toEqual([[{ source: "a", context: "c", dataFormat: "STRING" }, { source: "b", dataFormat: "ICU" }], "de"]);
  });
});
