/* eslint-disable @typescript-eslint/no-explicit-any */

export type I18nModel = "document" | "field";
/** `sibling`: `<id>__i18n_<locale>` documents only. `metadata`: also maintain `translation.metadata` documents. */
export type DocumentLayout = "sibling" | "metadata";

export const METADATA_TYPE = "translation.metadata";

export const baseId = (id: string): string => id.replace(/^drafts\./, "");
export const draftId = (id: string): string => `drafts.${baseId(id)}`;
export const isDraftId = (id: string): boolean => id.startsWith("drafts.");

/** Deterministic id of the translated sibling document (published form). */
export function translatedId(sourceId: string, locale: string): string {
  return `${baseId(sourceId)}__i18n_${locale}`;
}

/** Recognise an id made by {@link translatedId}. */
export function parseTranslatedId(id: string): { sourceId: string; locale: string } | null {
  const m = /^(?:drafts\.)?(.+)__i18n_([^_].*)$/.exec(id);
  return m ? { sourceId: m[1]!, locale: m[2]! } : null;
}

const SYSTEM_FIELDS = ["_rev", "_createdAt", "_updatedAt"];

/** Turn a translated copy of the source into a new document for `locale`. */
export function buildTranslatedDocument(
  translated: Record<string, any>,
  opts: { id: string; locale: string; languageField?: string },
): Record<string, any> {
  const doc: Record<string, any> = { ...translated };
  for (const f of SYSTEM_FIELDS) delete doc[f];
  doc._id = opts.id;
  doc[opts.languageField ?? "language"] = opts.locale;
  return doc;
}

export interface MetadataTranslation {
  language: string;
  /** Published id of the translated document. */
  id: string;
}

/**
 * Create or extend a `translation.metadata` document in the layout used by `@sanity/document-internationalization`
 * (v6): `translations[]` items of type `internationalizedArrayReferenceValue` with a `language` and a weak
 * reference in `value`, plus `schemaTypes`.
 */
export function upsertMetadata(
  existing: Record<string, any> | null | undefined,
  args: { sourceId: string; sourceLocale: string; docType: string; translations: MetadataTranslation[] },
): Record<string, any> {
  const doc: Record<string, any> = existing
    ? { ...existing }
    : { _id: `${METADATA_TYPE}.${baseId(args.sourceId)}`, _type: METADATA_TYPE, schemaTypes: [args.docType], translations: [] };
  const items: any[] = Array.isArray(doc.translations) ? [...doc.translations] : [];
  const langOf = (i: any) => (typeof i.language === "string" ? i.language : i._key);
  const put = (language: string, id: string) => {
    const value = { _type: "reference", _ref: id, _weak: true, _strengthenOnPublish: { type: args.docType } };
    const idx = items.findIndex((i) => langOf(i) === language);
    if (idx >= 0) items[idx] = { ...items[idx], value };
    else items.push({ _key: language, _type: "internationalizedArrayReferenceValue", language, value });
  };
  put(args.sourceLocale, baseId(args.sourceId));
  for (const t of args.translations) put(t.language, baseId(t.id));
  doc.translations = items;
  const types: string[] = Array.isArray(doc.schemaTypes) ? doc.schemaTypes : [];
  doc.schemaTypes = types.includes(args.docType) ? types : [...types, args.docType];
  return doc;
}

/** Map language -> referenced document id for a metadata document. */
export function metadataIds(meta: Record<string, any> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of meta?.translations ?? []) {
    const lang = typeof i.language === "string" ? i.language : i._key;
    const ref = i.value?._ref;
    if (lang && typeof ref === "string") out[lang] = ref;
  }
  return out;
}
