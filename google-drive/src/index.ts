import type { GenericTranslationOptions } from "@generic-translation/core";
import { type DriveAuth } from "./auth.js";
import { Drive, MIME, qLit, sourceRevision, type DriveFile } from "./drive.js";
import { GoogleHttp } from "./http.js";
import { applyDocRequests, buildDocRequests, docChunks, getDocument, planDoc } from "./docs.js";
import { applySlideRequests, buildSlideRequests, getPresentation, planSlides, presentationChunks } from "./slides.js";
import { readSheetCells, writeSheetCells } from "./sheets.js";
import { MessageTranslator, detectFileFormat, toGenericTranslation, type GenericTranslationInput, type GenericTranslationLike } from "./translate.js";

export { DRIVE_SCOPE, signServiceAccountJwt, createTokenProvider } from "./auth.js";
export type { DriveAuth, ServiceAccountKey, SignJwtOptions } from "./auth.js";
export { GoogleApiError, GoogleHttp } from "./http.js";
export { Drive, MIME, qLit, sourceRevision } from "./drive.js";
export type { DriveFile } from "./drive.js";
export { extractChunks, buildMessage, piecesFromTranslation, planEdit } from "./text.js";
export type { Chunk, Elem, EditOp, Piece, Run } from "./text.js";
export { docChunks, buildDocRequests, docSegments } from "./docs.js";
export { presentationChunks, buildSlideRequests } from "./slides.js";
export { isTranslatableCell, readSheetCells, colLetters, rangeOrigin } from "./sheets.js";
export { detectFileFormat, MessageTranslator } from "./translate.js";
export type { GenericTranslationLike, GenericTranslationInput } from "./translate.js";

export const PROP_SOURCE_ID = "genericTranslationSourceId";
export const PROP_LOCALE = "genericTranslationLocale";
export const PROP_REVISION = "genericTranslationSourceRev";

export type FileKind = "doc" | "sheet" | "slides" | "file" | "folder" | "unsupported";
export type Action = "created" | "updated" | "skipped" | "dry-run" | "unsupported" | "error";

export interface DriveTranslateOptions {
  /** OAuth access token (or provider) or service-account credentials. */
  auth: DriveAuth;
  /** A `GenericTranslation` client (or anything shaped like it) or options to build one. */
  genericTranslation: GenericTranslationInput;
  /** Target locales, e.g. `["es", "fr"]`. */
  locales: string[];
  sourceLocale?: string;
  /** Put translated copies here instead of next to the source. Required for service accounts in practice. */
  targetFolderId?: string;
  /** Default: `<name> (<locale>)`; for plain files the suffix goes before the extension. */
  nameTemplate?: (info: { name: string; base: string; ext: string; locale: string; file: DriveFile }) => string;
  /** Plan and report; write nothing to Drive. */
  dryRun?: boolean;
  /** Re-translate even when the source revision is unchanged. */
  force?: boolean;
  /** Where idempotency markers live. `appProperties` are private to your OAuth client; `properties` are visible to all apps. */
  propertyStore?: "appProperties" | "properties";
  /** When a Doc/Sheet/Slides copy is stale: trash the old copy after the new one is written (default) or keep it. */
  staleCopies?: "trash" | "keep";
  /** Override the Generic Translation `fileFormat` for plain files. */
  fileFormat?: import("@generic-translation/core").FileFormat;
  /** Refuse plain files above this size (default 5 MB). */
  maxFileBytes?: number;
  /** Plain-file translation poll settings. */
  fileTimeoutMs?: number;
  filePollMs?: number;
  /** Injectable fetch (tests, Workers service bindings). */
  fetch?: typeof fetch;
  maxRetries?: number;
  retryBaseMs?: number;
  onResult?: (r: TranslateResult) => void;
}

export interface TranslateResult {
  sourceId: string;
  sourceName: string;
  kind: FileKind;
  locale: string;
  action: Action;
  targetId?: string;
  targetName?: string;
  /** Number of translatable units found (paragraph chunks, cells, or 1 for a plain file). */
  units?: number;
  warnings: string[];
  error?: string;
}

interface Env {
  drive: Drive;
  http: GoogleHttp;
  genericTranslation: GenericTranslationLike;
  o: DriveTranslateOptions;
}

