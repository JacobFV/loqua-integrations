import { describe, expect, it } from "vitest";
import { StoryblokClient, translateSpace, translateStory, type Segment } from "../src/index.js";
import { components, fakeStoryblok, fakeTranslator, pageContent, sourceStory } from "./helpers.js";

const mk = (fake: ReturnType<typeof fakeStoryblok>) =>
  new StoryblokClient({ spaceId: 42, token: "t", fetch: fake.fetch, requestsPerSecond: 10_000, sleep: async () => {} });

describe("translateStory: field mode", () => {
  it("writes field__i18n__<lang> keys next to the originals, for every locale in one PUT", async () => {
    const fake = fakeStoryblok([sourceStory()]);
    const tr = fakeTranslator();
    const res = await translateStory({ client: mk(fake), translator: tr, story: 1, locales: ["es", "fr"] });
    expect(res.locales.map((l) => l.action)).toEqual(["updated", "updated"]);
    const puts = fake.log.filter((l) => l.method === "PUT");
    expect(puts).toHaveLength(1);
    const c = fake.stories.get(1)!.content!;
    expect(c.title).toBe("Hello world");
    expect(c["title__i18n__es"]).toBe("HELLO WORLD");
    expect(c["title__i18n__fr"]).toBe("HELLO WORLD");
    expect(c["intro__i18n__es"]).toBe("IT'S A {FINE} DAY");
    expect(c["body_md__i18n__es"]).toBe("[es] # Title\n\n[es] Some *markdown* text.\n\n```js\nconst a = 1;\n```\n\n[es] Last paragraph.");
    expect(c["internal_name__i18n__es"]).toBeUndefined();
    expect((c.hero as any).alt).toBe("pic");
    const sections = c.sections as any[];
    expect(sections[0].headline__i18n__es).toBe("SECTION ONE");
    expect(sections[0].note__i18n__es).toBeUndefined();
    expect(sections[0].body__i18n__es.content[0].content[0].text).toBe("TEASER BODY");
    const body = c.body__i18n__es as any;
    expect(body.type).toBe("doc");
    expect(body.content[1].content[1].marks[0]).toEqual({ type: "bold" });
    // embedded blok inside richtext translated too
    expect(body.content[5].attrs.body[0].headline__i18n__es).toBe("EMBEDDED HEADLINE");
  });

  it("is idempotent: a second run writes nothing", async () => {
    const fake = fakeStoryblok([sourceStory()]);
    const c = mk(fake);
    await translateStory({ client: c, translator: fakeTranslator(), story: 1, locales: ["es"] });
    const puts = () => fake.log.filter((l) => l.method === "PUT").length;
    expect(puts()).toBe(1);
    const res = await translateStory({ client: c, translator: fakeTranslator(), story: 1, locales: ["es"] });
    expect(res.locales[0]!.action).toBe("unchanged");
    expect(puts()).toBe(1);
  });

  it("resolves a story by full slug, skips the source locale, and sends the locale map to the translator", async () => {
    const fake = fakeStoryblok([sourceStory()]);
    const tr = fakeTranslator();
    const res = await translateStory({ client: mk(fake), translator: tr, story: "home", locales: ["en", "pt-br"], sourceLocale: "en", localeMap: { "pt-br": "pt-BR" } });
    expect(res.locales.map((l) => l.locale)).toEqual(["pt-br"]);
    expect(tr.calls[0]!.locale).toBe("pt-BR");
    expect((fake.stories.get(1)!.content as any)["title__i18n__pt-br"]).toBe("HELLO WORLD");
  });

  it("dry-run translates and writes nothing but reports counts", async () => {
    const fake = fakeStoryblok([sourceStory()]);
    const tr = fakeTranslator();
    const res = await translateStory({ client: mk(fake), translator: tr, story: 1, locales: ["es"], dryRun: true });
    expect(tr.calls).toHaveLength(0);
    expect(fake.log.some((l) => l.method !== "GET")).toBe(false);
    expect(res.locales[0]).toMatchObject({ action: "dry-run", fields: 8 });
    expect(res.locales[0]!.segments).toBeGreaterThan(8);
  });

  it("leaves a field alone and warns when the translator fails for it", async () => {
    const fake = fakeStoryblok([sourceStory()]);
    const tr = fakeTranslator((s: Segment) => (s.context === "storyblok:page.title" ? undefined : "x"));
    const res = await translateStory({ client: mk(fake), translator: tr, story: 1, locales: ["es"] });
    expect(res.locales[0]!.warnings.some((w) => w.includes("page.title"))).toBe(true);
    expect((fake.stories.get(1)!.content as any).title__i18n__es).toBeUndefined();
    expect((fake.stories.get(1)!.content as any).intro__i18n__es).toBe("x");
  });

  it("translates the story name into translated_slugs_attributes when asked", async () => {
    const fake = fakeStoryblok([sourceStory({ name: "About us", slug: "about" })]);
    await translateStory({ client: mk(fake), translator: fakeTranslator(), story: 1, locales: ["es"], translateSlugs: true });
    const body = fake.log.find((l) => l.method === "PUT")!.body.story;
    expect(body.translated_slugs_attributes).toEqual([{ lang: "es", name: "[es] About us", path: "es-about-us" }]);
  });

  it("publishes when asked and skips folders", async () => {
    const fake = fakeStoryblok([sourceStory(), sourceStory({ id: 2, is_folder: true, slug: "f", full_slug: "f", content: undefined })]);
    await translateStory({ client: mk(fake), translator: fakeTranslator(), story: 1, locales: ["es"], publish: true });
    expect(fake.log.find((l) => l.method === "PUT")!.body.publish).toBe(1);
    const r = await translateStory({ client: mk(fake), translator: fakeTranslator(), story: 2, locales: ["es"] });
    expect(r.locales[0]!.action).toBe("skipped");
  });
});

