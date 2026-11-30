import { GenericTranslation } from "@generic-translation/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useClient } from "sanity";
import { DEFAULT_API_VERSION, type GenericTranslationPluginConfig } from "./config.js";

export interface GenericTranslationSecrets {
  apiKey?: string;
  projectId?: string;
}

/** Same storage convention as `@sanity/studio-secrets`: document `secrets.<namespace>`, type `pluginSecrets`. */
export function secretsDocId(namespace: string): string {
  return `secrets.${namespace}`;
}

export function useGenericTranslationSecrets(config: GenericTranslationPluginConfig) {
  const namespace = config.genericTranslation?.secretsNamespace ?? "generic-translation";
  const client = useClient({ apiVersion: config.apiVersion ?? DEFAULT_API_VERSION });
  const [state, setState] = useState<{ loading: boolean; secrets?: GenericTranslationSecrets; error?: string }>({ loading: true });

  const load = useCallback(() => {
    client
      .getDocument(secretsDocId(namespace))
      .then((doc) => setState({ loading: false, secrets: ((doc as { secrets?: GenericTranslationSecrets } | undefined)?.secrets) ?? {} }))
      .catch((e: Error) => setState({ loading: false, secrets: {}, error: e.message }));
  }, [client, namespace]);
  useEffect(load, [load]);

  const save = useCallback(
    async (secrets: GenericTranslationSecrets) => {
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

export type GenericTranslationConnection =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "ready"; genericTranslation: GenericTranslation; source: "proxy" | "secrets" | "config" };

/** Resolve a Generic Translation client: proxy first, then a config key, then the secrets document. */
export function useGenericTranslation(config: GenericTranslationPluginConfig): GenericTranslationConnection {
  const { loading, secrets } = useGenericTranslationSecrets(config);
  const lc = config.genericTranslation;
  return useMemo<GenericTranslationConnection>(() => {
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
        genericTranslation: new GenericTranslation({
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
        genericTranslation: new GenericTranslation({ apiKey: lc.apiKey, ...(lc.baseUrl ? { baseUrl: lc.baseUrl } : {}), ...(lc.projectId ? { projectId: lc.projectId } : {}) }),
      };
    }
    if (loading) return { status: "loading" };
    if (secrets?.apiKey) {
      const projectId = lc?.projectId ?? secrets.projectId;
      return {
        status: "ready",
        source: "secrets",
        genericTranslation: new GenericTranslation({
          apiKey: secrets.apiKey,
          ...(lc?.baseUrl ? { baseUrl: lc.baseUrl } : {}),
          ...(projectId ? { projectId } : {}),
        }),
      };
    }
    return { status: "missing" };
  }, [lc, loading, secrets]);
}
