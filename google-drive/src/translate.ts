import { Loqua, type FileFormat, type LoquaOptions, type TranslateRequest, type TranslationResult } from "@loqua/core";

/** The subset of `Loqua` this package uses (so tests and callers can inject a fake). */
export interface LoquaLike {
  translateMany(requests: TranslateRequest[], targetLocale: string): Promise<TranslationResult[]>;
  uploadFile: Loqua["uploadFile"];
  waitForJob: Loqua["waitForJob"];
  downloadFile: Loqua["downloadFile"];
}

export type LoquaInput = LoquaLike | LoquaOptions;

export function toLoqua(input: LoquaInput): LoquaLike {
  if (typeof (input as LoquaLike).translateMany === "function") return input as LoquaLike;
  return new Loqua(input as LoquaOptions);
}

/** Translates ICU messages with a per-locale cache, so repeated strings are sent once. */
export class MessageTranslator {
  private cache = new Map<string, string | undefined>();
  sent = 0;
  constructor(
    private loqua: LoquaLike,
    private locale: string,
    private warnings: string[],
  ) {}

  /** Returns translations aligned with `messages`; `undefined` where the API reported a failure. */
  readonly translate = async (messages: string[]): Promise<(string | undefined)[]> => {
    const pending = [...new Set(messages.filter((m) => !this.cache.has(m)))];
    if (pending.length) {
      this.sent += pending.length;
      const results = await this.loqua.translateMany(
        pending.map((source) => ({ source })),
        this.locale,
      );
      pending.forEach((m, i) => {
        const r = results[i];
        if (r?.success && typeof r.translation === "string") this.cache.set(m, r.translation);
        else {
          this.cache.set(m, undefined);
          this.warnings.push(`Loqua could not translate ${JSON.stringify(m.slice(0, 50))}${r?.error ? `: ${r.error}` : ""}`);
        }
      });
    }
    return messages.map((m) => this.cache.get(m));
  };
}

export const FILE_FORMAT_BY_EXT: Record<string, FileFormat> = {
  txt: "txt",
  text: "txt",
  md: "md",
  markdown: "md",
  mdx: "mdx",
  html: "html",
  htm: "html",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  srt: "srt",
  po: "po",
  strings: "strings",
  resx: "resx",
  xlf: "xliff",
  xliff: "xliff",
  csv: "csv",
};

const FORMAT_BY_MIME: Record<string, FileFormat> = {
  "text/plain": "txt",
  "text/markdown": "md",
  "text/html": "html",
  "application/json": "json",
  "text/yaml": "yaml",
  "application/x-yaml": "yaml",
  "application/yaml": "yaml",
  "text/csv": "csv",
};

export function detectFileFormat(name: string, mimeType: string): FileFormat | undefined {
  const dot = name.lastIndexOf(".");
  if (dot > 0) {
    const f = FILE_FORMAT_BY_EXT[name.slice(dot + 1).toLowerCase()];
    if (f) return f;
  }
  return FORMAT_BY_MIME[mimeType];
}
