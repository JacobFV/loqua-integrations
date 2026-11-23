import { createTokenProvider, type DriveAuth, type TokenProvider } from "./auth.js";

export class GoogleApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body: unknown,
  ) {
    super(message);
    this.name = "GoogleApiError";
  }
}

export interface HttpOptions {
  auth: DriveAuth;
  fetch?: typeof fetch;
  /** Retries for 429 / 5xx (default 4). */
  maxRetries?: number;
  /** Base backoff in ms (default 500). Set 0 in tests. */
  retryBaseMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RequestInitLite {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
}

export class GoogleHttp {
  readonly fetchImpl: typeof fetch;
  private tokens: TokenProvider;
  private maxRetries: number;
  private base: number;
  private sleep: (ms: number) => Promise<void>;

  constructor(opts: HttpOptions) {
    this.fetchImpl = opts.fetch ?? ((...a) => globalThis.fetch(...a));
    this.tokens = createTokenProvider(opts.auth, this.fetchImpl);
    this.maxRetries = opts.maxRetries ?? 4;
    this.base = opts.retryBaseMs ?? 500;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Perform an authenticated request; returns the raw Response (already checked for errors). */
  async raw(url: string, init: RequestInitLite = {}): Promise<Response> {
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const token = await this.tokens.getToken();
      const res = await this.fetchImpl(url, {
        method: init.method ?? "GET",
        headers: { ...init.headers, authorization: `Bearer ${token}` },
        body: init.body as BodyInit | undefined,
      });
      if (res.ok) return res;
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        this.tokens.invalidate();
        continue;
      }
      const retryable = res.status === 429 || res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504;
      if (retryable && attempt < this.maxRetries) {
        const ra = Number(res.headers.get("retry-after"));
        const wait = Number.isFinite(ra) && ra > 0 ? ra * 1000 : this.base * 2 ** attempt;
        await res.text().catch(() => "");
        await this.sleep(wait);
        continue;
      }
      const text = await res.text().catch(() => "");
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        /* keep text */
      }
      const msg =
        (body as { error?: { message?: string } })?.error?.message ?? (typeof body === "string" ? body.slice(0, 300) : "request failed");
      throw new GoogleApiError(`Google API ${res.status}: ${msg} (${init.method ?? "GET"} ${url.split("?")[0]})`, res.status, body);
    }
  }

  async json<T>(url: string, init: RequestInitLite = {}): Promise<T> {
    const res = await this.raw(url, init);
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  }

  postJson<T>(url: string, body: unknown, method = "POST"): Promise<T> {
    return this.json<T>(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  }
}
