import type { ComponentDef, ComponentMap, JsonObject, Story } from "./types.js";

export type Region = "eu" | "us" | "ca" | "ap" | "cn";

/** Management API base URLs per region, as listed in the Storyblok docs. */
export const REGION_URLS: Record<Region, string> = {
  eu: "https://mapi.storyblok.com/v1",
  us: "https://api-us.storyblok.com/v1",
  ca: "https://api-ca.storyblok.com/v1",
  ap: "https://api-ap.storyblok.com/v1",
  cn: "https://app.storyblokchina.cn/v1",
};

export class StoryblokApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body?: unknown,
  ) {
    super(message);
    this.name = "StoryblokApiError";
  }
}

export interface StoryblokClientOptions {
  spaceId: number | string;
  /** Personal access token (sent as the bare `Authorization` value) or OAuth token (sent as `Bearer`). */
  token: string;
  /** `"personal"` (default) or `"oauth"`. */
  tokenType?: "personal" | "oauth";
  region?: Region;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Retries after a 429 / 502 / 503 / 504 (default 6). */
  maxRetries?: number;
  /** Self-imposed throttle; Storyblok allows 3 (Starter) or 6 requests per second. Default 3. */
  requestsPerSecond?: number;
  /** Test hook. */
  sleep?: (ms: number) => Promise<void>;
}

export interface ListStoriesParams {
  starts_with?: string;
  with_slug?: string;
  in_folder?: number;
  folder_only?: boolean;
  story_only?: boolean;
  search?: string;
  per_page?: number;
  [key: string]: string | number | boolean | undefined;
}

export class StoryblokClient {
  readonly spaceId: string;
  private readonly authHeader: string;
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxRetries: number;
  private readonly minGap: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private nextSlot = 0;

  constructor(opts: StoryblokClientOptions) {
    this.spaceId = String(opts.spaceId);
    this.authHeader = opts.tokenType === "oauth" ? `Bearer ${opts.token}` : opts.token;
    this.base = (opts.baseUrl ?? REGION_URLS[opts.region ?? "eu"]).replace(/\/+$/, "");
    this.fetchImpl = opts.fetch ?? ((...a) => globalThis.fetch(...a));
    this.maxRetries = opts.maxRetries ?? 6;
    this.minGap = 1000 / Math.max(0.1, opts.requestsPerSecond ?? 3);
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Reserve the next request slot (shared by concurrent callers). */
  private async throttle(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.nextSlot);
    this.nextSlot = at + this.minGap;
    if (at > now) await this.sleep(at - now);
  }

  async request(
    method: string,
    path: string,
    opts: { query?: Record<string, string | number | boolean | undefined>; body?: unknown } = {},
  ): Promise<{ data: any; headers: Headers }> {
    const url = new URL(`${this.base}/spaces/${this.spaceId}${path}`);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    for (let attempt = 0; ; attempt++) {
      await this.throttle();
      const res = await this.fetchImpl(url.toString(), {
        method,
        headers: {
          Authorization: this.authHeader,
          Accept: "application/json",
          ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      if ([429, 502, 503, 504].includes(res.status) && attempt < this.maxRetries) {
        const ra = Number(res.headers.get("retry-after"));
        const wait = Number.isFinite(ra) && ra > 0 ? ra * 1000 : Math.min(30_000, 500 * 2 ** attempt);
        await this.sleep(wait);
        continue;
      }
      const text = await res.text();
      let data: unknown = undefined;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      if (!res.ok) {
        throw new StoryblokApiError(
          `Storyblok ${method} ${url.pathname} failed with ${res.status}${typeof data === "string" ? `: ${data.slice(0, 200)}` : ""}`,
          res.status,
          data,
        );
      }
      return { data, headers: res.headers };
    }
  }

  /** Iterate all stories (without content) matching the filters, following pagination. */
  async *listStories(params: ListStoriesParams = {}): AsyncGenerator<Story> {
    const perPage = params.per_page ?? 100;
    for (let page = 1; ; page++) {
      const { data, headers } = await this.request("GET", "/stories", {
        query: { ...params, per_page: perPage, page },
      });
      const stories: Story[] = data?.stories ?? [];
      for (const s of stories) yield s;
      const total = Number(headers.get("total"));
      if (stories.length === 0 || stories.length < perPage) return;
      if (Number.isFinite(total) && total > 0 && page * perPage >= total) return;
    }
  }

  async getStory(id: number | string): Promise<Story> {
    const { data } = await this.request("GET", `/stories/${id}`);
    return data.story as Story;
  }

  /** Find a story or folder by exact full slug. */
  async findByFullSlug(fullSlug: string): Promise<Story | undefined> {
    const { data } = await this.request("GET", "/stories", { query: { with_slug: fullSlug, per_page: 25 } });
    return ((data?.stories ?? []) as Story[]).find((s) => s.full_slug === fullSlug || s.full_slug === `${fullSlug}/`);
  }

  async listComponents(): Promise<ComponentMap> {
    const { data } = await this.request("GET", "/components");
    const map: ComponentMap = {};
    for (const c of (data?.components ?? []) as ComponentDef[]) map[c.name] = c;
    return map;
  }

  async updateStory(id: number, story: JsonObject, opts: { publish?: boolean } = {}): Promise<Story> {
    const { data } = await this.request("PUT", `/stories/${id}`, {
      body: { story, force_update: "1", ...(opts.publish ? { publish: 1 } : {}) },
    });
    return data.story as Story;
  }

  async createStory(story: JsonObject, opts: { publish?: boolean } = {}): Promise<Story> {
    const { data } = await this.request("POST", "/stories", {
      body: { story, ...(opts.publish ? { publish: 1 } : {}) },
    });
    return data.story as Story;
  }
}
