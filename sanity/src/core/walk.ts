import { isBlock, isSpan, blockText, blockToMessage, messageToBlock, type PortableTextBlock } from "./portable-text.js";
import { fieldNames, pathToString, segmentFor } from "./path.js";
import { fieldNode, findField, findMember, resolveType, type TypeInfo } from "./schema.js";
import type { Path, SchemaLike, Unit, WalkOptions } from "./types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Field names never translated when walking without schema knowledge. */
const HEURISTIC_SKIP_KEYS = new Set([
  "href", "url", "src", "slug", "id", "language", "lang", "locale", "email", "color", "colour", "style",
  "listItem", "level", "target", "rel", "icon", "platform", "variant", "alignment", "ref", "asset", "hotspot", "crop",
]);
/** Object `_type`s that never contain translatable prose. */
const SKIP_TYPES = new Set([
  "slug", "reference", "geopoint", "crossDatasetReference", "globalDocumentReference", "sanity.imageAsset",
  "sanity.fileAsset", "sanity.imageHotspot", "sanity.imageCrop", "color", "span",
]);
const NON_TRANSLATABLE_BASES = new Set([
  "slug", "reference", "geopoint", "url", "date", "datetime", "number", "boolean", "email",
  "crossDatasetReference", "globalDocumentReference",
]);
const SYSTEM_IMAGE_FIELDS = new Set(["asset", "hotspot", "crop", "media"]);

const URL_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|tel:|\/)[^\s]*$/i;
const ISO_RE = /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** True for strings that are not human prose: URLs, dates, emails, strings with no letters. */
export function looksNonTranslatable(s: string): boolean {
  const t = s.trim();
  if (t === "") return true;
  if (!/\p{L}/u.test(t)) return true;
  return URL_RE.test(t) || ISO_RE.test(t) || EMAIL_RE.test(t);
}

type Handler = (unit: Unit) => string | undefined;

interface Ctx {
  schema: SchemaLike | undefined;
  handler: Handler;
  docType: string;
  skipFields: Set<string>;
  languageField: string;
}

/**
 * Walk `doc` and call `handler` for every translatable unit. The handler may return a translation; the returned
 * document has translations applied (units the handler returns `undefined` for are left as they were).
 */
export function mapUnits<T extends Record<string, any>>(doc: T, opts: WalkOptions, handler: Handler): T {
  const schema = opts.schema;
  const docType = String(opts.typeName ?? doc._type ?? "document");
  const ctx: Ctx = {
    schema,
    handler,
    docType,
    skipFields: new Set(opts.skipFields ?? []),
    languageField: opts.languageField ?? "language",
  };
  const rootType = schema ? (schema.get(docType) ?? undefined) : undefined;
  const info = rootType ? resolveType(rootType, schema) : undefined;
  if (info?.genericTranslationTranslate === false) return doc;
  return walkObject(doc, info, [], ctx, true) as T;
}

export function extractUnits(doc: Record<string, any>, opts: WalkOptions = {}): Unit[] {
  const units: Unit[] = [];
  mapUnits(doc, opts, (u) => {
    units.push(u);
    return undefined;
  });
  return units;
}

/** Apply translations (keyed by unit id) to a document. Units without an entry keep their source text. */
export function applyTranslations<T extends Record<string, any>>(
  doc: T,
  translations: Record<string, string>,
  opts: WalkOptions = {},
): T {
  return mapUnits(doc, opts, (u) => translations[u.id]);
}

function unit(kind: Unit["kind"], path: Path, source: string, ctx: Ctx, extra = ""): Unit {
  const hint = fieldNames(path);
  return {
    id: pathToString(path),
    path,
    kind,
    source,
    dataFormat: kind === "block" ? "ICU" : "STRING",
    context: `sanity ${ctx.docType}${hint ? "." + hint : ""}${extra}`,
  };
}

