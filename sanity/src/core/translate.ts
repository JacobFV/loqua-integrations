import { messagesCompatible, type GenericTranslation } from "@generic-translation/core";
import { applyTranslations, extractUnits } from "./walk.js";
import type { TranslateInput, TranslateOutput, Translator, Unit, Warning, WalkOptions } from "./types.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Build a {@link Translator} backed by the Generic Translation `/translate` route. */
export function genericTranslationTranslator(genericTranslation: Pick<GenericTranslation, "translateMany">, sourceLocale?: string): Translator {
  void sourceLocale;
  return async (inputs, targetLocale) => {
    const results = await genericTranslation.translateMany(
      inputs.map((i) => ({
        source: i.source,
        ...(i.context ? { context: i.context } : {}),
        dataFormat: i.dataFormat ?? "ICU",
      })),
      targetLocale,
    );
    return inputs.map((_, idx): TranslateOutput => {
      const r = results[idx];
      if (!r) return { error: "no result" };
      if (r.success && typeof r.translation === "string") return { translation: r.translation };
      return { error: r.error ?? "translation failed" };
    });
  };
}

export interface TranslateTreeOptions extends WalkOptions {
  translator: Translator;
  targetLocale: string;
  /** Units per translator call (default 50). */
  batchSize?: number;
  onProgress?: (done: number, total: number) => void;
  /** Throw on the first failed unit instead of keeping the source text. Default false. */
  strict?: boolean;
}

export interface TranslateTreeResult<T> {
  doc: T;
  units: Unit[];
  /** Units whose translation was missing, invalid or incompatible; the source text was kept. */
  warnings: Warning[];
  translations: Record<string, string>;
}

/**
 * Extract, translate (deduplicating identical messages) and reassemble. Translations that fail, or that drop /
 * add tags or variables relative to the source, are not applied; the source text is kept and a warning recorded.
 */
export async function translateTree<T extends Record<string, any>>(
  doc: T,
  opts: TranslateTreeOptions,
): Promise<TranslateTreeResult<T>> {
  const units = extractUnits(doc, opts);
  const warnings: Warning[] = [];
  const translations: Record<string, string> = {};
  const uniq = new Map<string, TranslateInput>();
  for (const u of units) {
    const k = JSON.stringify([u.dataFormat, u.context, u.source]);
    if (!uniq.has(k)) uniq.set(k, { source: u.source, context: u.context, dataFormat: u.dataFormat, id: u.id });
  }
  const keys = [...uniq.keys()];
  const results = new Map<string, TranslateOutput>();
  const size = Math.max(1, opts.batchSize ?? 50);
  for (let i = 0; i < keys.length; i += size) {
    const slice = keys.slice(i, i + size);
    const out = await opts.translator(slice.map((k) => uniq.get(k)!), opts.targetLocale);
    slice.forEach((k, j) => results.set(k, out[j] ?? { error: "translator returned no result" }));
    opts.onProgress?.(Math.min(i + size, keys.length), keys.length);
  }
  if (keys.length === 0) opts.onProgress?.(0, 0);
  for (const u of units) {
    const r = results.get(JSON.stringify([u.dataFormat, u.context, u.source]));
    if (!r || r.translation === undefined || r.translation === "") {
      const message = r?.error ?? "empty translation";
      if (opts.strict) throw new Error(`Translation failed for ${u.id}: ${message}`);
      warnings.push({ unitId: u.id, message });
      continue;
    }
    if (u.dataFormat === "ICU") {
      const c = messagesCompatible(u.source, r.translation);
      if (!c.ok) {
        if (opts.strict) throw new Error(`Incompatible translation for ${u.id}: ${c.problems.join("; ")}`);
        warnings.push({ unitId: u.id, message: `incompatible translation: ${c.problems.join("; ")}` });
        continue;
      }
    }
    translations[u.id] = r.translation;
  }
  return { doc: applyTranslations(doc, translations, opts), units, warnings, translations };
}
