import type { GenericTranslation } from "@generic-translation/core";
import {
  baseId, buildTranslatedDocument, draftId, METADATA_TYPE, metadataIds, translatedId, upsertMetadata,
  type DocumentLayout, type I18nModel,
} from "./core/documents.js";
import { localizedCoverage, mergeLocalized, pickLocalized } from "./core/localized.js";
import { genericTranslationTranslator, translateTree } from "./core/translate.js";
import type { SchemaLike, Translator, Warning } from "./core/types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

export * from "./core/index.js";

/** The slice of `@sanity/client` this package uses; a real `SanityClient` satisfies it. */
export interface SanityClientLike {
  fetch(query: string, params?: any): Promise<any>;
  getDocuments(ids: string[]): Promise<any[]>;
  transaction(): TransactionLike;
}
export interface TransactionLike {
  createOrReplace(doc: any): TransactionLike;
  createIfNotExists(doc: any): TransactionLike;
  patch(id: string, ops: any): TransactionLike;
  delete(id: string): TransactionLike;
  commit(opts?: any): Promise<unknown>;
}

export interface TranslateDocumentOptions {
  /** Target locales (the source locale, if present, is ignored). */
  locales: string[];
  /** Locale the content is written in. Default `en`. */
  sourceLocale?: string;
  /** `document` (sibling documents, default) or `field` (`{en, es}` objects / `internationalizedArray`). */
  model?: I18nModel;
  /** Document model only: `metadata` (default) also maintains `translation.metadata` documents. */
  layout?: DocumentLayout;
  /** Field holding the language on translated documents. Default `language`. */
  languageField?: string;
  /** Translate with this function, or with a Generic Translation client. One of the two is required. */
  translator?: Translator;
  genericTranslation?: Pick<GenericTranslation, "translateMany">;
  /** Compiled schema (Studio `useSchema()`) or `schemaFromTypes([...])`. Without it, a conservative heuristic is used. */
  schema?: SchemaLike;
  /** What to do when a translation already exists. Default `skip`. */
  existing?: "skip" | "overwrite";
  /** Write published documents instead of drafts. Default false (translations land as drafts for review). */
  publish?: boolean;
  /** Use only the published version of the source, ignoring a newer draft. */
  publishedOnly?: boolean;
  skipFields?: string[];
  /** Fail on the first bad unit instead of keeping the source text for it. */
  strict?: boolean;
  /** Compute and return the result without writing. */
  dryRun?: boolean;
  onProgress?: (e: { locale: string; done: number; total: number }) => void;
}

export interface LocaleResult {
  locale: string;
  status: "created" | "updated" | "skipped" | "failed";
  /** Id of the document written (documents model) or patched (field model). */
  documentId?: string;
  units: number;
  warnings: Warning[];
  error?: string;
}

export interface TranslateDocumentResult {
  sourceId: string;
  results: LocaleResult[];
}

function pickTranslator(opts: TranslateDocumentOptions): Translator {
  if (opts.translator) return opts.translator;
  if (opts.genericTranslation) return genericTranslationTranslator(opts.genericTranslation);
  throw new Error("translateDocument needs `translator` or `generic-translation`");
}

async function loadSource(client: SanityClientLike, id: string, publishedOnly?: boolean) {
  const [draft, published] = await client.getDocuments([draftId(id), baseId(id)]);
  const doc = publishedOnly ? published : (draft ?? published);
  if (!doc) throw new Error(`Document ${baseId(id)} not found`);
  return { doc, draft: draft ?? null, published: published ?? null };
}

async function loadMetadata(client: SanityClientLike, id: string) {
  const meta = await client.fetch(`*[_type == "${METADATA_TYPE}" && references($id)][0]`, { id: baseId(id) });
  return (meta as Record<string, any> | null) ?? null;
}

/**
 * Translate one Sanity document into `opts.locales` and write the result. Works in scripts, webhooks and the Studio
 * (the document action calls this with the Studio's client).
 */
export async function translateDocument(
  client: SanityClientLike,
  id: string,
  opts: TranslateDocumentOptions,
): Promise<TranslateDocumentResult> {
  const sourceLocale = opts.sourceLocale ?? "en";
  const locales = [...new Set(opts.locales)].filter((l) => l !== sourceLocale);
  const translator = pickTranslator(opts);
  const { doc, draft, published } = await loadSource(client, id, opts.publishedOnly);
  return (opts.model ?? "document") === "field"
    ? translateFieldLevel(client, doc, draft, published, locales, sourceLocale, translator, opts)
    : translateDocumentLevel(client, doc, locales, sourceLocale, translator, opts);
}

