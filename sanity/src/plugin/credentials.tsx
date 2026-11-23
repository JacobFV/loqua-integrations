import { Loqua } from "@loqua/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useClient } from "sanity";
import { DEFAULT_API_VERSION, type LoquaPluginConfig } from "./config.js";

export interface LoquaSecrets {
  apiKey?: string;
  projectId?: string;
}

/** Same storage convention as `@sanity/studio-secrets`: document `secrets.<namespace>`, type `pluginSecrets`. */
export function secretsDocId(namespace: string): string {
  return `secrets.${namespace}`;
}

export function useLoquaSecrets(config: LoquaPluginConfig) {
  const namespace = config.loqua?.secretsNamespace ?? "loqua";
  const client = useClient({ apiVersion: config.apiVersion ?? DEFAULT_API_VERSION });
  const [state, setState] = useState<{ loading: boolean; secrets?: LoquaSecrets; error?: string }>({ loading: true });

  const load = useCallback(() => {
    client
      .getDocument(secretsDocId(namespace))
      .then((doc) => setState({ loading: false, secrets: ((doc as { secrets?: LoquaSecrets } | undefined)?.secrets) ?? {} }))
      .catch((e: Error) => setState({ loading: false, secrets: {}, error: e.message }));
  }, [client, namespace]);
  useEffect(load, [load]);

  const save = useCallback(
    async (secrets: LoquaSecrets) => {
      const id = secretsDocId(namespace);
      await client
        .transaction()
        .createIfNotExists({ _id: id, _type: "pluginSecrets" })
        .patch(id, { set: { secrets } })
        .commit();
      setState({ loading: false, secrets });
    },
    [client, namespace],
  );
  return { ...state, save };
}

export type LoquaConnection =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "ready"; loqua: Loqua; source: "proxy" | "secrets" | "config" };

/** Resolve a Loqua client: proxy first, then a config key, then the secrets document. */
export function useLoqua(config: LoquaPluginConfig): LoquaConnection {
  const { loading, secrets } = useLoquaSecrets(config);
  const lc = config.loqua;
  return useMemo<LoquaConnection>(() => {
    if (lc?.proxy) {
      const proxy = lc.proxy;
      const proxied: typeof fetch = async (input, init) => {
        const extra = (await proxy.headers?.()) ?? {};
        const headers = new Headers(init?.headers);
        // the proxy owns the real credential
        headers.delete("authorization");
        for (const [k, v] of Object.entries(extra)) headers.set(k, v);
        return fetch(input, { ...init, headers, credentials: "include" });
      };
      return {
        status: "ready",
        source: "proxy",
        loqua: new Loqua({
          baseUrl: proxy.url,
          apiKey: "proxy",
          fetch: proxied,
          ...(lc.projectId ? { projectId: lc.projectId } : {}),
        }),
      };
    }
    if (lc?.apiKey) {
      return {
        status: "ready",
        source: "config",
        loqua: new Loqua({ apiKey: lc.apiKey, ...(lc.baseUrl ? { baseUrl: lc.baseUrl } : {}), ...(lc.projectId ? { projectId: lc.projectId } : {}) }),
      };
    }
    if (loading) return { status: "loading" };
    if (secrets?.apiKey) {
      const projectId = lc?.projectId ?? secrets.projectId;
      return {
        status: "ready",
        source: "secrets",
        loqua: new Loqua({
          apiKey: secrets.apiKey,
          ...(lc?.baseUrl ? { baseUrl: lc.baseUrl } : {}),
          ...(projectId ? { projectId } : {}),
        }),
      };
    }
    return { status: "missing" };
  }, [lc, loading, secrets]);
}
