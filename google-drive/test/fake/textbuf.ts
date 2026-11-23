/**
 * A flat, index-addressable text buffer that mimics how Docs/Slides number content:
 * one unit per UTF-16 code unit of text, one unit per inline element, one per structural marker.
 * Edits enforce the API rules our code must respect (surrogate pairs, final newline, structure).
 */
export type Style = Record<string, unknown>;

export type Unit =
  | { t: "c"; ch: string; style: Style; bullet?: boolean }
  | { t: "inline"; kind: string; style: Style }
  | { t: "section" | "tstart" | "rstart" | "cstart" | "tend" };

export class ApiError extends Error {
  constructor(msg: string) {
    super(msg);
  }
}

export const DOCS_FIELDS = ["bold", "italic", "underline", "strikethrough", "smallCaps", "backgroundColor", "foregroundColor", "fontSize", "weightedFontFamily", "baselineOffset", "link"];
export const SLIDES_FIELDS = [...DOCS_FIELDS, "fontFamily"];

const isLow = (u: Unit | undefined) => u?.t === "c" && u.ch.charCodeAt(0) >= 0xdc00 && u.ch.charCodeAt(0) <= 0xdfff;

export class TextBuf {
  constructor(
    public units: Unit[],
    public fields: string[],
  ) {}

  clone(): TextBuf {
    return new TextBuf(structuredClone(this.units), this.fields);
  }

  get length(): number {
    return this.units.length;
  }

  deleteRange(s: number, e: number): void {
    if (!(s >= 0 && s < e && e <= this.units.length)) throw new ApiError(`Invalid deleteContentRange [${s},${e}) of ${this.units.length}`);
    if (e > this.units.length - 1) throw new ApiError("The range cannot include the newline character at the end of the segment");
    if (isLow(this.units[s]) || isLow(this.units[e])) throw new ApiError("Range splits a surrogate pair");
    for (let i = s; i < e; i++) {
      const u = this.units[i]!;
      if (u.t === "c" && u.ch === "\n") throw new ApiError("Test fake: refusing to delete a paragraph newline");
      if (u.t !== "c" && u.t !== "inline") throw new ApiError(`Range [${s},${e}) crosses a structural element`);
    }
    this.units.splice(s, e - s);
  }

  insertAt(index: number, text: string): void {
    if (!(index >= 0 && index <= this.units.length - 1)) throw new ApiError(`Invalid insertion index ${index}`);
    const here = this.units[index];
    if (here && here.t !== "c" && here.t !== "inline") throw new ApiError(`Cannot insert at structural position ${index}`);
    if (isLow(here)) throw new ApiError("Insertion index splits a surrogate pair");
    const prev = this.units[index - 1];
    // Inserted text inherits the style of the preceding text (or the following text at paragraph start).
    let style: Style = {};
    if (prev && (prev.t === "c" ? prev.ch !== "\n" : prev.t === "inline")) style = structuredClone((prev as { style: Style }).style);
    else if (here && here.t === "c" && here.ch !== "\n") style = structuredClone(here.style);
    const add: Unit[] = [];
    for (let i = 0; i < text.length; i++) add.push({ t: "c", ch: text[i]!, style: structuredClone(style) });
    this.units.splice(index, 0, ...add);
  }

  styleRange(s: number, e: number, style: Style, mask: string): void {
    if (!(s >= 0 && s < e && e <= this.units.length)) throw new ApiError(`Invalid style range [${s},${e})`);
    if (isLow(this.units[s]) || isLow(this.units[e])) throw new ApiError("Style range splits a surrogate pair");
    const names = mask === "*" ? this.fields : mask.split(",").map((x) => x.trim());
    for (const n of names) if (!this.fields.includes(n)) throw new ApiError(`Invalid field mask: ${n}`);
    for (const k of Object.keys(style)) if (!names.includes(k)) throw new ApiError(`style.${k} not in mask`);
    for (let i = s; i < e; i++) {
      const u = this.units[i]!;
      if (u.t !== "c" && u.t !== "inline") throw new ApiError("Style range crosses a structural element");
      for (const n of names) {
        if (n in style) u.style[n] = structuredClone(style[n]);
        else delete u.style[n];
      }
    }
  }
}

const skey = (s: Style) => JSON.stringify(Object.entries(s).sort(([a], [b]) => (a < b ? -1 : 1)));

export interface RenderedElement {
  startIndex?: number;
  endIndex: number;
  textRun?: { content: string; textStyle: Style };
  footnoteReference?: object;
  inlineObjectElement?: object;
}

/** Paragraph-level rendering shared by Docs and Slides. */
export function renderParagraphElements(units: Unit[], from: number, to: number): RenderedElement[] {
  const out: RenderedElement[] = [];
  let i = from;
  while (i < to) {
    const u = units[i]!;
    if (u.t === "inline") {
      const el: RenderedElement = { endIndex: i + 1, [u.kind]: {} };
      if (i > 0) el.startIndex = i;
      out.push(el);
      i++;
      continue;
    }
    if (u.t !== "c") throw new Error("structure inside paragraph");
    let j = i;
    let content = "";
    while (j < to) {
      const c = units[j]!;
      if (c.t !== "c" || skey(c.style) !== skey(u.style)) break;
      content += c.ch;
      j++;
      if (c.ch === "\n") break;
    }
    const el: RenderedElement = { endIndex: j, textRun: { content, textStyle: structuredClone(u.style) } };
    if (i > 0) el.startIndex = i;
    out.push(el);
    i = j;
  }
  return out;
}
