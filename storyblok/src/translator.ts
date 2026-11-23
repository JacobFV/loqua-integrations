import type { Loqua } from "@loqua/core";
import type { Segment, Translator } from "./types.js";

/**
 * Adapt a `@loqua/core` client into a `Translator`. Identical segments are
 * sent once; per-segment failures come back as `undefined`.
 */
export function loquaTranslator(loqua: Pick<Loqua, "translateMany">): Translator {
  return async (segments: Segment[], locale: string) => {
    const unique = new Map<string, Segment>();
    const keyOf = (s: Segment) => JSON.stringify([s.dataFormat, s.source, s.context ?? ""]);
    for (const s of segments) if (!unique.has(keyOf(s))) unique.set(keyOf(s), s);
    const list = [...unique.values()];
    if (list.length === 0) return segments.map(() => undefined);
    const results = await loqua.translateMany(
      list.map((s) => ({
        source: s.source,
        dataFormat: s.dataFormat,
        ...(s.context ? { context: s.context } : {}),
      })),
      locale,
    );
    const byKey = new Map<string, string | undefined>();
    list.forEach((s, i) => {
      const r = results[i];
      byKey.set(keyOf(s), r && r.success && typeof r.translation === "string" ? r.translation : undefined);
    });
    return segments.map((s) => byKey.get(keyOf(s)));
  };
}
