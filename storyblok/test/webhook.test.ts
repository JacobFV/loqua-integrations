import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { createStoryblokWebhookHandler, signWebhookBody, StoryblokClient, verifyWebhookSignature } from "../src/index.js";
import { fakeStoryblok, fakeTranslator, sourceStory } from "./helpers.js";

const SECRET = "whsec";
const payload = (over: object = {}) => ({ text: "The story Home has been published.", action: "published", space_id: 42, story_id: 1, full_slug: "home", ...over });

const setup = (hOpts: object = {}) => {
  const fake = fakeStoryblok([sourceStory()]);
  const client = new StoryblokClient({ spaceId: 42, token: "t", fetch: fake.fetch, requestsPerSecond: 10_000, sleep: async () => {} });
  const handler = createStoryblokWebhookHandler({ client, translator: fakeTranslator(), secret: SECRET, locales: ["es"], ...hOpts });
  return { fake, handler };
};

const post = async (body: object | string, sig?: string | null) => {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const headers: Record<string, string> = { "content-type": "application/json" };
  const signature = sig === undefined ? createHmac("sha1", SECRET).update(raw).digest("hex") : sig;
  if (signature !== null) headers["webhook-signature"] = signature;
  return new Request("https://hook.example/storyblok", { method: "POST", headers, body: raw });
};

describe("webhook signature", () => {
  it("matches Node's HMAC-SHA1 hex", async () => {
    expect(await signWebhookBody("s", "body")).toBe(createHmac("sha1", "s").update("body").digest("hex"));
  });
  it("verifies good, bad, missing and case-different signatures", async () => {
    const sig = createHmac("sha1", "s").update("b").digest("hex");
    expect(await verifyWebhookSignature("s", "b", sig)).toBe(true);
    expect(await verifyWebhookSignature("s", "b", sig.toUpperCase())).toBe(true);
    expect(await verifyWebhookSignature("s", "b2", sig)).toBe(false);
    expect(await verifyWebhookSignature("other", "b", sig)).toBe(false);
    expect(await verifyWebhookSignature("s", "b", "")).toBe(false);
    expect(await verifyWebhookSignature("s", "b", null)).toBe(false);
    expect(await verifyWebhookSignature("s", "b", sig.slice(0, 10))).toBe(false);
  });
});

describe("createStoryblokWebhookHandler", () => {
  it("requires a secret", () => {
    expect(() => setup({ secret: "" })).toThrow(/secret/);
  });

  it("translates the story on a validly signed published event", async () => {
    const { handler, fake } = setup();
    const res = await handler(await post(payload()));
    expect(res.status).toBe(200);
    expect((fake.stories.get(1)!.content as any).title__i18n__es).toBe("HELLO WORLD");
  });

  it("rejects bad, missing signature and non-POST without touching Storyblok", async () => {
    const { handler, fake } = setup();
    expect((await handler(await post(payload(), "deadbeef"))).status).toBe(401);
    expect((await handler(await post(payload(), null))).status).toBe(401);
    expect((await handler(new Request("https://x/", { method: "GET" }))).status).toBe(405);
    expect(fake.log).toHaveLength(0);
  });

  it("400 on signed non-JSON; ignores other actions, other spaces and folder-mode output", async () => {
    const { handler, fake } = setup();
    expect((await handler(await post("not json"))).status).toBe(400);
    expect(await (await handler(await post(payload({ action: "deleted" })))).json()).toMatchObject({ ignored: "action" });
    expect(await (await handler(await post(payload({ space_id: 7 })))).json()).toMatchObject({ ignored: "other_space" });
    expect(fake.log).toHaveLength(0);
    const f = setup({ mode: "folder" });
    expect(await (await f.handler(await post(payload({ full_slug: "es/home" })))).json()).toMatchObject({ ignored: "translated_story" });
  });

  it("with waitUntil answers 202 and runs in the background", async () => {
    const pending: Promise<unknown>[] = [];
    const seen: unknown[] = [];
    const { handler, fake } = setup({ waitUntil: (p: Promise<unknown>) => pending.push(p), onResult: (r: unknown) => seen.push(r) });
    const res = await handler(await post(payload()));
    expect(res.status).toBe(202);
    await Promise.all(pending);
    expect(seen).toHaveLength(1);
    expect((fake.stories.get(1)!.content as any).title__i18n__es).toBe("HELLO WORLD");
  });

  it("returns 500 and calls onError when translation fails", async () => {
    const errors: Error[] = [];
    const { handler } = setup({ translator: async () => { throw new Error("nope"); }, onError: (e: Error) => errors.push(e) });
    const res = await handler(await post(payload()));
    expect(res.status).toBe(500);
    expect(errors[0]!.message).toBe("nope");
  });

  it("does not loop: a repeated published event after publishing writes nothing new", async () => {
    const { handler, fake } = setup({ publish: true });
    await handler(await post(payload()));
    await handler(await post(payload()));
    expect(fake.log.filter((l) => l.method === "PUT")).toHaveLength(1);
  });
});
