import { describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { M } from "./fake/google.js";

describe("idempotency and Drive behaviour", () => {
  it("skips an unchanged source on re-run (no duplicate, no writes)", async () => {
    const t = setup();
    const src = t.addDoc("Doc", [{ p: "Hello" }]);
    const [a] = await t.file(src.id);
    expect(a!.action).toBe("created");
    const mark = t.g.log.length;
    const [b] = await t.file(src.id);
    expect(b).toMatchObject({ action: "skipped", targetId: a!.targetId });
    expect(t.copies(src.id).length).toBe(1);
    expect(t.g.log.slice(mark).every((l) => l.method === "GET")).toBe(true);
  });

  it("updates (new copy, old trashed) when the source changed - never two live copies", async () => {
    const t = setup();
    const src = t.addDoc("Doc", [{ p: "Hello" }]);
    const [a] = await t.file(src.id);
    src.doc!.tabs[0]!.segs[""]!.insertAt(1, "Oh, ");
    t.g.touch(src);
    const [b] = await t.file(src.id);
    expect(b!.action).toBe("updated");
    expect(b!.targetId).not.toBe(a!.targetId);
    expect(t.copies(src.id).map((f) => f.id)).toEqual([b!.targetId]);
    expect(t.g.files.get(a!.targetId!)!.trashed).toBe(true);
    expect(t.read(t.g.files.get(b!.targetId!)!)[0]!.text).toBe("[es:Oh, Hello]");
  });

  it("staleCopies: keep leaves the old copy alone", async () => {
    const t = setup();
    const src = t.addDoc("Doc", [{ p: "Hello" }]);
    const [a] = await t.file(src.id);
    t.g.touch(src);
    await t.file(src.id, { staleCopies: "keep" });
    expect(t.g.files.get(a!.targetId!)!.trashed).toBe(false);
  });

  it("force re-translates an unchanged source", async () => {
    const t = setup();
    const src = t.addDoc("Doc", [{ p: "Hello" }]);
    await t.file(src.id);
    const [b] = await t.file(src.id, { force: true });
    expect(b!.action).toBe("updated");
    expect(t.copies(src.id).length).toBe(1);
  });

  it("keeps locales independent", async () => {
    const t = setup();
    const src = t.addDoc("Doc", [{ p: "Hello" }]);
    const res = await t.file(src.id, { locales: ["es", "fr-CA"] });
    expect(res.map((r) => r.targetName)).toEqual(["Doc (es)", "Doc (fr-CA)"]);
    const again = await t.file(src.id, { locales: ["es", "fr-CA"] });
    expect(again.map((r) => r.action)).toEqual(["skipped", "skipped"]);
  });

  it("dry-run reads but never writes, and reports units", async () => {
    const t = setup();
    const src = t.addDoc("Doc", [{ p: "Hello" }, { p: "World" }]);
    const [r] = await t.file(src.id, { dryRun: true });
    expect(r).toMatchObject({ action: "dry-run", units: 2 });
    expect(t.g.log.every((l) => l.method === "GET")).toBe(true);
    expect(t.g.files.size).toBe(1);
  });

  it("targetFolderId and nameTemplate are honoured; lookup is scoped to the target folder", async () => {
    const t = setup();
    const src = t.addDoc("Doc", [{ p: "Hello" }]);
    const opts = { targetFolderId: "out", nameTemplate: ({ name, locale }: { name: string; locale: string }) => `${locale.toUpperCase()} - ${name}` };
    const [a] = await t.file(src.id, opts);
    expect(t.g.files.get(a!.targetId!)).toMatchObject({ name: "ES - Doc", parents: ["out"] });
    const [b] = await t.file(src.id, opts);
    expect(b!.action).toBe("skipped");
    const [c] = await t.file(src.id); // different (default) folder: separate copy
    expect(c!.action).toBe("created");
  });

  it("properties store variant works too", async () => {
    const t = setup();
    const src = t.addDoc("Doc", [{ p: "Hello" }]);
    const [a] = await t.file(src.id, { propertyStore: "properties" });
    expect(t.g.files.get(a!.targetId!)!.properties?.genericTranslationLocale).toBe("es");
    const [b] = await t.file(src.id, { propertyStore: "properties" });
    expect(b!.action).toBe("skipped");
  });

  it("removes a half-written copy when the rewrite fails", async () => {
    const t = setup();
    const src = t.addDoc("Doc", [{ p: "Hello" }]);
    t.g.failures.push({ match: /documents\/.*:batchUpdate/, status: 400, count: 1 });
    const [r] = await t.file(src.id);
    expect(r!.action).toBe("error");
    expect(r!.error).toMatch(/400/);
    expect(t.g.live().length).toBe(1);
  });

  it("retries 429 with backoff and refreshes a rejected token once", async () => {
    const t = setup();
    const src = t.addDoc("Doc", [{ p: "Hello" }]);
    t.g.failures.push({ match: /GET .*drive\/v3\/files\/f1\?/, status: 429, count: 2 });
    const [r] = await t.file(src.id);
    expect(r!.action).toBe("created");
    t.g.token = "rotated"; // provider returns the new token on the next call; a stale one would 401
    const [s] = await t.file(src.id);
    expect(s!.action).toBe("skipped");
  });

  it("reports unsupported types and folders passed as files", async () => {
    const t = setup();
    const form = t.g.add({ name: "F", mimeType: "application/vnd.google-apps.form" });
    const pdf = t.g.add({ name: "a.pdf", mimeType: "application/pdf", text: "%PDF" });
    expect((await t.file(form.id))[0]!.action).toBe("unsupported");
    expect((await t.file(pdf.id))[0]!.action).toBe("unsupported");
    const f = t.g.add({ name: "dir", mimeType: M.folder });
    expect((await t.file(f.id))[0]!.action).toBe("unsupported");
  });
});

describe("translateDriveFolder", () => {
  function tree() {
    const t = setup();
    t.g.add({ id: "root", name: "Root", mimeType: M.folder });
    t.g.add({ id: "sub", name: "Sub", mimeType: M.folder, parents: ["root"] });
    const d1 = t.addDoc("Alpha", [{ p: "One" }], undefined, false, ["root"]);
    const d2 = t.addDoc("Beta draft", [{ p: "Two" }], undefined, false, ["sub"]);
    const sh = t.g.add({ name: "Sheet", mimeType: M.sheet, parents: ["sub"], sheet: { sheets: [{ title: "S", rows: [["Hello"]] }] } });
    const txt = t.g.add({ name: "notes.md", mimeType: "text/markdown", parents: ["root"], text: "# Hi\n" });
    t.g.add({ name: "pic.png", mimeType: "image/png", parents: ["root"], text: "x" });
    t.g.add({ name: "link", mimeType: M.shortcut, parents: ["root"] });
    return { t, d1, d2, sh, txt };
  }

  it("recurses, translates every kind, and reports unsupported files", async () => {
    const { t } = tree();
    const res = await t.folder("root");
    const by = Object.fromEntries(res.map((r) => [r.sourceName, r.action]));
    expect(by).toMatchObject({ Alpha: "created", "Beta draft": "created", Sheet: "created", "notes.md": "created", "pic.png": "unsupported" });
    expect(by).not.toHaveProperty("link");
    // outputs land next to their sources
    const betaCopy = t.g.live().find((f) => f.name === "Beta draft (es)")!;
    expect(betaCopy.parents).toEqual(["sub"]);
    expect(t.g.live().find((f) => f.name === "notes (es).md")).toBeTruthy();
  });

  it("is idempotent and ignores its own outputs on a second pass", async () => {
    const { t } = tree();
    await t.folder("root");
    const again = await t.folder("root");
    expect(again.filter((r) => r.action !== "unsupported").every((r) => r.action === "skipped")).toBe(true);
    expect(again.length).toBe(5);
  });

  it("filters: include/exclude globs, kinds, path match, non-recursive, maxFiles, modifiedAfter", async () => {
    const { t, d1 } = tree();
    expect((await t.folder("root", { dryRun: true, include: ["Beta*"] })).map((r) => r.sourceName)).toEqual(["Beta draft"]);
    expect((await t.folder("root", { dryRun: true, include: ["Sub/*"] })).map((r) => r.sourceName).sort()).toEqual(["Beta draft", "Sheet"]);
    expect((await t.folder("root", { dryRun: true, exclude: ["*.png", "Sub/**"] })).map((r) => r.sourceName).sort()).toEqual(["Alpha", "notes.md"]);
    expect((await t.folder("root", { dryRun: true, kinds: ["sheet"] })).map((r) => r.sourceName)).toEqual(["Sheet"]);
    expect((await t.folder("root", { dryRun: true, recursive: false })).map((r) => r.sourceName).sort()).toEqual(["Alpha", "notes.md", "pic.png"]);
    expect((await t.folder("root", { dryRun: true, maxFiles: 2 })).length).toBe(2);
    t.g.touch(d1);
    expect((await t.folder("root", { dryRun: true, modifiedAfter: d1.modifiedTime.slice(0, 19) + ".000Z", filter: (f) => f.name === "Alpha" }))).toHaveLength(0);
    expect((await t.folder("root", { dryRun: true, filter: (f) => f.name === "Alpha" })).length).toBe(1);
    expect(t.g.live().length).toBe(8); // nothing written by any dry run
  });

  it("handles pagination and multiple locales with a concurrency limit", async () => {
    const t = setup();
    t.g.add({ id: "big", name: "Big", mimeType: M.folder });
    for (let i = 0; i < 230; i++) t.g.add({ name: `n${i}.txt`, mimeType: "text/plain", parents: ["big"], text: `line ${i}` });
    const res = await t.folder("big", { dryRun: true, concurrency: 5, locales: ["es", "fr"] });
    expect(res.length).toBe(460);
  });

  it("continues past per-file errors", async () => {
    const { t } = tree();
    t.g.failures.push({ match: /GET .*documents\/f\d+\?/, status: 403, count: 100 });
    const res = await t.folder("root", { concurrency: 1 });
    expect(res.some((r) => r.action === "error" && /403/.test(r.error!))).toBe(true);
    expect(res.some((r) => r.action === "created")).toBe(true);
  });
});
