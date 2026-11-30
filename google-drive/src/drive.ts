import { GoogleHttp } from "./http.js";

export const MIME = {
  folder: "application/vnd.google-apps.folder",
  doc: "application/vnd.google-apps.document",
  sheet: "application/vnd.google-apps.spreadsheet",
  slides: "application/vnd.google-apps.presentation",
  shortcut: "application/vnd.google-apps.shortcut",
} as const;

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  appProperties?: Record<string, string>;
  properties?: Record<string, string>;
  md5Checksum?: string;
  headRevisionId?: string;
  version?: string;
  modifiedTime?: string;
  size?: string;
  trashed?: boolean;
  driveId?: string;
}

export const FILE_FIELDS =
  "id,name,mimeType,parents,appProperties,properties,md5Checksum,headRevisionId,version,modifiedTime,size,trashed,driveId";

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const SHARED = "supportsAllDrives=true";

/** Escape a value for a Drive `q` string literal. */
export function qLit(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

function multipart(metadata: unknown, mimeType: string, content: string): { body: Uint8Array; contentType: string } {
  const boundary = `generic_translation_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const enc = new TextEncoder();
  const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`;
  const tail = `\r\n--${boundary}--`;
  const a = enc.encode(head);
  const b = enc.encode(content);
  const c = enc.encode(tail);
  const body = new Uint8Array(a.length + b.length + c.length);
  body.set(a, 0);
  body.set(b, a.length);
  body.set(c, a.length + b.length);
  return { body, contentType: `multipart/related; boundary=${boundary}` };
}

export class Drive {
  constructor(readonly http: GoogleHttp) {}

  get(fileId: string): Promise<DriveFile> {
    return this.http.json(`${API}/files/${encodeURIComponent(fileId)}?fields=${FILE_FIELDS}&${SHARED}`);
  }

  async list(q: string, pageSize = 100): Promise<DriveFile[]> {
    const out: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q,
        pageSize: String(pageSize),
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const res = await this.http.json<{ files?: DriveFile[]; nextPageToken?: string }>(`${API}/files?${params}`);
      out.push(...(res.files ?? []));
      pageToken = res.nextPageToken;
    } while (pageToken);
    return out;
  }

  listChildren(folderId: string): Promise<DriveFile[]> {
    return this.list(`${qLit(folderId)} in parents and trashed = false`);
  }

  copy(fileId: string, body: { name: string; parents?: string[]; appProperties?: Record<string, string>; properties?: Record<string, string> }): Promise<DriveFile> {
    return this.http.postJson(`${API}/files/${encodeURIComponent(fileId)}/copy?fields=${FILE_FIELDS}&${SHARED}`, body);
  }

  async download(fileId: string): Promise<string> {
    const res = await this.http.raw(`${API}/files/${encodeURIComponent(fileId)}?alt=media&${SHARED}`);
    return res.text();
  }

  /** Create a text file with metadata in one multipart upload. */
  createText(metadata: Record<string, unknown>, mimeType: string, content: string): Promise<DriveFile> {
    const { body, contentType } = multipart(metadata, mimeType, content);
    return this.http.json(`${UPLOAD}/files?uploadType=multipart&fields=${FILE_FIELDS}&${SHARED}`, {
      method: "POST",
      headers: { "content-type": contentType },
      body,
    });
  }

  /** Replace a file's content and patch its metadata in one multipart upload. */
  updateText(fileId: string, metadata: Record<string, unknown>, mimeType: string, content: string): Promise<DriveFile> {
    const { body, contentType } = multipart(metadata, mimeType, content);
    return this.http.json(`${UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=multipart&fields=${FILE_FIELDS}&${SHARED}`, {
      method: "PATCH",
      headers: { "content-type": contentType },
      body,
    });
  }

  patch(fileId: string, metadata: Record<string, unknown>): Promise<DriveFile> {
    return this.http.postJson(`${API}/files/${encodeURIComponent(fileId)}?fields=${FILE_FIELDS}&${SHARED}`, metadata, "PATCH");
  }

  trash(fileId: string): Promise<DriveFile> {
    return this.patch(fileId, { trashed: true });
  }

  /** Delete without going through the bin (used to clean up a half-written copy). */
  async remove(fileId: string): Promise<void> {
    await this.http.raw(`${API}/files/${encodeURIComponent(fileId)}?${SHARED}`, { method: "DELETE" });
  }
}

/** A stable token for "has the source changed since the last translation". */
export function sourceRevision(f: DriveFile): string {
  return f.headRevisionId ?? f.md5Checksum ?? (f.version ? `v${f.version}` : undefined) ?? f.modifiedTime ?? "unknown";
}
