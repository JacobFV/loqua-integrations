import type { DocumentLayout, I18nModel } from "../core/documents.js";

export interface GenericTranslationLocale {
  id: string;
  title?: string;
}

export interface GenericTranslationProxyConfig {
  /** Base URL of your proxy; it must mirror Generic Translation's `/v1/...` routes and add the API key server-side. */
  url: string;
  /** Extra headers for proxy requests (e.g. your own auth). Called per request. */
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
}

export interface GenericTranslationPluginConfig {
  /** Target (and source) locales offered in the picker. */
  locales: (string | GenericTranslationLocale)[];
  /** Locale the content is authored in. Default `en`. */
  sourceLocale?: string;
  /** `document` (sibling documents, default) or `field` (`{en, es}` / `internationalizedArray` values). */
  model?: I18nModel;
  /** Document model only: `metadata` (default) also keeps `translation.metadata` documents. */
  layout?: DocumentLayout;
  /** Language field on translated documents. Default `language`. */
  languageField?: string;
  /** Document types that get the action and appear in the tool. Default: every type that is not a system type. */
  documentTypes?: string[];
  /** Field names never translated. */
  skipFields?: string[];
  /** Write published documents instead of drafts. Default false. */
  publish?: boolean;
  /** Sanity API version for the Studio client. */
  apiVersion?: string;
  genericTranslation?: {
    projectId?: string;
    baseUrl?: string;
    /** Namespace of the secrets document (`secrets.<namespace>`). Default `generic-translation`. */
    secretsNamespace?: string;
    /** Route requests through your own proxy instead of holding the API key in the Studio. */
    proxy?: GenericTranslationProxyConfig;
    /**
     * Hard-code an API key. This ships the key to every browser that loads the Studio bundle; only for local
     * development. Prefer the secrets document or a proxy.
     */
    apiKey?: string;
  };
}

export const DEFAULT_API_VERSION = "2025-02-19";

export function normalizeLocales(locales: GenericTranslationPluginConfig["locales"]): GenericTranslationLocale[] {
  return locales.map((l) => (typeof l === "string" ? { id: l, title: l } : { id: l.id, title: l.title ?? l.id }));
}