function walkValue(value: any, typeNode: unknown, path: Path, ctx: Ctx, key?: string): any {
  if (value === null || value === undefined) return value;
  const info: TypeInfo | undefined = typeNode !== undefined ? resolveType(typeNode, ctx.schema) : undefined;
  if (info?.genericTranslationTranslate === false) return value;

  if (typeof value === "string") {
    if (info && info.base) {
      if (info.base !== "string" && info.base !== "text") return value;
      if (info.hasList && info.genericTranslationTranslate !== true) return value;
    } else if (key !== undefined && HEURISTIC_SKIP_KEYS.has(key)) {
      return value;
    }
    if (looksNonTranslatable(value)) return value;
    const kind = info?.base === "text" || value.includes("\n") ? "text" : "string";
    const out = ctx.handler(unit(kind, path, value, ctx));
    return out === undefined ? value : out;
  }
  if (Array.isArray(value)) return walkArray(value, info, path, ctx);
  if (typeof value === "object") return walkObject(value, info, path, ctx, false);
  return value;
}

function walkArray(arr: any[], info: TypeInfo | undefined, path: Path, ctx: Ctx): any[] {
  if (info?.base && info.base !== "array") return arr;
  const base: TypeInfo = info ?? { base: undefined, nodes: [], fields: undefined, of: undefined, genericTranslationTranslate: undefined, hasList: false };
  return arr.map((item, i) => {
    const p = [...path, segmentFor(item, i)];
    if (isBlock(item)) {
      const member = base.of?.find((m) => m?.name === "block" || m?.type === "block");
      if (member && resolveType(member, ctx.schema).genericTranslationTranslate === false) return item;
      return walkBlock(item, p, ctx);
    }
    const member = findMember(base, item, ctx.schema);
    return walkValue(item, member, p, ctx);
  });
}

function walkBlock(block: PortableTextBlock, path: Path, ctx: Ctx): PortableTextBlock {
  // inline objects first: their own string fields become separate units
  const children = (block.children ?? []).map((c: any, i: number) => {
    if (isSpan(c)) return c;
    const t = typeof c?._type === "string" ? ctx.schema?.get(c._type) : undefined;
    return walkValue(c, t ?? undefined, [...path, "children", segmentFor(c, i)], ctx);
  });
  const processed: PortableTextBlock = { ...block, children };
  if (blockText(processed).trim() === "" || looksNonTranslatable(blockText(processed))) return processed;
  const { message } = blockToMessage(processed);
  const extra = ` (Portable Text${block.style && block.style !== "normal" ? `, ${block.style}` : ""}${block.listItem ? `, ${block.listItem} item` : ""})`;
  const out = ctx.handler(unit("block", path, message, ctx, extra));
  return out === undefined ? processed : messageToBlock(processed, out);
}

function walkObject(obj: Record<string, any>, info: TypeInfo | undefined, path: Path, ctx: Ctx, isRoot: boolean): any {
  let effective = info;
  const t = obj._type;
  if (!isRoot && typeof t === "string" && ctx.schema) {
    const named = ctx.schema.get(t);
    if (named && (!info || info.base === "object" || info.base === undefined || info.nodes[0]?.name !== t)) {
      const ni = resolveType(named, ctx.schema);
      // keep field-level opt-out from the field's own type
      effective = info?.genericTranslationTranslate === false ? info : { ...ni, genericTranslationTranslate: info?.genericTranslationTranslate ?? ni.genericTranslationTranslate };
    }
  }
  if (effective?.genericTranslationTranslate === false) return obj;
  if (typeof t === "string" && SKIP_TYPES.has(t) && !isRoot) return obj;
  if (effective?.base && NON_TRANSLATABLE_BASES.has(effective.base)) return obj;
  if (isBlock(obj)) return walkBlock(obj, path, ctx);

  const out: Record<string, any> = {};
  const isImageLike = effective?.base === "image" || effective?.base === "file";
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith("_")) {
      out[k] = v;
      continue;
    }
    if (isRoot && k === ctx.languageField) {
      out[k] = v;
      continue;
    }
    if (ctx.skipFields.has(k) || (isImageLike && SYSTEM_IMAGE_FIELDS.has(k)) || (!effective && SYSTEM_IMAGE_FIELDS.has(k))) {
      out[k] = v;
      continue;
    }
    if (effective?.fields) {
      const f = findField(effective, k);
      if (!f) {
        out[k] = v; // not in schema: leave alone
        continue;
      }
      out[k] = walkValue(v, fieldNode(f), [...path, k], ctx, k);
    } else if (effective && effective.base && effective.base !== "object" && effective.base !== "document") {
      out[k] = v;
    } else {
      out[k] = walkValue(v, undefined, [...path, k], ctx, k);
    }
  }
  return out;
}
