import type { SchemaLike } from "./types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

const BUILTIN = new Set([
  "string", "text", "number", "boolean", "array", "object", "document", "image", "file", "slug", "url",
  "reference", "date", "datetime", "geopoint", "block", "span", "email",
  "crossDatasetReference", "globalDocumentReference", "sanity.imageAsset", "sanity.fileAsset",
]);

/** Wrap raw `defineType` objects (`{ name, type, fields… }`) so they can be used as a {@link SchemaLike}. */
export function schemaFromTypes(types: readonly object[]): SchemaLike {
  const byName = new Map<string, object>();
  for (const t of types) {
    const name = (t as any).name;
    if (typeof name === "string") byName.set(name, t);
  }
  return { get: (name) => byName.get(name) };
}

export interface TypeInfo {
  /** Nearest built-in type name (`string`, `text`, `object`, `array`, `slug`, `image`, …) or `undefined` if unknown. */
  base: string | undefined;
  /** Nodes from most specific to most general. */
  nodes: any[];
  fields: any[] | undefined;
  of: any[] | undefined;
  /** `options.genericTranslation.translate` if set anywhere along the chain. */
  genericTranslationTranslate: boolean | undefined;
  hasList: boolean;
}

export function resolveType(t: unknown, schema: SchemaLike | undefined): TypeInfo {
  const nodes: any[] = [];
  let base: string | undefined;
  let cur: any = t;
  const seen = new Set<unknown>();
  for (let i = 0; i < 25 && cur != null; i++) {
    if (typeof cur === "string") {
      if (!base && BUILTIN.has(cur)) base = cur;
      const next = schema?.get(cur);
      if (!next || seen.has(next)) break;
      seen.add(next);
      cur = next;
      continue;
    }
    if (seen.has(cur) && i > 0) break;
    seen.add(cur);
    nodes.push(cur);
    if (!base && typeof cur.name === "string" && BUILTIN.has(cur.name) && cur.type == null) base = cur.name;
    if (!base && typeof cur.name === "string" && BUILTIN.has(cur.name) && typeof cur.type === "object") base = cur.name;
    cur = cur.type;
  }
  // When the chain only listed string parents (raw defs), `base` was set from them.
  let fields: any[] | undefined;
  let of: any[] | undefined;
  let genericTranslationTranslate: boolean | undefined;
  let hasList = false;
  for (const n of nodes) {
    if (!fields && Array.isArray(n.fields)) fields = n.fields;
    if (!of && Array.isArray(n.of)) of = n.of;
    const genericTranslation = n.options?.genericTranslation;
    if (genericTranslationTranslate === undefined && genericTranslation && typeof genericTranslation.translate === "boolean") genericTranslationTranslate = genericTranslation.translate;
    if (Array.isArray(n.options?.list) && n.options.list.length > 0) hasList = true;
  }
  return { base, nodes, fields, of, genericTranslationTranslate, hasList };
}

/** The type node for a field entry: compiled fields carry `.type` objects, raw ones are the entry itself. */
export function fieldNode(field: any): unknown {
  return field && typeof field.type === "object" && field.type !== null ? field.type : field;
}

export function findField(info: TypeInfo, name: string): any | undefined {
  return info.fields?.find((f) => f?.name === name);
}

/** Find the array member type for an item (by `_type`, or by primitive kind). */
export function findMember(info: TypeInfo, item: unknown, schema: SchemaLike | undefined): unknown {
  const of = info.of ?? [];
  if (typeof item === "string") {
    return of.find((m) => {
      const b = resolveType(m, schema).base;
      return b === "string" || b === "text";
    });
  }
  const t = (item as any)?._type;
  if (typeof t !== "string") return undefined;
  const hit = of.find((m) => {
    if (m?.name === t) return true;
    if (typeof m?.type === "string" && m.type === t && !m.name) return true;
    if (typeof m?.type === "object" && m.type?.name === t && !m.name) return true;
    return false;
  });
  if (hit) return hit;
  return schema?.get(t) ?? undefined;
}
