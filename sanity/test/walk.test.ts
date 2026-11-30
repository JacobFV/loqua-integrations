import { describe, expect, it } from "vitest";
import { applyTranslations, extractUnits, schemaFromTypes } from "../src/core/index.js";
import { articleDoc, schema } from "./helpers/fixtures.js";

const ids = (doc: any, opts: any = { schema }) => extractUnits(doc, opts).map((u) => u.id);

describe("extractUnits (schema-guided)", () => {
  const units = extractUnits(articleDoc(), { schema });
  const byId = Object.fromEntries(units.map((u) => [u.id, u]));

  it("extracts strings, text, arrays, nested objects, image alt, sections and blocks", () => {
    expect(units.map((u) => u.id)).toEqual([
      "title",
      "summary",
      "tags[0]",
      "tags[1]",
      "seo.metaTitle",
      "seo.metaDescription",
      "cover.alt",
      "cover.caption",
      'sections[_key=="s1"].heading',
      'sections[_key=="s2"].heading',
      'body[_key=="b1"]',
      'body[_key=="b2"].children[_key=="m1"].label',
      'body[_key=="b2"]',
      'body[_key=="c1"].text',
      'body[_key=="i1"].alt',
      'body[_key=="b3"]',
    ]);
  });
  it("skips slugs, references, urls, dates, numbers, lists, genericTranslation:false and empty blocks", () => {
    const all = ids(articleDoc());
    for (const bad of ["slug", "publishedAt", "author", "website", "views", "internalNote", "category", "language"]) {
      expect(all.some((i) => i === bad || i.startsWith(bad + "."))).toBe(false);
    }
    expect(all).not.toContain('sections[_key=="s1"].code');
    expect(all).not.toContain('body[_key=="c1"].tone');
    expect(all).not.toContain('body[_key=="b4"]');
  });
  it("uses STRING for plain strings and ICU for blocks, with a helpful context", () => {
    expect(byId["title"]).toMatchObject({ kind: "string", dataFormat: "STRING", source: "Hello world", context: "sanity article.title" });
    expect(byId["summary"]!.kind).toBe("text");
    const b = byId['body[_key=="b1"]']!;
    expect(b).toMatchObject({ kind: "block", dataFormat: "ICU", source: "Getting started" });
    expect(b.context).toContain("h2");
  });
  it("turns marks, links and inline objects into numbered tags", () => {
    expect(byId['body[_key=="b2"]']!.source).toBe(
      "Read the <0>docs</0> and <1>bold<2> then bold-italic</2></1><3/> '{'not a variable'}' done.",
    );
  });
  it("honours genericTranslation:false on a type (document level)", () => {
    const s = schemaFromTypes([{ name: "page", type: "document", options: { genericTranslation: { translate: false } }, fields: [{ name: "title", type: "string" }] }]);
    expect(extractUnits({ _type: "page", title: "Hi" }, { schema: s })).toEqual([]);
  });
  it("honours genericTranslation:false on an object field (whole subtree) and opt-in on list fields", () => {
    const s = schemaFromTypes([
      {
        name: "page", type: "document",
        fields: [
          { name: "legal", type: "object", options: { genericTranslation: { translate: false } }, fields: [{ name: "text", type: "string" }] },
          { name: "mood", type: "string", options: { list: ["Happy", "Sad"], genericTranslation: { translate: true } } },
        ],
      },
    ]);
    expect(ids({ _type: "page", legal: { text: "Terms" }, mood: "Happy" }, { schema: s })).toEqual(["mood"]);
  });
  it("honours skipFields and languageField", () => {
    expect(ids({ _type: "x", title: "Hi", other: "Yo", language: "english" }, { skipFields: ["other"] })).toEqual(["title"]);
  });
  it("works on compiled-schema-shaped types (type objects, fields with type objects)", () => {
    const stringT = { name: "string", type: null, jsonType: "string" };
    const objT = { name: "object", type: null, jsonType: "object" };
    const docT = { name: "document", type: null };
    const compiled = {
      name: "post", type: docT, jsonType: "object",
      fields: [
        { name: "title", type: { name: "string", type: stringT, jsonType: "string" } },
        { name: "meta", type: { name: "object", type: objT, fields: [{ name: "label", type: { name: "string", type: stringT } }] } },
        { name: "id", type: { name: "string", type: stringT, options: { genericTranslation: { translate: false } } } },
      ],
    };
    const s = { get: (n: string) => (n === "post" ? compiled : undefined) };
    expect(ids({ _type: "post", title: "A", meta: { label: "B" }, id: "C", extra: "D" }, { schema: s })).toEqual(["title", "meta.label"]);
  });
});