function makeEnv(o: DriveTranslateOptions): Env {
  const http = new GoogleHttp({
    auth: o.auth,
    ...(o.fetch ? { fetch: o.fetch } : {}),
    ...(o.maxRetries !== undefined ? { maxRetries: o.maxRetries } : {}),
    ...(o.retryBaseMs !== undefined ? { retryBaseMs: o.retryBaseMs } : {}),
  });
  return { drive: new Drive(http), http, genericTranslation: toGenericTranslation(o.genericTranslation), o };
}

export function kindOf(file: DriveFile): FileKind {
  switch (file.mimeType) {
    case MIME.doc:
      return "doc";
    case MIME.sheet:
      return "sheet";
    case MIME.slides:
      return "slides";
    case MIME.folder:
      return "folder";
    default:
      return file.mimeType.startsWith("application/vnd.google-apps.") ? "unsupported" : "file";
  }
}

function nameFor(file: DriveFile, locale: string, o: DriveTranslateOptions, native: boolean): string {
  const dot = native ? -1 : file.name.lastIndexOf(".");
  const base = dot > 0 ? file.name.slice(0, dot) : file.name;
  const ext = dot > 0 ? file.name.slice(dot) : "";
  if (o.nameTemplate) return o.nameTemplate({ name: file.name, base, ext, locale, file });
  return `${base} (${locale})${ext}`;
}

function propsOf(f: DriveFile, store: "appProperties" | "properties"): Record<string, string> {
  return f[store] ?? {};
}

function isGenerated(f: DriveFile): boolean {
  return Boolean(f.appProperties?.[PROP_SOURCE_ID] ?? f.properties?.[PROP_SOURCE_ID]);
}

async function findExisting(env: Env, src: DriveFile, locale: string, parent: string | undefined): Promise<DriveFile | undefined> {
  const store = env.o.propertyStore ?? "appProperties";
  const clauses = [
    `${store} has { key=${qLit(PROP_SOURCE_ID)} and value=${qLit(src.id)} }`,
    `${store} has { key=${qLit(PROP_LOCALE)} and value=${qLit(locale)} }`,
    "trashed = false",
  ];
  if (parent) clauses.push(`${qLit(parent)} in parents`);
  const found = await env.drive.list(clauses.join(" and "));
  // Prefer the most recently modified, in case an earlier run left duplicates.
  return found.sort((a, b) => (b.modifiedTime ?? "").localeCompare(a.modifiedTime ?? ""))[0];
}

function markers(src: DriveFile, locale: string): Record<string, string> {
  return { [PROP_SOURCE_ID]: src.id, [PROP_LOCALE]: locale, [PROP_REVISION]: sourceRevision(src) };
}

