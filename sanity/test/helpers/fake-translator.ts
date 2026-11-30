import { escapeMessage, parseMessage, type MessageNode } from "@generic-translation/core";
import type { TranslateInput, Translator } from "../../src/core/index.js";

function ser(nodes: MessageNode[], f: (t: string) => string): string {
  return nodes
    .map((n) => {
      if (n.type === "text") return escapeMessage(f(n.value));
      if (n.type === "tag") return n.selfClosing ? `<${n.name}/>` : `<${n.name}>${ser(n.children, f)}</${n.name}>`;
      throw new Error("unsupported node " + n.type);
    })
    .join("");
}

export interface FakeOpts {
  /** For ICU messages, swap the first two top-level nodes that contain text/tag content. */
  reorder?: boolean;
  fail?: (i: TranslateInput) => boolean;
  calls?: TranslateInput[][];
}

/** Marks translated text with the locale so tests can see what was translated; keeps tags intact. */
export function fakeTranslator(opts: FakeOpts = {}): Translator {
  return async (inputs, locale) => {
    opts.calls?.push(inputs);
    return inputs.map((i) => {
      if (opts.fail?.(i)) return { error: "boom" };
      if (i.dataFormat === "STRING") return { translation: `[${locale}] ${i.source}` };
      let nodes = parseMessage(i.source);
      const f = (t: string) => (t.trim() ? t.replace(/(\S+)/, `[${locale}]$1`) : t);
      if (opts.reorder) {
        const idx = nodes.map((n, k) => (n.type === "tag" && !n.selfClosing ? k : -1)).filter((k) => k >= 0);
        if (idx.length >= 2) {
          nodes = nodes.slice();
          const [a, b] = [idx[0]!, idx[1]!];
          [nodes[a], nodes[b]] = [nodes[b]!, nodes[a]!];
        }
      }
      return { translation: ser(nodes, f) };
    });
  };
}
