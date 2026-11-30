import { escapeMessage, messagesCompatible, parseMessage, type MessageNode } from "@generic-translation/core";

/**
 * Shared text-run machinery for Docs and Slides.
 *
 * A "chunk" is a maximal stretch of text (inside one paragraph) made of contiguous text runs. It is
 * translated as one ICU message: runs that share the chunk's dominant style are plain text, every
 * other run becomes a numbered tag (`<0>bold</0>`), so inline formatting survives translation.
 * All indices are UTF-16 code units, exactly as Docs and Slides report them (JS string `.length`).
 */

export type TextStyle = Record<string, unknown>;

/** Style properties shared by the Docs `TextStyle` and Slides `TextStyle` resources that we preserve. */
export const STYLE_FIELDS = [
  "bold",
  "italic",
  "underline",
  "strikethrough",
  "smallCaps",
  "backgroundColor",
  "foregroundColor",
  "fontSize",
  "weightedFontFamily",
  "fontFamily",
  "baselineOffset",
  "link",
] as const;

export interface Elem {
  /** Absolute start index in the segment (UTF-16 units). */
  start: number;
  /** Absolute end index (exclusive). */
  end: number;
  /** Present for text runs only. Anything else is an index-occupying non-text element (a barrier). */
  text?: string;
  style?: TextStyle;
}

export interface Run {
  start: number;
  end: number;
  text: string;
  style: TextStyle;
}

export interface Chunk {
  start: number;
  end: number;
  runs: Run[];
  text: string;
}

function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) o[k] = canon((v as Record<string, unknown>)[k]);
    return o;
  }
  return v;
}

export function normalizeStyle(style: TextStyle | undefined): TextStyle {
  const out: TextStyle = {};
  if (!style) return out;
  for (const k of STYLE_FIELDS) {
    const v = style[k];
    if (v !== undefined && v !== null && v !== false) out[k] = canon(v);
  }
  return out;
}

export const styleKey = (s: TextStyle): string => JSON.stringify(canon(s));

const HAS_LETTER = /\p{L}/u;

/** Split elements into chunks: break at newlines and at non-text elements. */
export function extractChunks(elems: Elem[], opts: { barriers: boolean }): Chunk[] {
  const chunks: Chunk[] = [];
  let cur: Run[] = [];
  const flush = () => {
    if (cur.length) {
      const text = cur.map((r) => r.text).join("");
      if (HAS_LETTER.test(text)) chunks.push({ start: cur[0]!.start, end: cur[cur.length - 1]!.end, runs: cur, text });
    }
    cur = [];
  };
  for (const el of elems) {
    if (el.text === undefined) {
      if (opts.barriers) flush();
      continue;
    }
    const style = normalizeStyle(el.style);
    let off = 0;
    const parts = el.text.split("\n");
    parts.forEach((part, i) => {
      if (part.length) {
        const run: Run = { start: el.start + off, end: el.start + off + part.length, text: part, style };
        const prev = cur[cur.length - 1];
        if (prev && prev.end === run.start && styleKey(prev.style) === styleKey(style)) {
          prev.end = run.end;
          prev.text += part;
        } else cur.push(run);
      }
      off += part.length;
      if (i < parts.length - 1) {
        off += 1; // the newline itself
        flush();
      }
    });
  }
  flush();
  return chunks;
}

export interface BuiltMessage {
  message: string;
  baseStyle: TextStyle;
  tagStyles: Map<string, TextStyle>;
}

/** Turn a chunk into a numbered-tag ICU message. */
export function buildMessage(chunk: Chunk): BuiltMessage {
  const weight = new Map<string, { len: number; style: TextStyle }>();
  for (const r of chunk.runs) {
    const k = styleKey(r.style);
    const w = weight.get(k);
    if (w) w.len += r.text.length;
    else weight.set(k, { len: r.text.length, style: r.style });
  }
  let base: { len: number; style: TextStyle } | undefined;
  for (const w of weight.values()) if (!base || w.len > base.len) base = w;
  const baseStyle = base?.style ?? {};
  const baseKey = styleKey(baseStyle);
  const tagStyles = new Map<string, TextStyle>();
  let message = "";
  let n = 0;
  for (const r of chunk.runs) {
    if (styleKey(r.style) === baseKey) message += escapeMessage(r.text);
    else {
      const id = String(n++);
      tagStyles.set(id, r.style);
      message += `<${id}>${escapeMessage(r.text)}</${id}>`;
    }
  }
  return { message, baseStyle, tagStyles };
}

