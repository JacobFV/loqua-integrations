import { extractChunks, planChunks, SLIDES_STYLE_MASK, type Chunk, type Elem, type PlannedChunk, type Translate } from "./text.js";
import type { GoogleHttp } from "./http.js";

const SLIDES_API = "https://slides.googleapis.com/v1/presentations";

interface SlideTextElement {
  startIndex?: number;
  endIndex?: number;
  textRun?: { content?: string; style?: Record<string, unknown> };
  paragraphMarker?: unknown;
  autoText?: unknown;
}
interface SlideText {
  textElements?: SlideTextElement[];
}
interface PageElement {
  objectId?: string;
  shape?: { text?: SlideText };
  table?: { tableRows?: { tableCells?: { text?: SlideText }[] }[] };
  elementGroup?: { children?: PageElement[] };
}
export interface Presentation {
  presentationId?: string;
  title?: string;
  slides?: { objectId?: string; pageElements?: PageElement[] }[];
}

export interface SlideCtx {
  objectId: string;
  cellLocation?: { rowIndex: number; columnIndex: number };
}

export function getPresentation(http: GoogleHttp, id: string): Promise<Presentation> {
  return http.json(`${SLIDES_API}/${encodeURIComponent(id)}`);
}

function textChunks(text: SlideText | undefined): Chunk[] {
  const elems: Elem[] = [];
  for (const e of text?.textElements ?? []) {
    if (e.paragraphMarker) continue; // zero-width paragraph boundary marker
    const start = e.startIndex ?? 0;
    const end = e.endIndex ?? start;
    if (e.textRun) {
      const el: Elem = { start, end, text: e.textRun.content ?? "" };
      if (e.textRun.style) el.style = e.textRun.style;
      elems.push(el);
    } else elems.push({ start, end }); // autoText (slide number, date): occupies indices, no text
  }
  return extractChunks(elems, { barriers: true });
}

function walk(els: PageElement[], out: { ctx: SlideCtx; chunks: Chunk[] }[]): void {
  for (const el of els) {
    if (!el.objectId) continue;
    if (el.shape?.text) out.push({ ctx: { objectId: el.objectId }, chunks: textChunks(el.shape.text) });
    if (el.table) {
      (el.table.tableRows ?? []).forEach((row, r) =>
        (row.tableCells ?? []).forEach((cell, c) => {
          if (cell.text) out.push({ ctx: { objectId: el.objectId!, cellLocation: { rowIndex: r, columnIndex: c } }, chunks: textChunks(cell.text) });
        }),
      );
    }
    if (el.elementGroup?.children) walk(el.elementGroup.children, out);
  }
}

export function presentationChunks(p: Presentation): { ctx: SlideCtx; chunks: Chunk[] }[] {
  const out: { ctx: SlideCtx; chunks: Chunk[] }[] = [];
  for (const s of p.slides ?? []) walk(s.pageElements ?? [], out);
  return out;
}

type Req = Record<string, unknown>;

export function buildSlideRequests(planned: PlannedChunk<SlideCtx>[]): Req[] {
  const key = (c: SlideCtx) => `${c.objectId}\u0000${c.cellLocation ? `${c.cellLocation.rowIndex},${c.cellLocation.columnIndex}` : ""}`;
  const sorted = [...planned].sort((a, b) => {
    const ka = key(a.ctx);
    const kb = key(b.ctx);
    if (ka !== kb) return ka < kb ? -1 : 1;
    return b.edit.start - a.edit.start;
  });
  const reqs: Req[] = [];
  for (const { ctx, edit } of sorted) {
    const target = (): Req => {
      const o: Req = { objectId: ctx.objectId };
      if (ctx.cellLocation) o.cellLocation = ctx.cellLocation;
      return o;
    };
    if (edit.end > edit.start) {
      reqs.push({ deleteText: { ...target(), textRange: { type: "FIXED_RANGE", startIndex: edit.start, endIndex: edit.end } } });
    }
    reqs.push({ insertText: { ...target(), insertionIndex: edit.start, text: edit.insert } });
    for (const s of edit.styles) {
      reqs.push({
        updateTextStyle: {
          ...target(),
          textRange: { type: "FIXED_RANGE", startIndex: s.start, endIndex: s.end },
          style: s.style,
          fields: SLIDES_STYLE_MASK,
        },
      });
    }
  }
  return reqs;
}

export async function applySlideRequests(http: GoogleHttp, id: string, reqs: Req[], batch = 400): Promise<void> {
  for (let i = 0; i < reqs.length; i += batch) {
    await http.postJson(`${SLIDES_API}/${encodeURIComponent(id)}:batchUpdate`, { requests: reqs.slice(i, i + batch) });
  }
}

export function planSlides(p: Presentation, translate: Translate, warnings: string[]): Promise<PlannedChunk<SlideCtx>[]> {
  return planChunks(presentationChunks(p), translate, warnings);
}
