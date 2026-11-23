import type { GoogleHttp } from "./http.js";

const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";

export interface SheetCell {
  /** A1 reference including the sheet title, e.g. `'My Sheet'!B3`. */
  a1: string;
  value: string;
}

export function quoteSheetTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

export function colLetters(index0: number): string {
  let n = index0 + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Parse the top-left cell of an A1 range string like `Sheet1!B2:D9` -> [row0, col0]. */
export function rangeOrigin(range: string): [number, number] {
  const part = range.slice(range.lastIndexOf("!") + 1);
  const m = /^\$?([A-Za-z]+)\$?(\d+)/.exec(part);
  if (!m) return [0, 0];
  return [Number(m[2]) - 1, colIndex(m[1]!)];
}

const HAS_LETTER = /\p{L}/u;

/** Should this cell value be sent for translation? Strings only; never formulas; must contain a letter. */
export function isTranslatableCell(v: unknown): v is string {
  if (typeof v !== "string") return false;
  if (v.startsWith("=")) return false; // formula
  if (!HAS_LETTER.test(v)) return false;
  if (/^https?:\/\/\S+$/i.test(v.trim())) return false;
  return true;
}

interface SpreadsheetMeta {
  sheets?: { properties?: { sheetId?: number; title?: string; sheetType?: string } }[];
}

export async function readSheetCells(http: GoogleHttp, id: string): Promise<SheetCell[]> {
  const meta = await http.json<SpreadsheetMeta>(
    `${SHEETS_API}/${encodeURIComponent(id)}?fields=${encodeURIComponent("sheets.properties(sheetId,title,sheetType)")}`,
  );
  const titles = (meta.sheets ?? [])
    .map((s) => s.properties)
    .filter((p) => p && p.title && (!p.sheetType || p.sheetType === "GRID"))
    .map((p) => p!.title!);
  if (!titles.length) return [];
  const params = new URLSearchParams({ valueRenderOption: "FORMULA", majorDimension: "ROWS" });
  for (const t of titles) params.append("ranges", quoteSheetTitle(t));
  const res = await http.json<{ valueRanges?: { range?: string; values?: unknown[][] }[] }>(
    `${SHEETS_API}/${encodeURIComponent(id)}/values:batchGet?${params}`,
  );
  const out: SheetCell[] = [];
  (res.valueRanges ?? []).forEach((vr, i) => {
    const title = titles[i]!;
    const [r0, c0] = rangeOrigin(vr.range ?? "A1");
    (vr.values ?? []).forEach((row, r) =>
      row.forEach((v, c) => {
        if (isTranslatableCell(v)) out.push({ a1: `${quoteSheetTitle(title)}!${colLetters(c0 + c)}${r0 + r + 1}`, value: v });
      }),
    );
  });
  return out;
}

export async function writeSheetCells(http: GoogleHttp, id: string, cells: { a1: string; value: string }[], batch = 500): Promise<void> {
  for (let i = 0; i < cells.length; i += batch) {
    await http.postJson(`${SHEETS_API}/${encodeURIComponent(id)}/values:batchUpdate`, {
      // RAW: translated text is stored literally, never re-parsed as a formula/number/date.
      valueInputOption: "RAW",
      data: cells.slice(i, i + batch).map((c) => ({ range: c.a1, majorDimension: "ROWS", values: [[c.value]] })),
    });
  }
}
