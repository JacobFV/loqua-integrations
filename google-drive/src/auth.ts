/** Auth for Google APIs using only fetch + WebCrypto (works in Node 20+ and Workers). */

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";
export const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";

/** The fields of a service-account JSON key file that are needed to mint tokens. */
export interface ServiceAccountKey {
  client_email: string;
  private_key: string;
  private_key_id?: string;
  token_uri?: string;
}

export type DriveAuth =
  | { accessToken: string | (() => string | Promise<string>) }
  | {
      serviceAccount: ServiceAccountKey;
      /** Workspace user to impersonate (domain-wide delegation). */
      subject?: string;
      /** Defaults to the full `drive` scope. */
      scopes?: string[];
    };

export interface TokenProvider {
  getToken(): Promise<string>;
  /** Forget any cached token (called after a 401). */
  invalidate(): void;
}

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function pemToDer(pem: string): ArrayBuffer {
  const body = pem
    .replace(/-----BEGIN [A-Z ]+-----/g, "")
    .replace(/-----END [A-Z ]+-----/g, "")
    .replace(/\s+/g, "");
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export interface SignJwtOptions {
  key: ServiceAccountKey;
  scopes: string[];
  subject?: string;
  /** Unix seconds; injectable for tests. */
  now?: number;
  /** Lifetime in seconds (Google allows at most 3600). */
  lifetime?: number;
}

/** Build and sign (RS256) the JWT assertion for the service-account OAuth flow. */
export async function signServiceAccountJwt(opts: SignJwtOptions): Promise<string> {
  const iat = opts.now ?? Math.floor(Date.now() / 1000);
  const header: Record<string, string> = { alg: "RS256", typ: "JWT" };
  if (opts.key.private_key_id) header.kid = opts.key.private_key_id;
  const claims: Record<string, string | number> = {
    iss: opts.key.client_email,
    scope: opts.scopes.join(" "),
    aud: opts.key.token_uri ?? DEFAULT_TOKEN_URI,
    iat,
    exp: iat + Math.min(opts.lifetime ?? 3600, 3600),
  };
  if (opts.subject) claims.sub = opts.subject;
  const signingInput = `${b64url(utf8(JSON.stringify(header)))}.${b64url(utf8(JSON.stringify(claims)))}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(opts.key.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, utf8(signingInput) as BufferSource);
  return `${signingInput}.${b64url(new Uint8Array(sig))}`;
}

export function createTokenProvider(auth: DriveAuth, fetchImpl: typeof fetch, now: () => number = Date.now): TokenProvider {
  if ("accessToken" in auth) {
    const src = auth.accessToken;
    return {
      async getToken() {
        return typeof src === "function" ? await src() : src;
      },
      invalidate() {},
    };
  }
  let cached: { token: string; expiresAt: number } | undefined;
  let inflight: Promise<string> | undefined;
  const scopes = auth.scopes ?? [DRIVE_SCOPE];
  return {
    invalidate() {
      cached = undefined;
    },
    async getToken() {
      if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
      if (inflight) return inflight;
      inflight = (async () => {
        const opts: SignJwtOptions = { key: auth.serviceAccount, scopes, now: Math.floor(now() / 1000) };
        if (auth.subject) opts.subject = auth.subject;
        const assertion = await signServiceAccountJwt(opts);
        const res = await fetchImpl(auth.serviceAccount.token_uri ?? DEFAULT_TOKEN_URI, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion,
          }).toString(),
        });
        const text = await res.text();
        if (!res.ok) throw new Error(`Google token exchange failed (${res.status}): ${text.slice(0, 300)}`);
        const json = JSON.parse(text) as { access_token?: string; expires_in?: number };
        if (!json.access_token) throw new Error("Google token exchange returned no access_token");
        cached = { token: json.access_token, expiresAt: now() + (json.expires_in ?? 3600) * 1000 };
        return cached.token;
      })();
      try {
        return await inflight;
      } finally {
        inflight = undefined;
      }
    },
  };
}
