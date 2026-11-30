import { describe, expect, it } from "vitest";
import { getTranslationStatus, translateDocument } from "../src/server.js";
import { FakeClient } from "./helpers/fake-client.js";
import { articleDoc, schema } from "./helpers/fixtures.js";
import { fakeTranslator } from "./helpers/fake-translator.js";

const base = { sourceLocale: "en", translator: fakeTranslator(), schema };

describe("translateDocument: document model", () => {
  it("creates draft siblings with a language field and a translation.metadata document", async () => {
    const c = new FakeClient([articleDoc()]);
    const r = await translateDocument(c, "article-1", { ...base, locales: ["es", "fr", "en"] });
    expect(r.results.map((x) => [x.locale, x.status])).toEqual([["es", "created"], ["fr", "created"]]);
    const es = c.docs.get("drafts.article-1__i18n_es");
    expect(es).toMatchObject({ _type: "article", language: "es", title: "[es] Hello world", slug: articleDoc().slug });
    expect(c.docs.has("article-1__i18n_es")).toBe(false);
    const meta = c.docs.get("translation.metadata.article-1");
    expect(meta).toMatchObject({ _type: "translation.metadata", schemaTypes: ["article"] });
    expect(meta.translations.map((t: any) => [t.language, t.value._ref, t._type])).toEqual([
      ["en", "article-1", "internationalizedArrayReferenceValue"],
      ["es", "article-1__i18n_es", "internationalizedArrayReferenceValue"],
      ["fr", "article-1__i18n_fr", "internationalizedArrayReferenceValue"],
    ]);
    expect(meta.translations[1].value).toMatchObject({ _type: "reference", _weak: true, _strengthenOnPublish: { type: "article" } });
    expect(c.commits).toHaveLength(1); // one atomic transaction
  });

  it("skips existing translations unless overwrite is set", async () => {
    const c = new FakeClient([articleDoc()]);
    await translateDocument(c, "article-1", { ...base, locales: ["es"] });
    const again = await translateDocument(c, "article-1", { ...base, locales: ["es"] });
    expect(again.results[0]!.status).toBe("skipped");
    expect(c.commits).toHaveLength(1);
    const over = await translateDocument(c, "article-1", { ...base, locales: ["es"], existing: "overwrite", translator: fakeTranslator() });
    expect(over.results[0]!.status).toBe("updated");
    expect(c.commits).toHaveLength(2);
  });

  it("uses the draft when it exists, the published doc with publishedOnly", async () => {
    const draft = { ...articleDoc(), _id: "drafts.article-1", title: "Draft title" };
    const c = new FakeClient([articleDoc(), draft]);
    await translateDocument(c, "article-1", { ...base, locales: ["es"] });
    expect(c.docs.get("drafts.article-1__i18n_es").title).toBe("[es] Draft title");
    await translateDocument(c, "drafts.article-1", { ...base, locales: ["fr"], publishedOnly: true });
    expect(c.docs.get("drafts.article-1__i18n_fr").title).toBe("[fr] Hello world");
  });

  it("publishes directly and removes a stale draft when publish is true", async () => {
    const c = new FakeClient([articleDoc(), { ...articleDoc(), _id: "drafts.article-1__i18n_es", title: "old draft", language: "es" }]);
    await translateDocument(c, "article-1", { ...base, locales: ["es"], publish: true, existing: "overwrite" });
    expect(c.docs.get("article-1__i18n_es").title).toBe("[es] Hello world");
    expect(c.docs.has("drafts.article-1__i18n_es")).toBe(false);
  });

  it("sibling layout writes no metadata and honours a custom language field", async () => {
    const c = new FakeClient([{ ...articleDoc(), lang: "en" }]);
    await translateDocument(c, "article-1", { ...base, locales: ["es"], layout: "sibling", languageField: "lang" });
    expect([...c.docs.keys()].some((k) => k.startsWith("translation.metadata"))).toBe(false);
    expect(c.docs.get("drafts.article-1__i18n_es").lang).toBe("es");
  });

  it("reuses translated documents already linked in an existing metadata document", async () => {
    const meta = {
      _id: "translation.metadata.abc", _type: "translation.metadata", schemaTypes: ["article"],
      translations: [
        { _key: "k1", _type: "internationalizedArrayReferenceValue", language: "en", value: { _type: "reference", _ref: "article-1", _weak: true } },
        { _key: "k2", _type: "internationalizedArrayReferenceValue", language: "es", value: { _type: "reference", _ref: "uuid-es", _weak: true } },
      ],
    };
    const c = new FakeClient([articleDoc(), meta, { ...articleDoc(), _id: "uuid-es", language: "es", title: "Hola" }]);
    const r = await translateDocument(c, "article-1", { ...base, locales: ["es", "de"] });
    expect(r.results.map((x) => [x.locale, x.status])).toEqual([["es", "skipped"], ["de", "created"]]);
    expect(c.docs.get("translation.metadata.abc").translations.map((t: any) => t.language)).toEqual(["en", "es", "de"]);
    expect(c.docs.get("translation.metadata.abc").translations[0]._key).toBe("k1");
  });

  it("isolates per-locale failures", async () => {
    const c = new FakeClient([articleDoc()]);
    const good = fakeTranslator();
    const r = await translateDocument(c, "article-1", {
      ...base,
      locales: ["es", "fr"],
      translator: async (i, l) => {
        if (l === "fr") throw new Error("rate limited");
        return good(i, l);
      },
    });
    expect(r.results.map((x) => [x.locale, x.status, x.error])).toEqual([["es", "created", undefined], ["fr", "failed", "rate limited"]]);
    expect(c.docs.has("drafts.article-1__i18n_es")).toBe(true);
    expect(c.docs.has("drafts.article-1__i18n_fr")).toBe(false);
    expect(c.docs.get("translation.metadata.article-1").translations.map((t: any) => t.language)).toEqual(["en", "es"]);
  });

  it("dryRun writes nothing but reports unit counts", async () => {
    const c = new FakeClient([articleDoc()]);
    const r = await translateDocument(c, "article-1", { ...base, locales: ["es"], dryRun: true });
    expect(c.commits).toEqual([]);
    expect(r.results[0]!.units).toBe(16);
  });

  it("fails clearly for a missing document or missing translator", async () => {
    const c = new FakeClient([]);
    await expect(translateDocument(c, "nope", { ...base, locales: ["es"] })).rejects.toThrow(/not found/);
    await expect(translateDocument(new FakeClient([articleDoc()]), "article-1", { locales: ["es"] })).rejects.toThrow(/translator/);
  });

  it("accepts a Generic Translation-like client", async () => {
    const c = new FakeClient([{ _id: "a", _type: "x", title: "Hello" }]);
    await translateDocument(c, "a", {
      locales: ["es"], layout: "sibling",
      genericTranslation: { translateMany: async (reqs) => reqs.map((r) => ({ hash: "h", success: true, cached: false, translation: "ES " + r.source })) },
    });
    expect(c.docs.get("drafts.a__i18n_es").title).toBe("ES Hello");
  });
});