async function translateNative(env: Env, src: DriveFile, kind: "doc" | "sheet" | "slides", locale: string, result: TranslateResult): Promise<void> {
  const o = env.o;
  const store = o.propertyStore ?? "appProperties";
  const parent = o.targetFolderId ?? src.parents?.[0];
  const rev = sourceRevision(src);
  const existing = await findExisting(env, src, locale, parent);
  if (existing) result.targetId = existing.id;
  if (existing && !o.force && propsOf(existing, store)[PROP_REVISION] === rev) {
    result.action = "skipped";
    result.targetName = existing.name;
    return;
  }
  const tr = new MessageTranslator(env.genericTranslation, locale, result.warnings);

  // 1. Read the source, translate everything (fills the cache; nothing is written yet).
  let readSource: () => Promise<number>;
  let apply: (copyId: string) => Promise<void>;
  if (kind === "doc") {
    readSource = async () => {
      const doc = await getDocument(env.http, src.id);
      const planned = await planDoc(doc, tr.translate, result.warnings);
      return docChunks(doc).reduce((n, g) => n + g.chunks.length, 0) || planned.length;
    };
    apply = async (copyId) => {
      const doc = await getDocument(env.http, copyId);
      const planned = await planDoc(doc, tr.translate, []);
      await applyDocRequests(env.http, copyId, buildDocRequests(planned));
    };
  } else if (kind === "slides") {
    readSource = async () => {
      const p = await getPresentation(env.http, src.id);
      await planSlides(p, tr.translate, result.warnings);
      return presentationChunks(p).reduce((n, g) => n + g.chunks.length, 0);
    };
    apply = async (copyId) => {
      const p = await getPresentation(env.http, copyId);
      const planned = await planSlides(p, tr.translate, []);
      await applySlideRequests(env.http, copyId, buildSlideRequests(planned));
    };
  } else {
    readSource = async () => {
      const cells = await readSheetCells(env.http, src.id);
      await tr.translate(cells.map((c) => c.value));
      return cells.length;
    };
    apply = async (copyId) => {
      const cells = await readSheetCells(env.http, copyId);
      const out = await tr.translate(cells.map((c) => c.value));
      const writes: { a1: string; value: string }[] = [];
      cells.forEach((c, i) => {
        const t = out[i];
        if (t !== undefined && t !== c.value) writes.push({ a1: c.a1, value: t });
      });
      await writeSheetCells(env.http, copyId, writes);
    };
  }
  result.units = await readSource();
  if (o.dryRun) {
    result.action = "dry-run";
    return;
  }

  // 2. Copy, then rewrite the copy's text. A failed rewrite deletes the half-made copy.
  const name = nameFor(src, locale, o, true);
  const body: { name: string; parents?: string[]; appProperties?: Record<string, string>; properties?: Record<string, string> } = {
    name,
    [store]: markers(src, locale),
  };
  if (parent) body.parents = [parent];
  const copy = await env.drive.copy(src.id, body);
  try {
    await apply(copy.id);
  } catch (err) {
    await env.drive.remove(copy.id).catch(() => undefined);
    throw err;
  }
  result.targetId = copy.id;
  result.targetName = name;
  result.action = existing ? "updated" : "created";
  if (existing && (o.staleCopies ?? "trash") === "trash") await env.drive.trash(existing.id);
}

async function translatePlain(env: Env, src: DriveFile, locale: string, result: TranslateResult): Promise<void> {
  const o = env.o;
  const store = o.propertyStore ?? "appProperties";
  const format = o.fileFormat ?? detectFileFormat(src.name, src.mimeType);
  if (!format) {
    result.action = "unsupported";
    result.error = `No Generic Translation file format for ${src.name} (${src.mimeType})`;
    return;
  }
  const parent = o.targetFolderId ?? src.parents?.[0];
  const rev = sourceRevision(src);
  const existing = await findExisting(env, src, locale, parent);
  if (existing) result.targetId = existing.id;
  if (existing && !o.force && propsOf(existing, store)[PROP_REVISION] === rev) {
    result.action = "skipped";
    result.targetName = existing.name;
    return;
  }
  const max = o.maxFileBytes ?? 5 * 1024 * 1024;
  if (src.size && Number(src.size) > max) {
    result.action = "unsupported";
    result.error = `File is ${src.size} bytes, over the ${max} byte limit`;
    return;
  }
  result.units = 1;
  if (o.dryRun) {
    result.action = "dry-run";
    return;
  }
  const content = await env.drive.download(src.id);
  if (content.includes("\u0000")) {
    result.action = "unsupported";
    result.error = "File looks binary";
    return;
  }
  const up = await env.genericTranslation.uploadFile({
    fileName: src.name,
    fileFormat: format,
    content,
    locales: [locale],
    ...(o.sourceLocale ? { sourceLocale: o.sourceLocale } : {}),
  });
  const job = await env.genericTranslation.waitForJob(up.jobId, { timeoutMs: o.fileTimeoutMs ?? 120_000, ...(o.filePollMs !== undefined ? { intervalMs: o.filePollMs } : {}) });
  if (job.status === "failed") throw new Error(`Generic Translation file job failed${job.error ? `: ${job.error}` : ""}`);
  const deadline = Date.now() + (o.fileTimeoutMs ?? 120_000);
  let translated: string | undefined;
  for (;;) {
    const f = await env.genericTranslation.downloadFile(up.fileId, locale);
    if (f.status === "ready" && f.content !== undefined) {
      translated = f.content;
      break;
    }
    if (Date.now() > deadline) throw new Error("Timed out waiting for the translated file");
    await new Promise((r) => setTimeout(r, o.filePollMs ?? 1000));
  }
  const name = nameFor(src, locale, o, false);
  const mime = src.mimeType || "text/plain";
  if (existing) {
    const upd = await env.drive.updateText(existing.id, { name, [store]: markers(src, locale) }, mime, translated);
    result.targetId = upd.id;
    result.action = "updated";
  } else {
    const meta: Record<string, unknown> = { name, mimeType: mime, [store]: markers(src, locale) };
    if (parent) meta.parents = [parent];
    const created = await env.drive.createText(meta, mime, translated);
    result.targetId = created.id;
    result.action = "created";
  }
  result.targetName = name;
}

