import { resolveType, fieldNode, findField, findMember, type TypeInfo } from "./schema.js";
import type { SchemaLike } from "./types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

export type LocalizedKind = "array" | "object";

export interface LocalizedOptions {
  sourceLocale: string;
  locales: string[];
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
/** Keys that look like a locale code even when not configured (`es`, `pt-BR`, `zh_Hant`). */
const LOCALE_KEY = /^[a-z]{2}(?:[-_][A-Za-z]{2,4})?$/;
const IA_TYPE = /^internationalizedArray.*Value$/;

/**
 * Is `value` a field-level localized value?
 * - `internationalizedArray`: `[{ _key, _type: "internationalizedArrayStringValue", language?, value }]`
 * - object style (`localeString`, `{ en: "…", es: "…" }`): every non-underscore key is a configured locale.
 */
export function detectLocalized(value: unknown, o: LocalizedOptions): LocalizedKind | null {
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every((i) => isObj(i) && typeof i._type === "string" && IA_TYPE.test(i._type))) return "array";
    return null;
  }
  if (isObj(value)) {
    const keys = Object.keys(value).filter((k) => !k.startsWith("_"));
    if (keys.length === 0) return null;
    const allowed = new Set([...o.locales, o.sourceLocale]);
    if (keys.includes(o.sourceLocale) && keys.every((k) => allowed.has(k) || LOCALE_KEY.test(k))) return "object";
  }
  return null;
}

const itemLang = (item: any): string => (typeof item.language === "string" ? item.language : item._key);

export function getLocalizedValue(value: unknown, kind: LocalizedKind, locale: string): unknown {
  if (kind === "array") return (value as any[]).find((i) => itemLang(i) === locale)?.value;
  return (value as any)[locale];
}

const isEmptyish = (v: unknown): boolean =>
  v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

/** Set (a copy of) the localized value for `locale`, matching the storage style already in use. */
export function setLocalizedValue(value: unknown, kind: LocalizedKind, locale: string, next: unknown): unknown {
  if (kind === "object") return { ...(value as object), [locale]: next };
  const arr = value as any[];
  const i = arr.findIndex((it) => itemLang(it) === locale);
  const sample = arr[0];
  const withLanguage = "language" in sample;
  if (i >= 0) {
    const copy = arr.slice();
    copy[i] = { ...arr[i], value: next };
    return copy;
  }
  return [
    ...arr,
    { _key: locale, _type: sample._type, ...(withLanguage ? { language: locale } : {}), value: next },
  ];
}

export interface PickOptions extends LocalizedOptions {
  /** If set, leaves that already have a non-empty value in this locale are omitted. */
  missingIn?: string;
  schema?: SchemaLike;
  typeName?: string;
}

/**
 * Project a document down to the source-locale values of its localized fields. The result mirrors the document's
 * shape (keyed arrays keep `_key`s) so it can be translated as an ordinary tree and merged back with
 * {@link mergeLocalized}. Returns `undefined` when there is nothing to translate.
 */
export function pickLocalized(doc: Record<string, any>, o: PickOptions): Record<string, any> | undefined {
  const typeName = o.typeName ?? doc._type;
  const root = o.schema && typeof typeName === "string" ? o.schema.get(typeName) : undefined;
  const info = root ? resolveType(root, o.schema) : undefined;
  const res = pickNode(doc, info, o, true);
  return res === undefined ? undefined : res;
}

function pickNode(node: any, info: TypeInfo | undefined, o: PickOptions, root = false): any {
  if (info?.genericTranslationTranslate === false) return undefined;
  const kind = root ? null : detectLocalized(node, o);
  if (kind) {
    const v = getLocalizedValue(node, kind, o.sourceLocale);
    if (isEmptyish(v)) return undefined;
    if (o.missingIn && !isEmptyish(getLocalizedValue(node, kind, o.missingIn))) return undefined;
    return v;
  }
  if (Array.isArray(node)) {
    const items = node.map((item) => {
      if (!isObj(item) && !Array.isArray(item)) return undefined;
      const member = info ? findMember(info, item, o.schema) : undefined;
      const sub = member !== undefined ? resolveType(member, o.schema) : undefined;
      const p = pickNode(item, sub, o);
      if (p === undefined) return undefined;
      return isObj(p) && typeof (item as any)._key === "string" ? { ...p, _key: (item as any)._key } : p;
    });
    if (items.every((i) => i === undefined)) return undefined;
    return items.map((i) => (i === undefined ? null : i));
  }
  if (isObj(node)) {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith("_")) continue;
      let sub: TypeInfo | undefined;
      if (info?.fields) {
        const f = findField(info, k);
        if (f) sub = resolveType(fieldNode(f), o.schema);
      }
      const p = pickNode(v, sub, o);
      if (p !== undefined) out[k] = p;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return undefined;
}

export interface MergeResult<T> {
  doc: T;
  written: number;
}

/** Write a translated projection back into the document's localized fields for `locale`. */
export function mergeLocalized<T extends Record<string, any>>(
  doc: T,
  translated: Record<string, any>,
  locale: string,
  o: LocalizedOptions & { overwrite?: boolean },
): MergeResult<T> {
  let written = 0;
  const merge = (orig: any, tr: any): any => {
    if (tr === undefined || tr === null) return orig;
    const kind = detectLocalized(orig, o);
    if (kind) {
      const existing = getLocalizedValue(orig, kind, locale);
      if (!o.overwrite && !isEmptyish(existing)) return orig;
      written++;
      return setLocalizedValue(orig, kind, locale, tr);
    }
    if (Array.isArray(orig) && Array.isArray(tr)) {
      return orig.map((item, i) => {
        const keyed = typeof item?._key === "string" ? tr.find((t) => t && t._key === item._key) : tr[i];
        if (!keyed) return item;
        if (isObj(keyed) && typeof item?._key === "string") {
          const { _key, ...rest } = keyed;
          void _key;
          return merge(item, rest);
        }
        return merge(item, keyed);
      });
    }
    if (isObj(orig) && isObj(tr)) {
      const out = { ...orig };
      for (const k of Object.keys(tr)) if (k in orig) out[k] = merge(orig[k], tr[k]);
      return out;
    }
    return orig;
  };
  const doc2 = merge(doc, translated) as T;
  return { doc: doc2, written };
}

/** Per locale: how many localized fields exist in the source and how many of them have this locale filled. */
export function localizedCoverage(
  doc: Record<string, any>,
  o: LocalizedOptions,
): Record<string, { total: number; done: number }> {
  const out: Record<string, { total: number; done: number }> = {};
  for (const l of o.locales) if (l !== o.sourceLocale) out[l] = { total: 0, done: 0 };
  const visit = (node: any) => {
    const kind = detectLocalized(node, o);
    if (kind) {
      if (isEmptyish(getLocalizedValue(node, kind, o.sourceLocale))) return;
      for (const l of Object.keys(out)) {
        out[l]!.total++;
        if (!isEmptyish(getLocalizedValue(node, kind, l))) out[l]!.done++;
      }
      return;
    }
    if (Array.isArray(node)) node.forEach(visit);
    else if (isObj(node)) for (const [k, v] of Object.entries(node)) if (!k.startsWith("_")) visit(v);
  };
  visit(doc);
  return out;
}