describe("translateDocument: field model", () => {
  const ia = (lang: string, value: unknown) => ({ _key: lang, _type: "internationalizedArrayStringValue", language: lang, value });
  const page = (id = "page-1") => ({
    _id: id, _type: "page", _rev: "pr", slug: { _type: "slug", current: "x" },
    title: { en: "Hello", es: "Hola" },
    tagline: [ia("en", "Tagline")],
    plain: "Not localized",
  });

  it("patches the draft with translated fields only", async () => {
    const c = new FakeClient([page(), { ...page("drafts.page-1"), _rev: "dr" }]);
    const r = await translateDocument(c, "page-1", { ...base, model: "field", locales: ["es", "fr"], schema: undefined });
    expect(r.results.map((x) => [x.locale, x.status])).toEqual([["es", "updated"], ["fr", "updated"]]);
    const d = c.docs.get("drafts.page-1");
    expect(d.title).toEqual({ en: "Hello", es: "Hola", fr: "[fr] Hello" });
    expect(d.tagline.map((i: any) => i.language)).toEqual(["en", "es", "fr"]);
    expect(d.plain).toBe("Not localized");
    expect(c.commits).toHaveLength(1);
    expect(c.commits[0]![0]![2].ifRevisionID).toBe("dr");
    expect(c.docs.get("page-1").title).toEqual({ en: "Hello", es: "Hola" }); // published untouched
  });

  it("creates the draft from the published document when only that exists", async () => {
    const c = new FakeClient([page()]);
    await translateDocument(c, "page-1", { ...base, model: "field", locales: ["fr"], schema: undefined });
    expect(c.docs.get("drafts.page-1").title.fr).toBe("[fr] Hello");
    expect(c.docs.get("drafts.page-1")._id).toBe("drafts.page-1");
  });

  it("writes the published document with publish: true", async () => {
    const c = new FakeClient([page()]);
    await translateDocument(c, "page-1", { ...base, model: "field", locales: ["fr"], publish: true, schema: undefined });
    expect(c.docs.get("page-1").title.fr).toBe("[fr] Hello");
    expect(c.docs.has("drafts.page-1")).toBe(false);
  });

  it("skips locales that are already complete and overwrites on request", async () => {
    const c = new FakeClient([{ ...page(), tagline: [ia("en", "T"), ia("es", "Te")] }]);
    const r = await translateDocument(c, "page-1", { ...base, model: "field", locales: ["es"], schema: undefined });
    expect(r.results[0]!.status).toBe("skipped");
    expect(c.commits).toEqual([]);
    const r2 = await translateDocument(c, "page-1", { ...base, model: "field", locales: ["es"], existing: "overwrite", schema: undefined });
    expect(r2.results[0]!.status).toBe("updated");
    expect(c.docs.get("drafts.page-1").title.es).toBe("[es] Hello");
  });

  it("surfaces a concurrent edit instead of clobbering it", async () => {
    const c = new FakeClient([{ ...page("drafts.page-1"), _rev: "dr" }]);
    const slow = fakeTranslator();
    await expect(
      translateDocument(c, "page-1", {
        ...base, model: "field", locales: ["fr"], schema: undefined,
        translator: async (i, l) => {
          c.docs.get("drafts.page-1")._rev = "changed-meanwhile";
          return slow(i, l);
        },
      }),
    ).rejects.toThrow(/revision/);
  });
});

