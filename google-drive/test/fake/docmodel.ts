import { DOCS_FIELDS, TextBuf, renderParagraphElements, type Style, type Unit } from "./textbuf.js";

/** Spec DSL for building fake documents. */
export type RunSpec = string | { text: string; style?: Style } | { inline: string };
export type BlockSpec = { p: RunSpec[] | string; bullet?: boolean } | { table: (RunSpec[] | string)[][] };

function paraUnits(p: RunSpec[] | string, bullet?: boolean): Unit[] {
  const runs = typeof p === "string" ? [p] : p;
  const out: Unit[] = [];
  for (const r of runs) {
    if (typeof r === "string") for (const ch of r) for (let i = 0; i < ch.length; i++) out.push({ t: "c", ch: ch[i]!, style: {} });
    else if ("inline" in r) out.push({ t: "inline", kind: r.inline, style: {} });
    else for (let i = 0; i < r.text.length; i++) out.push({ t: "c", ch: r.text[i]!, style: structuredClone(r.style ?? {}) });
  }
  const nl: Unit = { t: "c", ch: "\n", style: {} };
  if (bullet) nl.bullet = true;
  out.push(nl);
  return out;
}

export function bodyUnits(blocks: BlockSpec[], withSection = true): Unit[] {
  const u: Unit[] = withSection ? [{ t: "section" }] : [];
  for (const b of blocks) {
    if ("p" in b) u.push(...paraUnits(b.p, b.bullet));
    else {
      u.push({ t: "tstart" });
      for (const row of b.table) {
        u.push({ t: "rstart" });
        for (const cell of row) {
          u.push({ t: "cstart" });
          u.push(...paraUnits(cell));
        }
      }
      u.push({ t: "tend" });
    }
  }
  return u;
}

export interface FakeDocModel {
  /** Tab id -> segments. Segment key "" is the body. Without `tabbed`, the single tab is rendered legacy-style. */
  tabs: { id: string; segs: Record<string, TextBuf> }[];
  tabbed: boolean;
}

export function makeDoc(blocks: BlockSpec[], extra: { headers?: Record<string, BlockSpec[]>; footnotes?: Record<string, BlockSpec[]>; footers?: Record<string, BlockSpec[]> } = {}, tabbed = false): FakeDocModel {
  const segs: Record<string, TextBuf> = { "": new TextBuf(bodyUnits(blocks), DOCS_FIELDS) };
  for (const [k, v] of Object.entries(extra.headers ?? {})) segs[`header:${k}`] = new TextBuf(bodyUnits(v, false), DOCS_FIELDS);
  for (const [k, v] of Object.entries(extra.footers ?? {})) segs[`footer:${k}`] = new TextBuf(bodyUnits(v, false), DOCS_FIELDS);
  for (const [k, v] of Object.entries(extra.footnotes ?? {})) segs[`footnote:${k}`] = new TextBuf(bodyUnits(v, false), DOCS_FIELDS);
  return { tabs: [{ id: "t.0", segs }], tabbed };
}

export function cloneDoc(d: FakeDocModel): FakeDocModel {
  return { tabbed: d.tabbed, tabs: d.tabs.map((t) => ({ id: t.id, segs: Object.fromEntries(Object.entries(t.segs).map(([k, v]) => [k, v.clone()])) })) };
}

interface SE {
  startIndex?: number;
  endIndex: number;
  paragraph?: { elements: unknown[]; bullet?: object };
  table?: { tableRows: { tableCells: { startIndex: number; endIndex: number; content: SE[] }[] }[] };
  sectionBreak?: object;
}

function renderContent(buf: TextBuf): SE[] {
  const u = buf.units;
  let pos = 0;
  const out: SE[] = [];
  const parse = (inCell: boolean): SE[] => {
    const list: SE[] = [];
    while (pos < u.length) {
      const cur = u[pos]!;
      if (inCell && (cur.t === "cstart" || cur.t === "rstart" || cur.t === "tend")) break;
      if (cur.t === "section") {
        list.push({ endIndex: pos + 1, sectionBreak: {} });
        pos++;
      } else if (cur.t === "tstart") {
        const start = pos++;
        const rows: { tableCells: { startIndex: number; endIndex: number; content: SE[] }[] }[] = [];
        while (u[pos]?.t === "rstart") {
          pos++;
          const cells: { startIndex: number; endIndex: number; content: SE[] }[] = [];
          while (u[pos]?.t === "cstart") {
            const cs = pos++;
            const content = parse(true);
            cells.push({ startIndex: cs, endIndex: pos, content });
          }
          rows.push({ tableCells: cells });
        }
        if (u[pos]?.t !== "tend") throw new Error("bad table structure");
        pos++;
        list.push({ startIndex: start, endIndex: pos, table: { tableRows: rows } });
      } else {
        const start = pos;
        while (!(u[pos]!.t === "c" && (u[pos] as { ch: string }).ch === "\n")) pos++;
        pos++;
        const nl = u[pos - 1] as { bullet?: boolean };
        const se: SE = { endIndex: pos, paragraph: { elements: renderParagraphElements(u, start, pos) } };
        if (start > 0) se.startIndex = start;
        if (nl.bullet) se.paragraph!.bullet = { listId: "kix.l1" };
        list.push(se);
      }
    }
    return list;
  };
  out.push(...parse(false));
  return out;
}

export function renderDoc(d: FakeDocModel, id: string, title: string): Record<string, unknown> {
  const renderTab = (segs: Record<string, TextBuf>) => {
    const t: Record<string, unknown> = { body: { content: renderContent(segs[""]!) } };
    for (const kind of ["header", "footer", "footnote"] as const) {
      const rec: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(segs)) if (k.startsWith(`${kind}:`)) rec[k.slice(kind.length + 1)] = { content: renderContent(v) };
      if (Object.keys(rec).length) t[`${kind}s`] = rec;
    }
    return t;
  };
  if (d.tabbed) {
    return { documentId: id, title, tabs: d.tabs.map((t) => ({ tabProperties: { tabId: t.id }, documentTab: renderTab(t.segs) })) };
  }
  return { documentId: id, title, ...renderTab(d.tabs[0]!.segs) };
}

/** Test helper: paragraph texts and their style runs, read back from rendered JSON (bodies and cells). */
export function paragraphsOf(rendered: Record<string, unknown>): { text: string; runs: { text: string; style: Style }[] }[] {
  const out: { text: string; runs: { text: string; style: Style }[] }[] = [];
  const walk = (content: SE[]) => {
    for (const se of content) {
      if (se.paragraph) {
        const runs = (se.paragraph.elements as { textRun?: { content: string; textStyle: Style }; startIndex?: number }[])
          .filter((e) => e.textRun)
          .map((e) => ({ text: e.textRun!.content, style: e.textRun!.textStyle }));
        out.push({ text: runs.map((r) => r.text).join("").replace(/\n$/, ""), runs: runs.map((r) => ({ ...r, text: r.text.replace(/\n$/, "") })).filter((r) => r.text) });
      }
      if (se.table) for (const row of se.table.tableRows) for (const cell of row.tableCells) walk(cell.content);
    }
  };
  const tabs = rendered.tabs as { documentTab: { body: { content: SE[] } } }[] | undefined;
  if (tabs) tabs.forEach((t) => walk(t.documentTab.body.content));
  else walk((rendered.body as { content: SE[] }).content);
  return out;
}
