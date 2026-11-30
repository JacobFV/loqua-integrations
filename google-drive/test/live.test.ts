/**
 * Opt-in: GENERIC_TRANSLATION_LIVE=1 pnpm test
 * Sends content extracted from fixture Docs / Sheets / Slides / plain-file data (served by the in-memory
 * Google fake) through the REAL Generic Translation API: a throwaway @example.com user, project and key are created
 * and the project is deleted afterwards. Nothing here touches Google.
 */
import { GenericTranslation } from "@generic-translation/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { translateDriveFile } from "../src/index.js";
import { FakeGoogle, fakeFetch, M } from "./fake/google.js";
import { makeDoc, paragraphsOf, renderDoc } from "./fake/docmodel.js";
import { slideText, slideTexts } from "./fake/slidemodel.js";

const BASE = process.env.GENERIC_TRANSLATION_API_URL ?? "https://generic-translation-api.jacobfv123.workers.dev";
const live = process.env.GENERIC_TRANSLATION_LIVE === "1";

async function api<T>(method: string, path: string, token?: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return (text ? JSON.parse(text) : {}) as T;
}

describe.skipIf(!live)("live Generic Translation API (GENERIC_TRANSLATION_LIVE=1)", () => {
  let session = "";
  let projectId = "";
  let apiKey = "";

  beforeAll(async () => {
    const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const su = await api<{ token: string; org: { id: string } }>("POST", "/v1/auth/signup", undefined, {
      email: `drive-live-${stamp}@example.com`,
      password: `pw-${stamp}-Aa1!xyz`,
      name: "Drive live test",
    });
    session = su.token;
    const prj = await api<{ id: string }>("POST", `/v1/orgs/${su.org.id}/projects`, session, { name: `drive-live-${stamp}`, defaultLocale: "en", locales: ["es"] });
    projectId = prj.id;
    const key = await api<{ key: string }>("POST", `/v1/projects/${projectId}/keys`, session, { name: "live" });
    apiKey = key.key;
  }, 60_000);

  afterAll(async () => {
    if (projectId) await api("DELETE", `/v1/projects/${projectId}`, session).catch((e) => console.error("cleanup failed", e));
  }, 30_000);

  it("translates a fixture Doc, Sheet, Slides deck and markdown file end to end", async () => {
    const g = new FakeGoogle();
    const bold = { bold: true };
    const link = { link: { url: "https://example.com/guide" } };
    const doc = g.add({
      name: "Welcome",
      mimeType: M.doc,
      doc: makeDoc([
        { p: "Welcome to our product" },
        { p: ["Read the ", { text: "getting started guide", style: link }, " and then ", { text: "invite your team", style: bold }, "."] },
        { table: [["Name", "Price"]] },
      ]),
    });
    const sheet = g.add({ name: "Labels", mimeType: M.sheet, sheet: { sheets: [{ title: "UI", rows: [["Save changes", "Cancel"], ["Settings", 42, "=A1"]] }] } });
    const deck = g.add({ name: "Pitch", mimeType: M.slides, slides: { slides: [{ objectId: "s", elements: [{ objectId: "t", text: slideText([[{ text: "Fast ", style: {} }, { text: "and simple", style: bold }]]) }] }] } });
    const md = g.add({ name: "guide.md", mimeType: "text/markdown", text: "# Getting started\n\nInstall the app and open the settings page.\n" });

    const genericTranslation = new GenericTranslation({ apiKey, baseUrl: BASE });
    const common = { auth: { accessToken: "fake" }, genericTranslation, locales: ["es"], sourceLocale: "en", fetch: fakeFetch(g), filePollMs: 1500 };
    // The fake checks the bearer token against g.token.
    g.token = "fake";

    const [d] = await translateDriveFile({ ...common, fileId: doc.id });
    expect(d).toMatchObject({ action: "created" });
    const src = paragraphsOf(renderDoc(doc.doc!, doc.id, doc.name));
    const out = paragraphsOf(renderDoc(g.files.get(d!.targetId!)!.doc!, "x", "x"));
    expect(out.length).toBe(src.length);
    expect(out[0]!.text).not.toBe(src[0]!.text);
    expect(out[0]!.text.length).toBeGreaterThan(5);
    console.log("[live] doc paragraph 1:", JSON.stringify(out[1]!.runs.map((r) => [r.text, Object.keys(r.style)])), "warnings:", d!.warnings);
    // formatting survived the real translator: a link run and a bold run still exist
    expect(out[1]!.runs.some((r) => "link" in r.style)).toBe(true);
    expect(out[1]!.runs.some((r) => r.style.bold === true)).toBe(true);
    expect(d!.warnings).toEqual([]);

    const [s] = await translateDriveFile({ ...common, fileId: sheet.id });
    const rows = g.files.get(s!.targetId!)!.sheet!.sheets[0]!.rows;
    expect(rows[0]![0]).not.toBe("Save changes");
    expect(rows[1]![1]).toBe(42);
    expect(rows[1]![2]).toBe("=A1");

    const [p] = await translateDriveFile({ ...common, fileId: deck.id });
    const texts = slideTexts(g.files.get(p!.targetId!)!.slides!);
    expect(texts[0]!.text).not.toBe("Fast and simple");
    console.log("[live] slide:", JSON.stringify(texts[0]!.runs), p!.warnings);

    const [f] = await translateDriveFile({ ...common, fileId: md.id });
    expect(f).toMatchObject({ action: "created", targetName: "guide (es).md" });
    const translated = g.files.get(f!.targetId!)!.text!;
    console.log("[live] md:", JSON.stringify(translated));
    expect(translated).not.toBe(md.text);
    expect(translated).toMatch(/^#/);
  }, 180_000);
});
