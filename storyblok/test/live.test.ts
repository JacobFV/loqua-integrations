import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GenericTranslation } from "@generic-translation/core";
import { genericTranslationTranslator, StoryblokClient, translateStory } from "../src/index.js";
import { fakeStoryblok, sourceStory } from "./helpers.js";

/**
 * Opt-in: GENERIC_TRANSLATION_LIVE=1 pnpm test. Exercises the REAL Generic Translation API (the Storyblok
 * side stays an in-memory fake). Signs up a throwaway @example.com user,
 * creates a project + key, and deletes the project afterwards.
 */
const BASE = process.env.GENERIC_TRANSLATION_API_URL ?? "https://generic-translation-api.jacobfv123.workers.dev";
const live = process.env.GENERIC_TRANSLATION_LIVE === "1";

async function api(method: string, path: string, token?: string, body?: unknown): Promise<any> {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return data;
}

describe.skipIf(!live)("live Generic Translation API", () => {
  let session = "";
  let projectId = "";
  let apiKey = "";

  beforeAll(async () => {
    const stamp = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const su = await api("POST", "/v1/auth/signup", undefined, {
      email: `sb-live-${stamp}@example.com`,
      password: `pw-${stamp}-Aa1!`,
      name: "Storyblok live test",
    });
    session = su.token;
    const orgId = su.org?.id ?? su.orgs?.[0]?.id;
    const p = await api("POST", `/v1/orgs/${orgId}/projects`, session, { name: `sb-live-${stamp}`, defaultLocale: "en", locales: ["es"] });
    projectId = (p.project ?? p).id;
    const k = await api("POST", `/v1/projects/${projectId}/keys`, session, { name: "live", permissions: ["translations:generate", "project:read"] });
    apiKey = k.key;
  });

  afterAll(async () => {
    if (projectId && session) await api("DELETE", `/v1/projects/${projectId}`, session).catch(() => {});
  });

  it("translates a fixture story end to end and reassembles it with marks intact", async () => {
    const fake = fakeStoryblok([sourceStory()]);
    const client = new StoryblokClient({ spaceId: 42, token: "t", fetch: fake.fetch, requestsPerSecond: 10_000, sleep: async () => {} });
    const genericTranslation = new GenericTranslation({ projectId, apiKey, baseUrl: BASE, sourceLocale: "en" });
    const res = await translateStory({ client, translator: genericTranslationTranslator(genericTranslation), story: 1, locales: ["es"] });
    const warnings = res.locales[0]!.warnings;
    const c = fake.stories.get(1)!.content as any;
    console.log("live title:", c.title__i18n__es, "| intro:", c.intro__i18n__es, "| warnings:", warnings);
    expect(typeof c.title__i18n__es).toBe("string");
    expect(c.title__i18n__es).not.toBe("Hello world");
    expect(c.intro__i18n__es).toContain("{fine}");
    const body = c.body__i18n__es;
    expect(body.type).toBe("doc");
    expect(body.content[0].attrs).toEqual({ level: 2 });
    const para = body.content[1].content;
    const link = para.find((n: any) => n.marks?.some((m: any) => m.type === "link"));
    expect(link.marks.find((m: any) => m.type === "link").attrs.href).toBe("https://example.com/docs");
    expect(para.some((n: any) => n.type === "hard_break")).toBe(true);
    expect(para.some((n: any) => n.marks?.some((m: any) => m.type === "italic"))).toBe(true);
    expect(body.content[3]).toEqual(c.body.content[3]); // code block untouched
    expect(res.locales[0]!.action).toBe("updated");
  });
});