describe("getTranslationStatus", () => {
  it("reports missing / draft / published / outdated for the document model", async () => {
    const src = { ...articleDoc(), _updatedAt: "2024-03-01T00:00:00Z" };
    const c = new FakeClient([
      src,
      { ...articleDoc(), _id: "drafts.article-1__i18n_es", _updatedAt: "2024-03-02T00:00:00Z" },
      { ...articleDoc(), _id: "article-1__i18n_fr", _updatedAt: "2024-01-02T00:00:00Z" },
    ]);
    const s = await getTranslationStatus(c, "article-1", { locales: ["en", "es", "fr", "de"], layout: "sibling" });
    expect(s).toEqual([
      { locale: "es", state: "draft", documentId: "drafts.article-1__i18n_es", updatedAt: "2024-03-02T00:00:00Z", outdated: false },
      { locale: "fr", state: "published", documentId: "article-1__i18n_fr", updatedAt: "2024-01-02T00:00:00Z", outdated: true },
      { locale: "de", state: "missing" },
    ]);
  });
  it("reports coverage for the field model", async () => {
    const c = new FakeClient([{ _id: "p", _type: "page", a: { en: "A", es: "a" }, b: { en: "B" } }]);
    const s = await getTranslationStatus(c, "p", { locales: ["en", "es", "fr"], model: "field" });
    expect(s).toEqual([
      { locale: "es", state: "partial", done: 1, total: 2 },
      { locale: "fr", state: "missing", done: 0, total: 2 },
    ]);
  });
});
