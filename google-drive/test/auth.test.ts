import { describe, expect, it } from "vitest";
import { GoogleHttp, createTokenProvider, signServiceAccountJwt, translateDriveFile } from "../src/index.js";
import { FakeGoogle, fakeFetch, M } from "./fake/google.js";
import { FakeGenericTranslation } from "./fake/generic-translation.js";
import { makeDoc } from "./fake/docmodel.js";

async function keypair() {
  const kp = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
  let bin = "";
  for (const b of der) bin += String.fromCharCode(b);
  const b64 = btoa(bin).replace(/(.{64})/g, "$1\n");
  return { pem: `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n`, publicKey: kp.publicKey };
}
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

describe("service-account auth", () => {
  it("signs a verifiable RS256 JWT with the documented claims", async () => {
    const { pem, publicKey } = await keypair();
    const jwt = await signServiceAccountJwt({
      key: { client_email: "sa@proj.iam.gserviceaccount.com", private_key: pem, private_key_id: "kid1" },
      scopes: ["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/documents"],
      subject: "boss@example.com",
      now: 1_700_000_000,
    });
    const [h, c, s] = jwt.split(".") as [string, string, string];
    expect(JSON.parse(new TextDecoder().decode(unb64(h)))).toEqual({ alg: "RS256", typ: "JWT", kid: "kid1" });
    expect(JSON.parse(new TextDecoder().decode(unb64(c)))).toEqual({
      iss: "sa@proj.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/documents",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_700_000_000,
      exp: 1_700_003_600,
      sub: "boss@example.com",
    });
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, unb64(s), new TextEncoder().encode(`${h}.${c}`));
    expect(ok).toBe(true);
    expect(jwt).not.toMatch(/[+/=]/);
  });

  it("exchanges the assertion (jwt-bearer grant), caches the token, refreshes near expiry", async () => {
    const { pem } = await keypair();
    const calls: string[] = [];
    let n = 0;
    const f: typeof fetch = async (url, init) => {
      calls.push(`${url}|${init!.body}`);
      return new Response(JSON.stringify({ access_token: `t${++n}`, expires_in: 3600 }), { status: 200 });
    };
    let now = 1_000_000;
    const p = createTokenProvider({ serviceAccount: { client_email: "a@b", private_key: pem } }, f, () => now);
    expect(await p.getToken()).toBe("t1");
    expect(await p.getToken()).toBe("t1");
    expect(calls.length).toBe(1);
    const body = new URLSearchParams(calls[0]!.split("|")[1]);
    expect(body.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    expect(body.get("assertion")!.split(".").length).toBe(3);
    expect(calls[0]).toMatch(/^https:\/\/oauth2\.googleapis\.com\/token\|/);
    now += 3_600_000 - 30_000; // within the 60s refresh margin
    expect(await p.getToken()).toBe("t2");
    p.invalidate();
    expect(await p.getToken()).toBe("t3");
  });

  it("surfaces token-exchange failures", async () => {
    const { pem } = await keypair();
    const f: typeof fetch = async () => new Response('{"error":"invalid_grant"}', { status: 400 });
    const p = createTokenProvider({ serviceAccount: { client_email: "a@b", private_key: pem } }, f);
    await expect(p.getToken()).rejects.toThrow(/invalid_grant/);
  });

  it("drives a full translation with service-account credentials against the fake", async () => {
    const { pem } = await keypair();
    const g = new FakeGoogle();
    const src = g.add({ name: "Doc", mimeType: M.doc, doc: makeDoc([{ p: "Hello" }]) });
    const [r] = await translateDriveFile({
      fileId: src.id,
      auth: { serviceAccount: { client_email: "sa@x", private_key: pem } },
      genericTranslation: new FakeGenericTranslation(),
      locales: ["es"],
      fetch: fakeFetch(g),
    });
    expect(r!.action).toBe("created");
    expect(g.tokenIssued).toBe(1);
  });
});

describe("http", () => {
  it("honours Retry-After and gives up after maxRetries with a GoogleApiError", async () => {
    let calls = 0;
    const waits: number[] = [];
    const f: typeof fetch = async () => {
      calls++;
      return new Response('{"error":{"message":"slow down"}}', { status: 429, headers: { "retry-after": "2" } });
    };
    const http = new GoogleHttp({ auth: { accessToken: "x" }, fetch: f, maxRetries: 2, sleep: async (ms) => void waits.push(ms) });
    await expect(http.json("https://example.com/x")).rejects.toMatchObject({ name: "GoogleApiError", status: 429 });
    expect(calls).toBe(3);
    expect(waits).toEqual([2000, 2000]);
  });

  it("does not retry 4xx other than 401/429", async () => {
    let calls = 0;
    const f: typeof fetch = async () => (calls++, new Response("{}", { status: 404 }));
    const http = new GoogleHttp({ auth: { accessToken: "x" }, fetch: f });
    await expect(http.json("https://example.com/x")).rejects.toThrow(/404/);
    expect(calls).toBe(1);
  });
});
