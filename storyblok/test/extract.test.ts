import { describe, expect, it } from "vitest";
import { extractFields, i18nKey } from "../src/index.js";
import { components, pageContent } from "./helpers.js";

describe("extractFields", () => {
  it("extracts only translatable text-like fields, recursing into bloks", () => {
    const fields = extractFields(pageContent(), components);
    expect(fields.map((f) => `${f.component}.${f.key}`).sort()).toEqual([
      "page.body", "page.body_md", "page.intro", "page.title",
      "teaser.body", "teaser.headline", "teaser.headline", "teaser.headline",
    ]);
  });

  it("skips assets, links, options, numbers, booleans and non-translatable fields", () => {
    const keys = extractFields(pageContent(), components).map((f) => f.key);
    for (const k of ["hero", "cta_link", "kind", "tags", "count", "flag", "internal_name", "note"]) expect(keys).not.toContain(k);
  });

  it("translatableOnly:false includes unflagged text fields", () => {
    const keys = extractFields(pageContent(), components, { translatableOnly: false }).map((f) => f.key);
    expect(keys).toContain("internal_name");
    expect(keys).toContain("note");
  });

  it("escapes ICU in plain fields and returns plain text on rebuild", () => {
    const f = extractFields(pageContent(), components).find((x) => x.key === "intro")!;
    expect(f.segments[0]).toMatchObject({ source: "It's a '{'fine'}' day", dataFormat: "ICU", context: "storyblok:page.intro" });
    expect(f.rebuild(["Hoy es un dia genial"], () => {})).toBe("Hoy es un dia genial");
    expect(f.rebuild(["Es un '{'buen'}' dia"], () => {})).toBe("Es un {buen} dia");
  });

  it("refuses plain translations that smuggle in markup", () => {
    const f = extractFields(pageContent(), components).find((x) => x.key === "title")!;
    const w: string[] = [];
    expect(f.rebuild(["<0>Hola</0>"], (m) => w.push(m))).toBeUndefined();
    expect(f.rebuild([undefined], (m) => w.push(m))).toBeUndefined();
    expect(w).toHaveLength(2);
  });

  it("splits markdown into STRING paragraphs, skipping code fences", () => {
    const f = extractFields(pageContent(), components).find((x) => x.key === "body_md")!;
    expect(f.segments.map((s) => s.source)).toEqual(["# Title", "Some *markdown* text.", "Last paragraph."]);
    expect(f.segments.every((s) => s.dataFormat === "STRING")).toBe(true);
    expect(f.rebuild(["# Titulo", "Algo *markdown*.", "Ultimo."], () => {})).toBe(
      "# Titulo\n\nAlgo *markdown*.\n\n```js\nconst a = 1;\n```\n\nUltimo.",
    );
  });

  it("ignores empty values, non-richtext objects in richtext fields, and existing i18n keys", () => {
    const c = pageContent();
    c.title = "  ";
    c.intro = 5;
    c.body = { foo: 1 };
    c[i18nKey("title", "es")] = "Hola";
    const keys = extractFields(c, components).map((f) => `${f.component}.${f.key}`);
    expect(keys).not.toContain("page.title");
    expect(keys).not.toContain("page.intro");
    expect(keys).not.toContain("page.body");
  });
});