describe("extractUnits (no schema)", () => {
  it("falls back to conservative heuristics", () => {
    const doc = {
      _type: "thing",
      title: "A title",
      slug: { _type: "slug", current: "a-title" },
      href: "https://example.com",
      link: "https://example.com/x",
      when: "2024-01-01",
      mail: "a@b.co",
      count: 3,
      code: "1234",
      nested: [{ _key: "k", label: "Nested label", color: "red" }],
      img: { _type: "image", asset: { _type: "reference", _ref: "image-1" }, alt: "Alt" },
      body: [{ _type: "block", _key: "b", children: [{ _type: "span", _key: "s", text: "Hi", marks: [] }], markDefs: [] }],
    };
    expect(ids(doc, {})).toEqual(["title", 'nested[_key=="k"].label', "img.alt", 'body[_key=="b"]']);
  });
});

describe("applyTranslations", () => {
  const doc = articleDoc();
  const snapshot = JSON.stringify(doc);
  const tr: Record<string, string> = {
    title: "Hola mundo",
    "tags[1]": "beta-es",
    'body[_key=="b1"]': "Primeros pasos",
    'body[_key=="b2"]': "Lea la <0>documentación</0> y <1>negrita<2> luego negrita-cursiva</2></1><3/> fin.",
    'body[_key=="c1"].text': "¡Atención!",
    'body[_key=="b2"].children[_key=="m1"].label': "Ada (es)",
  };
  const out = applyTranslations(doc, tr, { schema });

  it("does not mutate the input", () => expect(JSON.stringify(doc)).toBe(snapshot));
  it("replaces translated units and leaves others", () => {
    expect(out.title).toBe("Hola mundo");
    expect(out.summary).toBe(doc.summary);
    expect(out.tags).toEqual(["alpha", "beta-es"]);
    expect(out.body[2].text).toBe("¡Atención!");
    expect(out.body[2].tone).toBe("info");
  });
  it("preserves system fields, slugs, references, assets, numbers and key order", () => {
    expect(out._id).toBe("article-1");
    expect(out.slug).toEqual(doc.slug);
    expect(out.author).toEqual(doc.author);
    expect(out.cover.asset).toEqual(doc.cover.asset);
    expect(out.views).toBe(12);
    expect(Object.keys(out)).toEqual(Object.keys(doc));
  });
  it("rebuilds Portable Text with keys, markDefs, inline objects", () => {
    const b2 = out.body[1];
    expect(b2._key).toBe("b2");
    expect(b2.markDefs).toEqual(doc.body[1].markDefs);
    const kids = b2.children;
    expect(kids.map((c: any) => c.text ?? c.label)).toEqual(["Lea la ", "documentación", " y ", "negrita", " luego negrita-cursiva", "Ada (es)", " fin."]);
    expect(kids[1].marks).toEqual(["lnk1"]);
    expect(kids[4].marks.sort()).toEqual(["em", "strong"]);
    expect(kids[5]).toMatchObject({ _type: "mention", _key: "m1" });
    expect(kids[0]._key).toBe("b2s0");
  });
  it("round-trips an identity translation", () => {
    const units = extractUnits(doc, { schema });
    const identity = Object.fromEntries(units.map((u) => [u.id, u.source]));
    const back = applyTranslations(doc, identity, { schema });
    const norm = (d: any) => JSON.parse(JSON.stringify(d, (k, v) => (k === "marks" && Array.isArray(v) ? [...v].sort() : v)));
    // plain STRING units come back verbatim; blocks compare with sorted marks
    expect(norm(back)).toEqual(norm(doc));
  });
});
