import { GenericTranslation, DEFAULT_BASE_URL } from "@generic-translation/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractUnits, genericTranslationTranslator, translateTree } from "../src/core/index.js";
import { translateDocument } from "../src/server.js";
import { FakeClient } from "./helpers/fake-client.js";
import { articleDoc, schema } from "./helpers/fixtures.js";

/** Opt-in: GENERIC_TRANSLATION_LIVE=1 pnpm test -- test/live.test.ts. Hits the real Generic Translation API with a throwaway account. */
const live = process.env.GENERIC_TRANSLATION_LIVE === "1";
const base = process.env.GENERIC_TRANSLATION_API_URL ?? DEFAULT_BASE_URL;

async function api(path: string, init: RequestInit & { token?: string } = {}) {
  const res = await fetch(base + path, {
    ...init,
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path} -> ${res.status} ${text}`);
  return text ? JSON.parse(text) : {};
}

describe.skipIf(!live)("live: Generic Translation translate/reassemble for Sanity content", () => {
  let session = "";
  let projectId = "";
  let genericTranslation: GenericTranslation;

  beforeAll(async () => {
    const stamp = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const signup = await api("/v1/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email: `sanity-live-${stamp}@example.com`, password: `pw-${stamp}-Aa1!`, name: "Sanity live test" }),
    });
    session = signup.token;
    const orgId = signup.org?.id ?? (await api("/v1/me", { token: session })).orgs[0].id;
    const project = await api(`/v1/orgs/${orgId}/projects`, {
      method: "POST", token: session, body: JSON.stringify({ name: "sanity-live", defaultLocale: "en", locales: ["es"] }),
    });
    projectId = project.id;
    const key = await api(`/v1/projects/${projectId}/keys`, { method: "POST", token: session, body: JSON.stringify({ name: "live" }) });
    genericTranslation = new GenericTranslation({ apiKey: key.key, projectId, baseUrl: base, sourceLocale: "en" });
  }, 60000);

  afterAll(async () => {
    if (projectId) await api(`/v1/projects/${projectId}`, { method: "DELETE", token: session });
  }, 60000);

  it("translates a fixture article and reassembles Portable Text with marks intact", async () => {
    const doc = articleDoc();
    const r = await translateTree(doc, { translator: genericTranslationTranslator(genericTranslation), targetLocale: "es", schema });
    expect(r.warnings).toEqual([]);
    expect(r.units.length).toBeGreaterThan(10);
    expect(r.doc.title).not.toBe(doc.title);
    expect(r.doc.title.length).toBeGreaterThan(0);
    // untouched
    expect(r.doc.slug).toEqual(doc.slug);
    expect(r.doc.internalNote).toBe(doc.internalNote);
    expect(r.doc.cover.asset).toEqual(doc.cover.asset);
    // Portable Text: markDefs and keys survive, link + strong marks still exist, inline object retained
    const b2 = r.doc.body[1];
    expect(b2._key).toBe("b2");
    expect(b2.markDefs).toEqual(doc.body[1].markDefs);
    const marks = new Set(b2.children.flatMap((c: any) => c.marks ?? []));
    expect(marks.has("lnk1")).toBe(true);
    expect(marks.has("strong")).toBe(true);
    expect(b2.children.some((c: any) => c._type === "mention" && c._key === "m1")).toBe(true);
    expect(b2.children.filter((c: any) => c.text).map((c: any) => c.text).join("")).not.toBe(
      doc.body[1].children.filter((c: any) => c.text).map((c: any) => c.text).join(""),
    );
    console.log("LIVE sample:", JSON.stringify({ title: r.doc.title, h2: r.doc.body[0].children[0].text, p: b2.children.map((c: any) => [c.text ?? c.label, c.marks]) }));
  }, 120000);

  it("writes a translated sibling through translateDocument (fake Sanity store, real translator)", async () => {
    const c = new FakeClient([articleDoc()]);
    const res = await translateDocument(c, "article-1", { locales: ["es"], genericTranslation, schema });
    expect(res.results[0]).toMatchObject({ locale: "es", status: "created" });
    expect(c.docs.get("drafts.article-1__i18n_es").language).toBe("es");
    expect(extractUnits(c.docs.get("drafts.article-1__i18n_es"), { schema }).length).toBeGreaterThan(10);
  }, 120000);
});
