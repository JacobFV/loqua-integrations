import type { StoryblokClient } from "./client.js";
import { translateStory, type StoryResult, type TranslateStoryOptions } from "./translate.js";

const enc = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** HMAC-SHA1 of the raw body, lowercase hex: what Storyblok puts in `webhook-signature`. */
export async function signWebhookBody(secret: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(rawBody)));
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyWebhookSignature(secret: string, rawBody: string, signature: string | null | undefined): Promise<boolean> {
  if (!signature) return false;
  return safeEqual(await signWebhookBody(secret, rawBody), signature.trim().toLowerCase());
}

/** Payload of a story webhook (`action` is e.g. "published", "unpublished", "deleted", "moved"). */
export interface StoryblokWebhookEvent {
  text?: string;
  action: string;
  space_id?: number;
  story_id?: number;
  full_slug?: string;
  [key: string]: unknown;
}

export interface WebhookHandlerOptions extends Omit<TranslateStoryOptions, "story" | "client"> {
  client: StoryblokClient;
  /** The webhook secret configured in Storyblok. Required: unsigned requests are rejected. */
  secret: string;
  /** Actions that trigger a translation (default `["published"]`). */
  actions?: string[];
  /**
   * Run translation in the background and answer 202 immediately. On Workers pass
   * `(p) => ctx.waitUntil(p)`. By default the response waits for the translation.
   */
  waitUntil?: (promise: Promise<unknown>) => void;
  onResult?: (result: StoryResult, event: StoryblokWebhookEvent) => void;
  onError?: (error: Error, event: StoryblokWebhookEvent) => void;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/**
 * Build a Fetch-API handler `(request) => Response` for Storyblok's story
 * webhooks. Works in Node 20+ (wrap with your server), Workers, Deno, Bun.
 *
 * Loop safety: translating writes to the story; with `publish: true` that
 * would fire another "published" webhook. Writes are skipped when the result
 * is identical to what is stored, so the loop ends after one extra round, and
 * folder-mode output (stories inside a target language folder) is ignored.
 */
export function createStoryblokWebhookHandler(opts: WebhookHandlerOptions): (request: Request) => Promise<Response> {
  if (!opts.secret) throw new Error("createStoryblokWebhookHandler: `secret` is required");
  const actions = opts.actions ?? ["published"];
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") return json(405, { error: "method_not_allowed" });
    const raw = await request.text();
    const ok = await verifyWebhookSignature(opts.secret, raw, request.headers.get("webhook-signature"));
    if (!ok) return json(401, { error: "invalid_signature" });
    let event: StoryblokWebhookEvent;
    try {
      event = JSON.parse(raw);
    } catch {
      return json(400, { error: "invalid_json" });
    }
    if (!actions.includes(event.action)) return json(200, { ignored: "action", action: event.action });
    if (typeof event.story_id !== "number") return json(200, { ignored: "no_story" });
    if (event.space_id !== undefined && String(event.space_id) !== opts.client.spaceId) return json(200, { ignored: "other_space" });
    const mode = opts.mode ?? "field";
    if (event.full_slug && mode === "folder" && opts.locales.some((l) => event.full_slug === l || event.full_slug!.startsWith(`${l}/`))) {
      return json(200, { ignored: "translated_story" });
    }
    const { secret: _s, actions: _a, waitUntil, onResult, onError, ...rest } = opts;
    let failure: Error | undefined;
    const work = translateStory({ ...rest, story: event.story_id })
      .then((r) => onResult?.(r, event))
      .catch((e) => {
        failure = e as Error;
        onError?.(failure, event);
      });
    if (waitUntil) {
      waitUntil(work);
      return json(202, { accepted: true, story_id: event.story_id });
    }
    await work;
    if (failure) return json(500, { error: "translation_failed", message: failure.message });
    return json(200, { translated: true, story_id: event.story_id });
  };
}