async function translateFileForLocale(env: Env, src: DriveFile, locale: string): Promise<TranslateResult> {
  const kind = kindOf(src);
  const result: TranslateResult = { sourceId: src.id, sourceName: src.name, kind, locale, action: "error", warnings: [] };
  try {
    if (kind === "unsupported" || kind === "folder") {
      result.action = "unsupported";
      result.error = kind === "folder" ? "Use translateDriveFolder for folders" : `Unsupported Google file type ${src.mimeType}`;
    } else if (kind === "file") await translatePlain(env, src, locale, result);
    else await translateNative(env, src, kind, locale, result);
  } catch (err) {
    result.action = "error";
    result.error = err instanceof Error ? err.message : String(err);
  }
  env.o.onResult?.(result);
  return result;
}

/** Translate one Drive file (Doc, Sheet, Slides, or a plain text-like file) into each of `options.locales`. */
export async function translateDriveFile(options: DriveTranslateOptions & { fileId: string }): Promise<TranslateResult[]> {
  const env = makeEnv(options);
  const src = await env.drive.get(options.fileId);
  const out: TranslateResult[] = [];
  for (const locale of options.locales) out.push(await translateFileForLocale(env, src, locale));
  return out;
}

export interface FolderFilters {
  /** Glob (`*`, `?`) or RegExp tested against the file name and its path under the folder. Empty = everything. */
  include?: (string | RegExp)[];
  exclude?: (string | RegExp)[];
  /** Restrict to these kinds. */
  kinds?: FileKind[];
  /** Only files modified after this ISO date/time. */
  modifiedAfter?: string;
  /** Custom predicate, applied last. */
  filter?: (file: DriveFile, path: string) => boolean;
  /** Stop after this many source files. */
  maxFiles?: number;
}

export interface TranslateFolderOptions extends DriveTranslateOptions, FolderFilters {
  folderId: string;
  /** Descend into sub-folders (default true). */
  recursive?: boolean;
  /** Files processed in parallel (default 2). */
  concurrency?: number;
}

function globToRegExp(glob: string): RegExp {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0001").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0001/g, ".*");
  return new RegExp(`^${esc}$`, "i");
}

function matches(patterns: (string | RegExp)[], name: string, path: string): boolean {
  return patterns.some((p) => {
    const re = typeof p === "string" ? globToRegExp(p) : p;
    return re.test(name) || re.test(path);
  });
}

/** Translate every matching file under a folder (recursively by default). */
export async function translateDriveFolder(options: TranslateFolderOptions): Promise<TranslateResult[]> {
  const env = makeEnv(options);
  const files: { file: DriveFile; path: string }[] = [];
  const walk = async (folderId: string, prefix: string): Promise<void> => {
    for (const f of await env.drive.listChildren(folderId)) {
      if (options.maxFiles !== undefined && files.length >= options.maxFiles) return;
      const path = prefix + f.name;
      if (f.mimeType === MIME.folder) {
        if (options.recursive !== false) await walk(f.id, `${path}/`);
        continue;
      }
      if (f.mimeType === MIME.shortcut || isGenerated(f)) continue; // our own outputs, and shortcuts
      const kind = kindOf(f);
      if (options.kinds && !options.kinds.includes(kind)) continue;
      if (options.include?.length && !matches(options.include, f.name, path)) continue;
      if (options.exclude?.length && matches(options.exclude, f.name, path)) continue;
      if (options.modifiedAfter && (f.modifiedTime ?? "") <= options.modifiedAfter) continue;
      if (options.filter && !options.filter(f, path)) continue;
      files.push({ file: f, path });
    }
  };
  await walk(options.folderId, "");

  const results: TranslateResult[][] = files.map(() => []);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= files.length) return;
      for (const locale of options.locales) results[i]!.push(await translateFileForLocale(env, files[i]!.file, locale));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(options.concurrency ?? 2, files.length || 1)) }, worker));
  return results.flat();
}

export type { GenericTranslationOptions };
