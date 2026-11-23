import { describe, expect, it } from "vitest";
import { StoryblokApiError, StoryblokClient } from "../src/index.js";
import { fakeStoryblok, sourceStory } from "./helpers.js";

const mk = (fake: ReturnType<typeof fakeStoryblok>, extra: object = {}) =>
  new StoryblokClient({ spaceId: 42, token: "tok", fetch: fake.fetch, requestsPerSecond: 10_000, sleep: async () => {}, ...extra });

describe("StoryblokClient", () => {
  it("sends a personal token bare and an OAuth token as Bearer, to the regional base URL", async () => {
    const seen: { url: string; auth: string }[] = [];
    const f = (async (u: any, init: any) => {
      seen.push({ url: String(u), auth: init.headers.Authorization });
      return new Response(JSON.stringify({ components: [] }));
    }) as unknown as typeof fetch;
    await new StoryblokClient({ spaceId: 42, token: "pat", fetch: f }).listComponents();
    await new StoryblokClient({ spaceId: 42, token: "oa", tokenType: "oauth", region: "us", fetch: f }).listComponents();
    expect(seen[0]).toEqual({ url: "https://mapi.storyblok.com/v1/spaces/42/components", auth: "pat" });
    expect(seen[1]).toEqual({ url: "https://api-us.storyblok.com/v1/spaces/42/components", auth: "Bearer oa" });
  });

  it("paginates through all stories", async () => {
    const many = Array.from({ length: 7 }, (_, i) => sourceStory({ id: i + 1, slug: `s${i}`, full_slug: `s${i}` }));
    const fake = fakeStoryblok(many);
    const got: number[] = [];
    for await (const s of mk(fake).listStories({ per_page: 3 })) got.push(s.id);
    expect(got).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(fake.log.filter((l) => l.path.startsWith("/stories")).map((l) => new URL("http://x" + l.path).searchParams.get("page"))).toEqual(["1", "2", "3"]);
  });

  it("stops without an extra request when total says the last page was reached", async () => {
    const fake = fakeStoryblok(Array.from({ length: 6 }, (_, i) => sourceStory({ id: i + 1, slug: `s${i}`, full_slug: `s${i}` })));
    const got: number[] = [];
    for await (const s of mk(fake).listStories({ per_page: 3 })) got.push(s.id);
    expect(got).toHaveLength(6);
    expect(fake.log).toHaveLength(2);
  });

  it("retries 429 honouring Retry-After, then succeeds", async () => {
    const fake = fakeStoryblok([sourceStory()]);
    fake.failures.push({ match: /GET \/stories\/1/, status: 429, times: 2, headers: { "retry-after": "2" } });
    const sleeps: number[] = [];
    const c = mk(fake, { sleep: async (ms: number) => void sleeps.push(ms) });
    expect((await c.getStory(1)).id).toBe(1);
    expect(sleeps.filter((s) => s === 2000)).toHaveLength(2);
  });

  it("backs off exponentially without Retry-After and gives up after maxRetries", async () => {
    const fake = fakeStoryblok([sourceStory()]);
    fake.failures.push({ match: /GET \/stories\/1/, status: 429, times: 99 });
    const sleeps: number[] = [];
    const c = mk(fake, { maxRetries: 3, sleep: async (ms: number) => void sleeps.push(ms) });
    await expect(c.getStory(1)).rejects.toMatchObject({ status: 429 });
    expect(sleeps.filter((s) => s >= 500)).toEqual([500, 1000, 2000]);
  });

  it("throws StoryblokApiError for other failures without retrying", async () => {
    const fake = fakeStoryblok([]);
    await expect(mk(fake).getStory(5)).rejects.toBeInstanceOf(StoryblokApiError);
    expect(fake.log).toHaveLength(1);
  });

  it("throttles to the configured request rate", async () => {
    const fake = fakeStoryblok([sourceStory()]);
    const sleeps: number[] = [];
    const c = new StoryblokClient({ spaceId: 42, token: "t", fetch: fake.fetch, requestsPerSecond: 2, sleep: async (ms) => void sleeps.push(ms) });
    await Promise.all([c.getStory(1), c.getStory(1), c.getStory(1)]);
    expect(sleeps.length).toBe(2);
    expect(sleeps[1]!).toBeGreaterThan(sleeps[0]!);
  });

  it("builds PUT bodies with force_update and publish", async () => {
    const fake = fakeStoryblok([sourceStory()]);
    await mk(fake).updateStory(1, { name: "x" }, { publish: true });
    expect(fake.log.at(-1)).toMatchObject({ method: "PUT", path: "/stories/1", body: { story: { name: "x" }, publish: 1, force_update: "1" } });
  });
});
