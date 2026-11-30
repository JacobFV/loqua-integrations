import { describe, expect, it } from "vitest";
import {
  detectLocalized, localizedCoverage, mergeLocalized, pickLocalized, translateTree,
} from "../src/core/index.js";
import { fakeTranslator } from "./helpers/fake-translator.js";

const lo = { sourceLocale: "en", locales: ["en", "es", "fr"] };
const ia = (lang: string, value: unknown, key = lang) => ({ _key: key, _type: "internationalizedArrayStringValue", language: lang, value });

const pt = [{ _type: "block", _key: "b", style: "normal", markDefs: [], children: [{ _type: "span", _key: "s", text: "Hi ", marks: [] }, { _type: "span", _key: "t", text: "there", marks: ["strong"] }] }];

const doc = () => ({
  _id: "p1",
  _type: "page",
  slugTitle: "not localized",
  title: { en: "Hello", es: "Hola" },
  subtitle: { en: "Sub" },
  headline: [ia("en", "Headline", "k1"), ia("fr", "Titre", "k2")],
  content: { en: pt },
  blocks: [
    { _key: "a", _type: "hero", heading: { en: "Hero" }, other: "plain" },
    { _key: "b", _type: "hero", heading: { en: "Hero 2", es: "Héroe 2" } },
    { _key: "c", _type: "plain", text: "x" },
  ],
});

describe("detectLocalized", () => {
  it("detects internationalizedArray and object style", () => {
    expect(detectLocalized(doc().headline, lo)).toBe("array");
    expect(detectLocalized(doc().title, lo)).toBe("object");
    expect(detectLocalized({ en: "x", other: "y" }, lo)).toBeNull();
    expect(detectLocalized({ es: "only target" }, lo)).toBeNull();
    expect(detectLocalized([{ _type: "block" }], lo)).toBeNull();
    expect(detectLocalized("str", lo)).toBeNull();
  });
});

describe("pickLocalized / mergeLocalized", () => {
  it("projects source values, keeping keyed arrays, dropping the rest", () => {
    const p = pickLocalized(doc(), lo)!;
    expect(p).toEqual({
      title: "Hello",
      subtitle: "Sub",
      headline: "Headline",
      content: pt,
      blocks: [{ heading: "Hero", _key: "a" }, { heading: "Hero 2", _key: "b" }, null],
    });
  });
  it("omits leaves already translated when missingIn is set", () => {
    const p = pickLocalized(doc(), { ...lo, missingIn: "es" })!;
    expect(Object.keys(p).sort()).toEqual(["blocks", "content", "headline", "subtitle"]);
    expect((p.blocks as any[])[1]).toBeNull();
  });
  it("returns undefined when nothing is localized", () => {
    expect(pickLocalized({ _type: "x", title: "plain" }, lo)).toBeUndefined();
  });
  it("merges translations into object-style and array-style fields", async () => {
    const d = doc();
    const pick = pickLocalized(d, { ...lo, missingIn: "es" })!;
    const { doc: tr } = await translateTree(pick, { translator: fakeTranslator(), targetLocale: "es", typeName: "page" });
    const { doc: m0, written } = mergeLocalized(d, tr, "es", lo);
    const merged: any = m0;
    expect(written).toBe(4);
    expect(merged.title).toEqual({ en: "Hello", es: "Hola" }); // existing untouched
    expect(merged.subtitle).toEqual({ en: "Sub", es: "[es] Sub" });
    expect(merged.headline.at(-1)).toEqual({ _key: "es", _type: "internationalizedArrayStringValue", language: "es", value: "[es] Headline" });
    expect(merged.headline).toHaveLength(3);
    expect(merged.content.es[0].children.map((c: any) => [c.text, c.marks])).toEqual([["[es]Hi ", []], ["[es]there", ["strong"]]]);
    expect(merged.blocks[0].heading).toEqual({ en: "Hero", es: "[es] Hero" });
    expect(merged.blocks[0].other).toBe("plain");
    expect(merged.blocks[1].heading).toEqual({ en: "Hero 2", es: "Héroe 2" });
    expect(merged.blocks[2]).toEqual(d.blocks[2]);
    expect(d.subtitle).toEqual({ en: "Sub" }); // input untouched
  });
  it("overwrite replaces existing values", async () => {
    const d = doc();
    const pick = pickLocalized(d, lo)!;
    const { doc: tr } = await translateTree(pick, { translator: fakeTranslator(), targetLocale: "es", typeName: "page" });
    const { doc: m0 } = mergeLocalized(d, tr, "es", { ...lo, overwrite: true });
    const merged: any = m0;
    expect(merged.title.es).toBe("[es] Hello");
    expect(merged.blocks[1].heading.es).toBe("[es] Hero 2");
  });
  it("without overwrite, filled slots are kept even if translation is supplied", () => {
    const { doc: m0, written } = mergeLocalized(doc(), { title: "X" }, "es", lo);
    const merged: any = m0;
    expect(written).toBe(0);
    expect(merged.title.es).toBe("Hola");
  });
  it("uses the old internationalizedArray style (_key = language, no language field)", () => {
    const d = { _type: "x", t: [{ _key: "en", _type: "internationalizedArrayStringValue", value: "A" }] };
    const { doc: m } = mergeLocalized(d, { t: "B" }, "es", lo);
    expect(m.t[1]).toEqual({ _key: "es", _type: "internationalizedArrayStringValue", value: "B" });
  });
  it("honours generic-translation translate:false from the schema while picking", () => {
    const schema = {
      get: (n: string) =>
        n === "page"
          ? { name: "page", type: "document", fields: [
              { name: "title", type: "object", fields: [], options: { genericTranslation: { translate: false } } },
              { name: "subtitle", type: "object", fields: [] },
            ] }
          : undefined,
    };
    const p = pickLocalized({ _type: "page", title: { en: "A" }, subtitle: { en: "B" } }, { ...lo, schema });
    expect(p).toEqual({ subtitle: "B" });
  });
  it("reports coverage per locale", () => {
    expect(localizedCoverage(doc(), lo)).toEqual({ es: { total: 6, done: 2 }, fr: { total: 6, done: 1 } });
  });
});
