import { cloneDoc, renderDoc, type FakeDocModel } from "./docmodel.js";
import { cloneSlides, findBuf, renderSlides, type FakeSlides } from "./slidemodel.js";
import { ApiError, type TextBuf } from "./textbuf.js";

export type Cell = string | number | boolean | null;
export interface FakeSheets {
  sheets: { title: string; rows: Cell[][]; sheetType?: string }[];
}

export interface FFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  appProperties?: Record<string, string>;
  properties?: Record<string, string>;
  trashed: boolean;
  version: number;
  modifiedTime: string;
  text?: string;
  doc?: FakeDocModel;
  sheet?: FakeSheets;
  slides?: FakeSlides;
}

export const M = {
  folder: "application/vnd.google-apps.folder",
  doc: "application/vnd.google-apps.document",
  sheet: "application/vnd.google-apps.spreadsheet",
  slides: "application/vnd.google-apps.presentation",
  shortcut: "application/vnd.google-apps.shortcut",
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const gerr = (status: number, message: string) => json(status, { error: { code: status, message } });

export class FakeGoogle {
  files = new Map<string, FFile>();
  log: { method: string; url: string; body?: unknown }[] = [];
  token = "tok-1";
  tokenIssued = 0;
  failures: { match: RegExp; status: number; count: number; headers?: Record<string, string> }[] = [];
  private seq = 0;
  private clock = Date.UTC(2026, 0, 1);

  readonly fetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown;
    const rawBody = init?.body;
    if (typeof rawBody === "string") {
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = rawBody;
      }
    }
    this.log.push({ method, url, body });
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      this.tokenIssued++;
      this.token = `tok-${this.tokenIssued + 1}`;
      return json(200, { access_token: this.token, expires_in: 3600, token_type: "Bearer" });
    }
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (headers.authorization !== `Bearer ${this.token}`) return gerr(401, "Invalid Credentials");
    for (const f of this.failures) {
      if (f.count > 0 && f.match.test(`${method} ${url}`)) {
        f.count--;
        return gerr(f.status, "injected failure");
      }
    }
    try {
      return await this.route(method, new URL(url), body, rawBody);
    } catch (e) {
      if (e instanceof ApiError) return gerr(400, e.message);
      throw e;
    }
  };

  add(f: Partial<FFile> & { name: string; mimeType: string }): FFile {
    const id = f.id ?? `f${++this.seq}`;
    const file: FFile = { trashed: false, version: 1, modifiedTime: new Date(this.clock).toISOString(), ...f, id };
    this.files.set(id, file);
    return file;
  }

  touch(f: FFile): void {
    f.version++;
    this.clock += 1000;
    f.modifiedTime = new Date(this.clock).toISOString();
  }

  live(): FFile[] {
    return [...this.files.values()].filter((f) => !f.trashed);
  }

  private meta(f: FFile) {
    const o: Record<string, unknown> = {
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      trashed: f.trashed,
      version: String(f.version),
      modifiedTime: f.modifiedTime,
    };
    if (f.parents) o.parents = f.parents;
    if (f.appProperties) o.appProperties = f.appProperties;
    if (f.properties) o.properties = f.properties;
    if (f.text !== undefined) {
      o.size = String(new TextEncoder().encode(f.text).length);
      o.md5Checksum = `md5-${f.text.length}-${f.version}`;
      o.headRevisionId = `rev-${f.version}`;
    }
    return o;
  }

  private matchQuery(f: FFile, q: string): boolean {
    const lit = "'((?:[^'\\\\]|\\\\.)*)'";
    const un = (s: string) => s.replace(/\\(.)/g, "$1");
    for (const m of q.matchAll(new RegExp(`(appProperties|properties) has \\{ key=${lit} and value=${lit} \\}`, "g"))) {
      const store = m[1] === "appProperties" ? f.appProperties : f.properties;
      if (store?.[un(m[2]!)] !== un(m[3]!)) return false;
    }
    for (const m of q.matchAll(new RegExp(`${lit} in parents`, "g"))) if (!f.parents?.includes(un(m[1]!))) return false;
    if (/trashed = false/.test(q) && f.trashed) return false;
    return true;
  }

  private writeMeta(f: FFile, m: Record<string, unknown>) {
    if (typeof m.name === "string") f.name = m.name;
    if (m.parents) f.parents = m.parents as string[];
    if (m.appProperties) f.appProperties = { ...f.appProperties, ...(m.appProperties as Record<string, string>) };
    if (m.properties) f.properties = { ...f.properties, ...(m.properties as Record<string, string>) };
    if (typeof m.trashed === "boolean") f.trashed = m.trashed;
    if (typeof m.mimeType === "string") f.mimeType = m.mimeType;
  }

  private parseMultipart(raw: Uint8Array | string | undefined, contentType: string): { meta: Record<string, unknown>; content: string } {
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw as Uint8Array);
    const boundary = /boundary=(.+)$/.exec(contentType)?.[1];
    if (!boundary) throw new ApiError("no multipart boundary");
    const parts = text.split(`--${boundary}`).filter((p) => p.trim() && p.trim() !== "--");
    const split = (p: string) => p.replace(/^\r\n/, "").split("\r\n\r\n");
    const [, metaBody] = split(parts[0]!);
    const [, ...contentBody] = split(parts[1]!);
    return { meta: JSON.parse(metaBody!) as Record<string, unknown>, content: contentBody.join("\r\n\r\n").replace(/\r\n$/, "") };
  }

  private getFile(id: string): FFile {
    const f = this.files.get(id);
    if (!f) throw new ApiError(`File not found: ${id}`);
    return f;
  }

  private async route(method: string, u: URL, body: unknown, rawBody: unknown): Promise<Response> {
    const p = u.pathname;
    let m: RegExpExecArray | null;

    // ---- Drive
    if (u.host === "www.googleapis.com" && p.startsWith("/upload/drive/v3/files")) {
      const ct = "";
      void ct;
      const headersCt = this.lastContentType;
      const mp = this.parseMultipart(rawBody as Uint8Array, headersCt);
      if ((m = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(p)) && method === "PATCH") {
        const f = this.getFile(decodeURIComponent(m[1]!));
        this.writeMeta(f, mp.meta);
        f.text = mp.content;
        this.touch(f);
        return json(200, this.meta(f));
      }
      if (p === "/upload/drive/v3/files" && method === "POST") {
        const f = this.add({ name: String(mp.meta.name), mimeType: String(mp.meta.mimeType ?? "text/plain"), text: mp.content });
        this.writeMeta(f, mp.meta);
        return json(200, this.meta(f));
      }
    }
    if (u.host === "www.googleapis.com" && p.startsWith("/drive/v3/files")) {
      if (p === "/drive/v3/files" && method === "GET") {
        const q = u.searchParams.get("q") ?? "";
        const all = [...this.files.values()].filter((f) => this.matchQuery(f, q));
        const size = Number(u.searchParams.get("pageSize") ?? 100);
        const start = Number(u.searchParams.get("pageToken") ?? 0);
        const page = all.slice(start, start + size);
        const res: Record<string, unknown> = { files: page.map((f) => this.meta(f)) };
        if (start + size < all.length) res.nextPageToken = String(start + size);
        return json(200, res);
      }
      if ((m = /^\/drive\/v3\/files\/([^/]+)\/copy$/.exec(p)) && method === "POST") {
        const src = this.getFile(decodeURIComponent(m[1]!));
        const b = body as Record<string, unknown>;
        const f = this.add({
          name: String(b.name ?? `Copy of ${src.name}`),
          mimeType: src.mimeType,
          ...(src.text !== undefined ? { text: src.text } : {}),
          ...(src.doc ? { doc: cloneDoc(src.doc) } : {}),
          ...(src.sheet ? { sheet: structuredClone(src.sheet) } : {}),
          ...(src.slides ? { slides: cloneSlides(src.slides) } : {}),
          ...(src.parents ? { parents: src.parents } : {}),
        });
        this.writeMeta(f, b);
        return json(200, this.meta(f));
      }
      if ((m = /^\/drive\/v3\/files\/([^/]+)$/.exec(p))) {
        const id = decodeURIComponent(m[1]!);
        if (method === "GET") {
          const f = this.getFile(id);
          if (u.searchParams.get("alt") === "media") {
            if (f.text === undefined) throw new ApiError("Only binary content is downloadable via alt=media");
            return new Response(f.text, { status: 200 });
          }
          return json(200, this.meta(f));
        }
        if (method === "PATCH") {
          const f = this.getFile(id);
          this.writeMeta(f, body as Record<string, unknown>);
          this.touch(f);
          return json(200, this.meta(f));
        }
        if (method === "DELETE") {
          this.getFile(id);
          this.files.delete(id);
          return new Response(null, { status: 204 });
        }
      }
    }

    // ---- Docs
    if (u.host === "docs.googleapis.com") {
      if ((m = /^\/v1\/documents\/([^/:]+)$/.exec(p)) && method === "GET") {
        const f = this.getFile(decodeURIComponent(m[1]!));
        if (!f.doc) throw new ApiError("not a document");
        return json(200, renderDoc(f.doc, f.id, f.name));
      }
      if ((m = /^\/v1\/documents\/([^/:]+):batchUpdate$/.exec(p)) && method === "POST") {
        const f = this.getFile(decodeURIComponent(m[1]!));
        if (!f.doc) throw new ApiError("not a document");
        const next = cloneDoc(f.doc);
        const seg = (r: { tabId?: string; segmentId?: string }): TextBuf => {
          if (next.tabbed && !r.tabId) throw new ApiError("tabId is required for tabbed documents");
          const tab = r.tabId ? next.tabs.find((t) => t.id === r.tabId) : next.tabs[0];
          if (!tab) throw new ApiError(`Unknown tab ${r.tabId}`);
          if (!r.segmentId) return tab.segs[""]!;
          const key = Object.keys(tab.segs).find((k) => k.endsWith(`:${r.segmentId}`));
          if (!key) throw new ApiError(`Unknown segment ${r.segmentId}`);
          return tab.segs[key]!;
        };
        for (const req of (body as { requests: Record<string, any>[] }).requests) {
          if (req.deleteContentRange) {
            const r = req.deleteContentRange.range;
            seg(r).deleteRange(r.startIndex, r.endIndex);
          } else if (req.insertText) {
            const l = req.insertText.location;
            seg(l).insertAt(l.index, req.insertText.text);
          } else if (req.updateTextStyle) {
            const r = req.updateTextStyle.range;
            seg(r).styleRange(r.startIndex, r.endIndex, req.updateTextStyle.textStyle ?? {}, req.updateTextStyle.fields);
          } else throw new ApiError(`Unsupported request ${Object.keys(req)[0]}`);
        }
        f.doc = next;
        this.touch(f);
        return json(200, { documentId: f.id, replies: [] });
      }
    }

    // ---- Slides
    if (u.host === "slides.googleapis.com") {
      if ((m = /^\/v1\/presentations\/([^/:]+)$/.exec(p)) && method === "GET") {
        const f = this.getFile(decodeURIComponent(m[1]!));
        if (!f.slides) throw new ApiError("not a presentation");
        return json(200, renderSlides(f.slides, f.id));
      }
      if ((m = /^\/v1\/presentations\/([^/:]+):batchUpdate$/.exec(p)) && method === "POST") {
        const f = this.getFile(decodeURIComponent(m[1]!));
        if (!f.slides) throw new ApiError("not a presentation");
        const next = cloneSlides(f.slides);
        const buf = (r: { objectId: string; cellLocation?: { rowIndex: number; columnIndex: number } }) => {
          const b = findBuf(next, r.objectId, r.cellLocation);
          if (!b) throw new ApiError(`No text at ${r.objectId}`);
          return b;
        };
        const range = (tr: { type: string; startIndex: number; endIndex: number }) => {
          if (tr.type !== "FIXED_RANGE") throw new ApiError("fake supports FIXED_RANGE only");
          return tr;
        };
        for (const req of (body as { requests: Record<string, any>[] }).requests) {
          if (req.deleteText) {
            const t = range(req.deleteText.textRange);
            buf(req.deleteText).deleteRange(t.startIndex, t.endIndex);
          } else if (req.insertText) buf(req.insertText).insertAt(req.insertText.insertionIndex, req.insertText.text);
          else if (req.updateTextStyle) {
            const t = range(req.updateTextStyle.textRange);
            buf(req.updateTextStyle).styleRange(t.startIndex, t.endIndex, req.updateTextStyle.style ?? {}, req.updateTextStyle.fields);
          } else throw new ApiError(`Unsupported request ${Object.keys(req)[0]}`);
        }
        f.slides = next;
        this.touch(f);
        return json(200, { presentationId: f.id, replies: [] });
      }
    }

    // ---- Sheets
    if (u.host === "sheets.googleapis.com") {
      if ((m = /^\/v4\/spreadsheets\/([^/:]+)$/.exec(p)) && method === "GET") {
        const f = this.getFile(decodeURIComponent(m[1]!));
        if (!f.sheet) throw new ApiError("not a spreadsheet");
        return json(200, { sheets: f.sheet.sheets.map((s, i) => ({ properties: { sheetId: i, title: s.title, sheetType: s.sheetType ?? "GRID" } })) });
      }
      if ((m = /^\/v4\/spreadsheets\/([^/:]+)\/values:batchGet$/.exec(p)) && method === "GET") {
        const f = this.getFile(decodeURIComponent(m[1]!));
        if (!f.sheet) throw new ApiError("not a spreadsheet");
        if (u.searchParams.get("valueRenderOption") !== "FORMULA") throw new ApiError("fake requires valueRenderOption=FORMULA");
        const valueRanges = u.searchParams.getAll("ranges").map((r) => {
          const title = unquoteTitle(r);
          const sh = f.sheet!.sheets.find((s) => s.title === title);
          if (!sh) throw new ApiError(`Unable to parse range: ${r}`);
          // The API trims empty trailing rows/cols; here the used range starts at A1.
          const rows = sh.rows.map((row) => {
            const out = [...row];
            while (out.length && (out[out.length - 1] === null || out[out.length - 1] === "")) out.pop();
            return out.map((c) => (c === null ? "" : c));
          });
          while (rows.length && rows[rows.length - 1]!.length === 0) rows.pop();
          const width = Math.max(0, ...rows.map((r2) => r2.length));
          return { range: `${quoteTitle(title)}!A1:${colName(width - 1)}${rows.length}`, majorDimension: "ROWS", values: rows };
        });
        return json(200, { spreadsheetId: f.id, valueRanges });
      }
      if ((m = /^\/v4\/spreadsheets\/([^/:]+)\/values:batchUpdate$/.exec(p)) && method === "POST") {
        const f = this.getFile(decodeURIComponent(m[1]!));
        if (!f.sheet) throw new ApiError("not a spreadsheet");
        const b = body as { valueInputOption: string; data: { range: string; values: Cell[][] }[] };
        if (!["RAW", "USER_ENTERED"].includes(b.valueInputOption)) throw new ApiError("valueInputOption is required");
        for (const d of b.data) {
          const [t, cellRef] = splitRange(d.range);
          const sh = f.sheet.sheets.find((s) => s.title === t);
          if (!sh) throw new ApiError(`Unable to parse range: ${d.range}`);
          const mm = /^([A-Z]+)(\d+)$/.exec(cellRef);
          if (!mm) throw new ApiError(`Unable to parse range: ${d.range}`);
          const r0 = Number(mm[2]) - 1;
          const c0 = colIdx(mm[1]!);
          d.values.forEach((row, r) =>
            row.forEach((v, c) => {
              while (sh.rows.length <= r0 + r) sh.rows.push([]);
              const target = sh.rows[r0 + r]!;
              while (target.length <= c0 + c) target.push(null);
              target[c0 + c] = v;
            }),
          );
        }
        this.touch(f);
        return json(200, { spreadsheetId: f.id, totalUpdatedCells: b.data.length });
      }
    }
    return gerr(404, `fake: no route for ${method} ${u.href}`);
  }

  /** Set by the wrapper in `fetch` below: the content-type header of the in-flight request. */
  lastContentType = "";
}

function colName(i: number): string {
  let n = i + 1;
  let s = "";
  while (n > 0) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s || "A";
}
function colIdx(s: string): number {
  let n = 0;
  for (const ch of s) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}
const quoteTitle = (t: string) => `'${t.replace(/'/g, "''")}'`;
function unquoteTitle(r: string): string {
  const m = /^'((?:[^']|'')*)'$/.exec(r);
  if (m) return m[1]!.replace(/''/g, "'");
  return r;
}
function splitRange(r: string): [string, string] {
  const i = r.lastIndexOf("!");
  return [unquoteTitle(r.slice(0, i)), r.slice(i + 1)];
}

/** Wrap so that the multipart content-type header is visible to the router. */
export function fakeFetch(g: FakeGoogle): typeof fetch {
  return async (input, init) => {
    g.lastContentType = ((init?.headers ?? {}) as Record<string, string>)["content-type"] ?? "";
    return g.fetch(input, init);
  };
}
