import { escapeMessage, parseMessage } from "@generic-translation/core";
import {
  collectBlocks,
  collectEmbeddedBloks,
  isRichtextDoc,
  rebuildRichtext,
  type RichNode,
} from "./richtext.js";
import type { ComponentMap, JsonObject, Segment } from "./types.js";

/** Field types whose values are translated. */
export const TRANSLATABLE_TYPES = ["text", "textarea", "markdown", "richtext"] as const;
const I18N_SEP = "__i18n__";

export interface ExtractOptions {
  /**
   * Only fields marked `translatable: true` in the component schema are
   * extracted (Storyblok only stores field-level translations for those).
   * Default `true`. Folder-level users who never marked fields can pass `false`.
   */
  translatableOnly?: boolean;
}

export interface ExtractedField {
  /** The component object that owns the field (inside the walked content). */
  parent: JsonObject;
  key: string;
  type: string;
  component: string;
  value: unknown;
  segments: Segment[];
  /** Build the translated value. Returns `undefined` when the field must be left alone. */
  rebuild(translations: (string | undefined)[], warn: (msg: string) => void): unknown;
}

export const i18nKey = (key: string, lang: string) => `${key}${I18N_SEP}${lang}`;
export const isI18nKey = (key: string) => key.includes(I18N_SEP);

function splitMarkdown(md: string): { pieces: string[] } {
  // Split on blank lines outside fenced code; keep separators out (re-joined with the original gaps).
  const pieces: string[] = [];
  const lines = md.split("\n");
  let cur: string[] = [];
  let fence = false;
  const flush = () => {
    if (cur.length) pieces.push(cur.join("\n"));
    cur = [];
  };
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (!fence && line.trim() === "") flush();
    else cur.push(line);
  }
  flush();
  return { pieces };
}

/** Walk a story's content and list every translatable field with its segments. */
export function extractFields(content: JsonObject, components: ComponentMap, opts: ExtractOptions = {}): ExtractedField[] {
  const translatableOnly = opts.translatableOnly ?? true;
  const fields: ExtractedField[] = [];
  const seen = new Set<object>();

  const visitValue = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(visitValue);
    else if (v && typeof v === "object") visitComponent(v as JsonObject);
  };

  const visitComponent = (obj: JsonObject) => {
    if (seen.has(obj)) return;
    seen.add(obj);
    const component = typeof obj.component === "string" ? obj.component : "";
    const schema = components[component]?.schema ?? {};
    for (const [key, value] of Object.entries(obj)) {
      if (key.startsWith("_") || key === "component" || isI18nKey(key)) continue;
      const def = schema[key];
      const type = def?.type;
      const eligible =
        !!type && (TRANSLATABLE_TYPES as readonly string[]).includes(type) && (!translatableOnly || def?.translatable === true);
      if (eligible) {
        const f = makeField(obj, key, type!, component, value, schema);
        if (f) fields.push(f);
        // richtext may embed bloks regardless of whether the text itself is translated
        if (type === "richtext" && isRichtextDoc(value)) collectEmbeddedBloks(value).forEach(visitComponent);
        continue;
      }
      if (type === "richtext" && isRichtextDoc(value)) {
        collectEmbeddedBloks(value).forEach(visitComponent);
        continue;
      }
      // bloks / anything nested
      if (type === undefined || type === "bloks" || type === "custom" || type === "options" || type === "section") {
        if (type !== "custom") visitValue(value);
      }
    }
  };

  const makeField = (
    parent: JsonObject,
    key: string,
    type: string,
    component: string,
    value: unknown,
    _schema: unknown,
  ): ExtractedField | undefined => {
    const context = `storyblok:${component}.${key}`;
    if (type === "text" || type === "textarea") {
      if (typeof value !== "string" || value.trim() === "") return undefined;
      return {
        parent, key, type, component, value,
        segments: [{ source: escapeMessage(value), context, dataFormat: "ICU" }],
        rebuild: (t, warn) => {
          if (t[0] === undefined) {
            warn(`${component}.${key}: no translation`);
            return undefined;
          }
          const plain = unescapeIfPlain(t[0]);
          if (plain === undefined) warn(`${component}.${key}: translation was not valid plain text`);
          return plain;
        },
      };
    }
    if (type === "markdown") {
      if (typeof value !== "string" || value.trim() === "") return undefined;
      const { pieces } = splitMarkdown(value);
      const idx: number[] = [];
      const segments: Segment[] = [];
      pieces.forEach((p, i) => {
        if (/^\s*(```|~~~)/.test(p) || !/[\p{L}\p{N}]/u.test(p)) return; // code fences / no prose
        idx.push(i);
        segments.push({ source: p, context, dataFormat: "STRING" });
      });
      if (!segments.length) return undefined;
      return {
        parent, key, type, component, value, segments,
        rebuild: (t, warn) => {
          const out = [...pieces];
          idx.forEach((pi, si) => {
            if (t[si] === undefined) warn(`${component}.${key}: markdown block ${pi} kept source`);
            else out[pi] = t[si]!;
          });
          return out.join("\n\n");
        },
      };
    }
    // richtext
    if (!isRichtextDoc(value)) return undefined;
    const blocks = collectBlocks(value);
    if (!blocks.length) return undefined;
    return {
      parent, key, type, component, value,
      segments: blocks.map((b) => ({ source: b.encoding.message, context, dataFormat: "ICU" as const })),
      rebuild: (t, warn) => rebuildRichtext(value as RichNode, blocks, t, warn),
    };
  };

  visitComponent(content);
  return fields;
}

/** Plain text/textarea segments are escaped ICU; the translation comes back escaped too. */
function unescapeIfPlain(translated: string): string | undefined {
  try {
    const nodes = parseMessage(translated);
    let out = "";
    for (const n of nodes) {
      if (n.type !== "text") return undefined; // a translator introduced markup/arguments; refuse
      out += n.value;
    }
    return out;
  } catch {
    return undefined;
  }
}