describe("translateStory: folder mode", () => {
  it("creates the language folder and a translated copy, linked by group_id", async () => {
    const fake = fakeStoryblok([sourceStory({ id: 1, name: "Post", slug: "post", full_slug: "blog/post", parent_id: 9 })]);
    const res = await translateStory({ client: mk(fake), translator: fakeTranslator(), story: 1, locales: ["es"], mode: "folder" });
    expect(res.locales[0]!.action).toBe("created");
    const creates = fake.log.filter((l) => l.method === "POST").map((l) => l.body.story);
    expect(creates.map((s) => [s.slug, !!s.is_folder])).toEqual([["es", true], ["blog", true], ["post", false]]);
    const copy = creates[2];
    expect(copy.group_id).toBe("grp-1");
    expect(copy.content.title).toBe("HELLO WORLD");
    expect(copy.content.title__i18n__es).toBeUndefined();
    expect(copy.content.internal_name).toBe("do-not-translate");
    expect(fake.stories.get(res.locales[0]!.storyId!)!.full_slug).toBe("es/blog/post");
  });

  it("updates an existing translated story instead of duplicating it, and is idempotent", async () => {
    const fake = fakeStoryblok([
      sourceStory({ id: 1, slug: "home", full_slug: "home" }),
      { id: 50, name: "es", slug: "es", full_slug: "es", is_folder: true },
      { id: 51, name: "Home", slug: "home", full_slug: "es/home", parent_id: 50, content: { _uid: "u0", component: "page", title: "old" } },
    ]);
    const c = mk(fake);
    const r1 = await translateStory({ client: c, translator: fakeTranslator(), story: 1, locales: ["es"], mode: "folder" });
    expect(r1.locales[0]).toMatchObject({ action: "updated", storyId: 51 });
    expect(fake.log.filter((l) => l.method === "POST")).toHaveLength(0);
    expect((fake.stories.get(51)!.content as any).title).toBe("HELLO WORLD");
    const r2 = await translateStory({ client: c, translator: fakeTranslator(), story: 1, locales: ["es"], mode: "folder" });
    expect(r2.locales[0]!.action).toBe("unchanged");
    expect(fake.log.filter((l) => l.method === "PUT")).toHaveLength(1);
  });

  it("strips sourceFolder from the target path and reuses created folders across locales", async () => {
    const fake = fakeStoryblok([sourceStory({ id: 1, slug: "home", full_slug: "en/guides/home" })]);
    await translateStory({ client: mk(fake), translator: fakeTranslator(), story: 1, locales: ["es", "fr"], mode: "folder", sourceFolder: "en" });
    const slugs = [...fake.stories.values()].map((s) => s.full_slug).sort();
    expect(slugs).toEqual(["en/guides/home", "es", "es/guides", "es/guides/home", "fr", "fr/guides", "fr/guides/home"]);
  });

  it("dry-run reports would-create without writes", async () => {
    const fake = fakeStoryblok([sourceStory()]);
    const r = await translateStory({ client: mk(fake), translator: fakeTranslator(), story: 1, locales: ["es"], mode: "folder", dryRun: true });
    expect(r.locales[0]).toMatchObject({ action: "dry-run", reason: "would create" });
    expect(fake.log.every((l) => l.method === "GET")).toBe(true);
  });

  it("honours translatableOnly:false", async () => {
    const fake = fakeStoryblok([sourceStory()]);
    await translateStory({ client: mk(fake), translator: fakeTranslator(), story: 1, locales: ["es"], mode: "folder", translatableOnly: false });
    const copy = fake.log.filter((l) => l.method === "POST").at(-1)!.body.story;
    expect(copy.content.internal_name).toBe("DO-NOT-TRANSLATE");
    expect(copy.content.sections[0].note).toBe("KEEP ME");
  });
});

