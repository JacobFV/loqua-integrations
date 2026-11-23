import { SLIDES_FIELDS, TextBuf, renderParagraphElements, type Style, type Unit } from "./textbuf.js";

export type SlideRun = string | { text: string; style?: Style } | { inline: "autoText" };

export function slideText(paras: (SlideRun[] | string)[]): TextBuf {
  const u: Unit[] = [];
  paras.forEach((p) => {
    const runs = typeof p === "string" ? [p] : p;
    for (const r of runs) {
      if (typeof r === "string") for (let i = 0; i < r.length; i++) u.push({ t: "c", ch: r[i]!, style: {} });
      else if ("inline" in r) u.push({ t: "inline", kind: "autoText", style: {} });
      else for (let i = 0; i < r.text.length; i++) u.push({ t: "c", ch: r.text[i]!, style: structuredClone(r.style ?? {}) });
    }
    u.push({ t: "c", ch: "\n", style: {} });
  });
  return new TextBuf(u, SLIDES_FIELDS);
}

export type FakeEl = { objectId: string; text?: TextBuf; table?: TextBuf[][]; group?: FakeEl[] };
export interface FakeSlides {
  slides: { objectId: string; elements: FakeEl[] }[];
}

export function cloneSlides(s: FakeSlides): FakeSlides {
  const cl = (e: FakeEl): FakeEl => ({
    objectId: e.objectId,
    ...(e.text ? { text: e.text.clone() } : {}),
    ...(e.table ? { table: e.table.map((r) => r.map((c) => c.clone())) } : {}),
    ...(e.group ? { group: e.group.map(cl) } : {}),
  });
  return { slides: s.slides.map((x) => ({ objectId: x.objectId, elements: x.elements.map(cl) })) };
}

function renderText(buf: TextBuf) {
  const u = buf.units;
  const textElements: unknown[] = [];
  let i = 0;
  while (i < u.length) {
    let j = i;
    while (!(u[j]!.t === "c" && (u[j] as { ch: string }).ch === "\n")) j++;
    j++;
    const pm: Record<string, unknown> = { endIndex: i, paragraphMarker: { style: {} } };
    if (i > 0) pm.startIndex = i;
    textElements.push(pm);
    for (const e of renderParagraphElements(u, i, j)) {
      const o: Record<string, unknown> = { endIndex: e.endIndex };
      if (e.startIndex !== undefined) o.startIndex = e.startIndex;
      if (e.textRun) o.textRun = { content: e.textRun.content, style: e.textRun.textStyle };
      else o.autoText = { type: "SLIDE_NUMBER" };
      textElements.push(o);
    }
    i = j;
  }
  return { textElements };
}

function renderEl(e: FakeEl): unknown {
  if (e.text) return { objectId: e.objectId, shape: { text: renderText(e.text) } };
  if (e.table) return { objectId: e.objectId, table: { tableRows: e.table.map((r) => ({ tableCells: r.map((c) => ({ text: renderText(c) })) })) } };
  return { objectId: e.objectId, elementGroup: { children: (e.group ?? []).map(renderEl) } };
}

export function renderSlides(s: FakeSlides, id: string): unknown {
  return { presentationId: id, slides: s.slides.map((x) => ({ objectId: x.objectId, pageElements: x.elements.map(renderEl) })) };
}

export function findBuf(s: FakeSlides, objectId: string, cell?: { rowIndex: number; columnIndex: number }): TextBuf | undefined {
  const search = (els: FakeEl[]): TextBuf | undefined => {
    for (const e of els) {
      if (e.objectId === objectId) return cell ? e.table?.[cell.rowIndex]?.[cell.columnIndex] : e.text;
      if (e.group) {
        const r = search(e.group);
        if (r) return r;
      }
    }
    return undefined;
  };
  for (const sl of s.slides) {
    const r = search(sl.elements);
    if (r) return r;
  }
  return undefined;
}

/** Test helper: all texts (per shape / cell) with their runs. */
export function slideTexts(s: FakeSlides): { text: string; runs: { text: string; style: Style }[] }[] {
  const out: { text: string; runs: { text: string; style: Style }[] }[] = [];
  const one = (b: TextBuf) => {
    const els = (renderText(b).textElements as { textRun?: { content: string; style: Style } }[]).filter((e) => e.textRun);
    let runs: { text: string; style: Style }[] = [];
    for (const e of els) {
      const c = e.textRun!.content;
      if (c.replace(/\n/g, "")) runs.push({ text: c.replace(/\n/g, ""), style: e.textRun!.style });
      if (c.endsWith("\n")) {
        out.push({ text: runs.map((r) => r.text).join(""), runs });
        runs = [];
      }
    }
  };
  const walk = (els: FakeEl[]) => {
    for (const e of els) {
      if (e.text) one(e.text);
      if (e.table) e.table.forEach((r) => r.forEach(one));
      if (e.group) walk(e.group);
    }
  };
  s.slides.forEach((x) => walk(x.elements));
  return out;
}