async function translateDocumentLevel(
  client: SanityClientLike,
  source: Record<string, any>,
  locales: string[],
  sourceLocale: string,
  translator: Translator,
  opts: TranslateDocumentOptions,
): Promise<TranslateDocumentResult> {
  const sid = baseId(source._id);
  const layout = opts.layout ?? "metadata";
  const languageField = opts.languageField ?? "language";
  const meta = layout === "metadata" ? await loadMetadata(client, sid) : null;
  const known = metadataIds(meta);
  const results: LocaleResult[] = [];
  const written: { language: string; id: string }[] = [];
  const tx = client.transaction();
  let ops = 0;

  for (const locale of locales) {
    const publishedTarget = known[locale] ?? translatedId(sid, locale);
    try {
      const [dExisting, pExisting] = await client.getDocuments([draftId(publishedTarget), publishedTarget]);
      const exists = Boolean(dExisting ?? pExisting);
      if (exists && (opts.existing ?? "skip") === "skip") {
        results.push({ locale, status: "skipped", documentId: publishedTarget, units: 0, warnings: [] });
        written.push({ language: locale, id: publishedTarget });
        continue;
      }
      const { doc: translated, units, warnings } = await translateTree(source, {
        translator,
        targetLocale: locale,
        schema: opts.schema,
        languageField,
        skipFields: opts.skipFields,
        strict: opts.strict,
        onProgress: (done, total) => opts.onProgress?.({ locale, done, total }),
      });
      const targetId = opts.publish ? publishedTarget : draftId(publishedTarget);
      const out = buildTranslatedDocument({ ...translated, _id: targetId }, { id: targetId, locale, languageField });
      if (!opts.dryRun) {
        tx.createOrReplace(out);
        if (opts.publish && dExisting) tx.delete(draftId(publishedTarget));
        ops++;
      }
      written.push({ language: locale, id: publishedTarget });
      results.push({ locale, status: exists ? "updated" : "created", documentId: targetId, units: units.length, warnings });
    } catch (err) {
      results.push({ locale, status: "failed", units: 0, warnings: [], error: (err as Error).message });
    }
  }

  if (layout === "metadata" && !opts.dryRun && written.length > 0 && ops > 0) {
    tx.createOrReplace(
      upsertMetadata(meta, { sourceId: sid, sourceLocale, docType: String(source._type), translations: written }),
    );
  }
  if (!opts.dryRun && ops > 0) await tx.commit({ visibility: "async" });
  return { sourceId: sid, results };
}

async function translateFieldLevel(
  client: SanityClientLike,
  source: Record<string, any>,
  draft: Record<string, any> | null,
  published: Record<string, any> | null,
  locales: string[],
  sourceLocale: string,
  translator: Translator,
  opts: TranslateDocumentOptions,
): Promise<TranslateDocumentResult> {
  const sid = baseId(source._id);
  const overwrite = opts.existing === "overwrite";
  const lo = { sourceLocale, locales: [...locales, sourceLocale] };
  let current: Record<string, any> = source;
  const results: LocaleResult[] = [];
  const touched = new Set<string>();

  for (const locale of locales) {
    try {
      const pick = pickLocalized(current, {
        ...lo,
        ...(overwrite ? {} : { missingIn: locale }),
        schema: opts.schema,
        typeName: String(source._type),
      });
      if (!pick) {
        results.push({ locale, status: "skipped", documentId: sid, units: 0, warnings: [] });
        continue;
      }
      const { doc: tr, units, warnings } = await translateTree(pick, {
        translator,
        targetLocale: locale,
        typeName: String(source._type),
        skipFields: opts.skipFields,
        strict: opts.strict,
        onProgress: (done, total) => opts.onProgress?.({ locale, done, total }),
      });
      const merged = mergeLocalized(current, tr, locale, { ...lo, overwrite });
      for (const k of Object.keys(merged.doc)) if (!k.startsWith("_") && merged.doc[k] !== current[k]) touched.add(k);
      current = merged.doc;
      results.push({
        locale,
        status: merged.written > 0 ? "updated" : "skipped",
        documentId: sid,
        units: units.length,
        warnings,
      });
    } catch (err) {
      results.push({ locale, status: "failed", documentId: sid, units: 0, warnings: [], error: (err as Error).message });
    }
  }

  if (!opts.dryRun && touched.size > 0) {
    const set: Record<string, any> = {};
    for (const k of touched) set[k] = current[k];
    const tx = client.transaction();
    const targetId = opts.publish ? sid : draftId(sid);
    let rev: string | undefined;
    if (!opts.publish && !draft && published) {
      const { _rev, _updatedAt, _createdAt, ...rest } = published;
      void _rev; void _updatedAt; void _createdAt;
      tx.createIfNotExists({ ...rest, _id: targetId });
    } else {
      rev = (opts.publish ? published : draft)?._rev;
    }
    tx.patch(targetId, { set, ...(rev ? { ifRevisionID: rev } : {}) });
    await tx.commit({ visibility: "async" });
  }
  return { sourceId: sid, results };
}

export interface LocaleStatus {
  locale: string;
  state: "missing" | "draft" | "published" | "partial";
  /** Documents model: id of the translated document. */
  documentId?: string;
  /** Field model: translated fields / total fields. */
  done?: number;
  total?: number;
  /** Documents model: the source was edited after the translation. */
  outdated?: boolean;
  updatedAt?: string;
}

export async function getTranslationStatus(
  client: SanityClientLike,
  id: string,
  opts: { locales: string[]; sourceLocale?: string; model?: I18nModel; layout?: DocumentLayout },
): Promise<LocaleStatus[]> {
  const sourceLocale = opts.sourceLocale ?? "en";
  const locales = opts.locales.filter((l) => l !== sourceLocale);
  const { doc } = await loadSource(client, id);
  if ((opts.model ?? "document") === "field") {
    const cov = localizedCoverage(doc, { sourceLocale, locales: [...locales, sourceLocale] });
    return locales.map((locale) => {
      const c = cov[locale] ?? { total: 0, done: 0 };
      const state = c.total === 0 || c.done === 0 ? "missing" : c.done < c.total ? "partial" : "published";
      return { locale, state, done: c.done, total: c.total };
    });
  }
  const known = (opts.layout ?? "metadata") === "metadata" ? metadataIds(await loadMetadata(client, id)) : {};
  const out: LocaleStatus[] = [];
  for (const locale of locales) {
    const pid = known[locale] ?? translatedId(id, locale);
    const [d, p] = await client.getDocuments([draftId(pid), pid]);
    const t = d ?? p;
    if (!t) {
      out.push({ locale, state: "missing" });
      continue;
    }
    out.push({
      locale,
      state: d ? "draft" : "published",
      documentId: t._id,
      updatedAt: t._updatedAt,
      outdated: Boolean(t._updatedAt && doc._updatedAt && t._updatedAt < doc._updatedAt),
    });
  }
  return out;
}