describe("translateSpace", () => {
  const many = () =>
    Array.from({ length: 6 }, (_, i) => sourceStory({ id: i + 1, name: `P${i}`, slug: `p${i}`, full_slug: `p${i}`, content: pageContent() }));

  it("translates every story, respecting the concurrency limit", async () => {
    const fake = fakeStoryblok([...many(), sourceStory({ id: 99, is_folder: true, slug: "dir", full_slug: "dir", content: undefined })]);
    let active = 0;
    let peak = 0;
    const tr = fakeTranslator();
    const slow: typeof tr = (async (segs: Segment[], l: string) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return tr(segs, l);
    }) as typeof tr;
    const res = await translateSpace({ client: mk(fake), translator: slow, locales: ["es"], concurrency: 3, components });
    expect(res.stories).toHaveLength(6);
    expect(res.errors).toHaveLength(0);
    expect(peak).toBe(3);
  });

  it("supports filters, startsWith, limit, and dry-run", async () => {
    const fake = fakeStoryblok(many());
    const res = await translateSpace({ client: mk(fake), translator: fakeTranslator(), locales: ["es"], dryRun: true, filter: (s) => s.id % 2 === 0, limit: 2 });
    expect(res.stories.map((s) => s.storyId).sort()).toEqual([2, 4]);
    expect(fake.log.some((l) => l.method !== "GET")).toBe(false);
    const res2 = await translateSpace({ client: mk(fake), translator: fakeTranslator(), locales: ["es"], dryRun: true, startsWith: "p3" });
    expect(res2.stories).toHaveLength(1);
  });

  it("collects per-story errors and keeps going; folder mode skips already-translated folders", async () => {
    const fake = fakeStoryblok([...many(), sourceStory({ id: 70, slug: "x", full_slug: "es/x" })]);
    const bad = fakeTranslator();
    let n = 0;
    const flaky = (async (s: Segment[], l: string) => {
      if (++n === 2) throw new Error("boom");
      return bad(s, l);
    }) as typeof bad;
    const res = await translateSpace({ client: mk(fake), translator: flaky, locales: ["es"], concurrency: 1 });
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.error.message).toBe("boom");
    expect(res.stories).toHaveLength(6 - 1 + 1); // 7 field-mode stories incl. es/x, one failed
    const f = await translateSpace({ client: mk(fakeStoryblok([sourceStory(), sourceStory({ id: 70, slug: "x", full_slug: "es/x" })])), translator: fakeTranslator(), locales: ["es"], mode: "folder" });
    expect(f.stories.map((s) => s.fullSlug)).toEqual(["home"]);
  });
});
