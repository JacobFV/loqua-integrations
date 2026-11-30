import { escapeMessage, parseMessage, type MessageNode, type TranslateRequest, type TranslationResult, type UploadFileBody } from "@generic-translation/core";
import type { GenericTranslationLike } from "../../src/index.js";

export interface FakeGenericTranslationOptions {
  /** Reverse the order of top-level nodes (reorders tags). */
  reverse?: boolean;
  /** Wrap text as `[loc:text]`; default true. */
  wrap?: boolean;
  /** Sources that fail. */
  fail?: (source: string) => boolean;
  /** Drop tags from the translation (simulates a bad translation). */
  dropTags?: boolean;
  /** Append an emoji (surrogate pair) to every translated text. */
  emoji?: boolean;
}

function ser(nodes: MessageNode[], wrap: (t: string) => string, dropTags: boolean): string {
  return nodes
    .map((n) => {
      if (n.type === "text") return escapeMessage(wrap(n.value));
      if (n.type === "tag") {
        const inner = ser(n.children, wrap, dropTags);
        return dropTags ? inner : `<${n.name}>${inner}</${n.name}>`;
      }
      throw new Error(`fake translator: unsupported node ${n.type}`);
    })
    .join("");
}

export class FakeGenericTranslation implements GenericTranslationLike {
  sent: { source: string; locale: string }[] = [];
  uploads: UploadFileBody[] = [];
  constructor(public opts: FakeGenericTranslationOptions = {}) {}

  translateOne(source: string, locale: string): string {
    let nodes = parseMessage(source);
    if (this.opts.reverse) nodes = [...nodes].reverse();
    const wrap = (t: string) => {
      if (!t.trim()) return t;
      const core = this.opts.wrap === false ? t : `[${locale}:${t}]`;
      return this.opts.emoji ? `${core}\u{1F30D}` : core;
    };
    return ser(nodes, wrap, !!this.opts.dropTags);
  }

  async translateMany(requests: TranslateRequest[], targetLocale: string): Promise<TranslationResult[]> {
    return requests.map((r) => {
      this.sent.push({ source: r.source, locale: targetLocale });
      if (this.opts.fail?.(r.source)) return { hash: "h", success: false, cached: false, error: "boom" };
      return { hash: "h", success: true, cached: false, translation: this.translateOne(r.source, targetLocale) };
    });
  }

  private files = new Map<string, { content: string; locale: string }>();
  async uploadFile(body: UploadFileBody) {
    this.uploads.push(body);
    const fileId = `fil_${this.files.size + 1}`;
    const locale = body.locales?.[0] ?? "xx";
    this.files.set(fileId, {
      locale,
      content: body.content
        .split("\n")
        .map((l) => (l.trim() ? `[${locale}] ${l}` : l))
        .join("\n"),
    });
    return { fileId, jobId: `job_${fileId}` };
  }
  async waitForJob(jobId: string) {
    return { id: jobId, projectId: "p", type: "file", status: "completed", total: 1, completed: 1, failed: 0, createdAt: "", updatedAt: "" } as never;
  }
  async downloadFile(fileId: string) {
    const f = this.files.get(fileId)!;
    return { status: "ready" as const, content: f.content, fileName: "x" };
  }
}