export interface Piece {
  text: string;
  style: TextStyle;
}

/**
 * Turn a translated message back into styled pieces. Returns `null` when the translation does not
 * keep the source's tags (or contains syntax we did not put there).
 */
export function piecesFromTranslation(source: BuiltMessage, translation: string): Piece[] | null {
  if (!messagesCompatible(source.message, translation).ok) return null;
  let nodes: MessageNode[];
  try {
    nodes = parseMessage(translation);
  } catch {
    return null;
  }
  const out: Piece[] = [];
  let bad = false;
  const walk = (list: MessageNode[], style: TextStyle) => {
    for (const node of list) {
      if (node.type === "text") {
        const text = node.value.replace(/\r?\n/g, "\u000b");
        const last = out[out.length - 1];
        if (last && styleKey(last.style) === styleKey(style)) last.text += text;
        else if (text) out.push({ text, style });
      } else if (node.type === "tag") {
        const s = source.tagStyles.get(node.name);
        if (!s) bad = true;
        else walk(node.children, s);
      } else bad = true;
    }
  };
  walk(nodes, source.baseStyle);
  return bad || out.length === 0 ? null : out;
}

export interface EditOp {
  /** Range of existing text to remove. */
  start: number;
  end: number;
  /** Text inserted at `start` after the delete. */
  insert: string;
  /** Style assignments over the inserted text, absolute indices as of *after* the edit. */
  styles: { start: number; end: number; style: TextStyle }[];
}

export function planEdit(chunk: Chunk, pieces: Piece[]): EditOp {
  const styles: EditOp["styles"] = [];
  let at = chunk.start;
  let insert = "";
  for (const p of pieces) {
    styles.push({ start: at, end: at + p.text.length, style: p.style });
    at += p.text.length;
    insert += p.text;
  }
  return { start: chunk.start, end: chunk.end, insert, styles };
}

export type Translate = (messages: string[]) => Promise<(string | undefined)[]>;

export interface PlannedChunk<C> {
  ctx: C;
  edit: EditOp;
}

/**
 * Translate every chunk of every context and return edit ops. Chunks that fail, or whose translation
 * dropped tags, are left unchanged and reported in `warnings`.
 */
export async function planChunks<C>(
  groups: { ctx: C; chunks: Chunk[] }[],
  translate: Translate,
  warnings: string[],
): Promise<PlannedChunk<C>[]> {
  const items: { ctx: C; chunk: Chunk; built: BuiltMessage }[] = [];
  for (const g of groups) for (const chunk of g.chunks) items.push({ ctx: g.ctx, chunk, built: buildMessage(chunk) });
  const translated = await translate(items.map((i) => i.built.message));
  const out: PlannedChunk<C>[] = [];
  items.forEach((it, i) => {
    const t = translated[i];
    if (t === undefined) {
      warnings.push(`not translated: ${JSON.stringify(it.chunk.text.slice(0, 60))}`);
      return;
    }
    if (t === it.built.message) return; // unchanged
    const pieces = piecesFromTranslation(it.built, t);
    if (!pieces) {
      warnings.push(`translation changed the formatting tags, kept original: ${JSON.stringify(it.chunk.text.slice(0, 60))}`);
      return;
    }
    out.push({ ctx: it.ctx, edit: planEdit(it.chunk, pieces) });
  });
  return out;
}

/** Field masks covering every style property we manage per product (so absent ones are reset). */
export const DOCS_STYLE_MASK = STYLE_FIELDS.filter((f) => f !== "fontFamily").join(",");
export const SLIDES_STYLE_MASK = STYLE_FIELDS.join(",");
