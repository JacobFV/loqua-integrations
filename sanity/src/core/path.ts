import type { Path, PathSegment } from "./types.js";

export function pathToString(path: Path): string {
  let out = "";
  for (const seg of path) {
    if (typeof seg === "string") out += out ? `.${seg}` : seg;
    else if (typeof seg === "number") out += `[${seg}]`;
    else out += `[_key==${JSON.stringify(seg._key)}]`;
  }
  return out;
}

export function segmentFor(item: unknown, index: number): PathSegment {
  const key = (item as { _key?: unknown } | null)?._key;
  return typeof key === "string" ? { _key: key } : index;
}

/** Field names only (no indexes/keys), for translator context. */
export function fieldNames(path: Path): string {
  return path.filter((s): s is string => typeof s === "string").join(".");
}
