import { escapeMessage, messagesCompatible, parseMessage, type MessageNode } from "@generic-translation/core";
import type { JsonObject } from "./types.js";

/**
 * Storyblok richtext is a Tiptap-style JSON document:
 * `{ type: "doc", content: [ { type: "paragraph", content: [ { type: "text", text, marks: [...] } ] } ] }`.
 * Marks are `{ type: "bold" | "italic" | "link" | ..., attrs? }`.
 *
 * Every block that directly contains inline content (paragraph, heading, ...)
 * becomes ONE message. Runs of text that share marks become numbered tags
 * (`<0>bold</0>`); inline atoms (hard_break, image, emoji, inline bloks)
 * become self-closing tags (`<1/>`) and are put back untouched.
 */

export interface RichNode extends JsonObject {
  type?: string;
  text?: string;
  content?: RichNode[];
  marks?: RichMark[];
  attrs?: JsonObject;
}
export interface RichMark extends JsonObject {
  type: string;
  attrs?: JsonObject;
}

export function isRichtextDoc(value: unknown): value is RichNode {
  return !!value && typeof value === "object" && (value as RichNode).type === "doc" && Array.isArray((value as RichNode).content);
}

/** Block types whose inline content is not prose. */
const NON_TRANSLATABLE_BLOCKS = new Set(["code_block", "blok"]);

function isInlineNode(n: RichNode): boolean {
  return n.type === "text" || n.type === "hard_break" || n.type === "image" || n.type === "emoji" || n.type === "inline_blok";
}

export interface InlineEncoding {
  message: string;
  /** tag name -> mark (paired tags) */
  marks: Map<string, RichMark>;
  /** tag name -> atom node (self-closing tags) */
  atoms: Map<string, RichNode>;
}

const markKey = (m: RichMark) => JSON.stringify(m);

/** Encode a run of inline nodes as a message with numbered tags. */
export function encodeInline(nodes: RichNode[]): InlineEncoding {
  const marks = new Map<string, RichMark>();
  const atoms = new Map<string, RichNode>();
  let counter = 0;
  let out = "";
  const stack: { key: string; name: string }[] = [];
  const closeTo = (depth: number) => {
    while (stack.length > depth) out += `</${stack.pop()!.name}>`;
  };
  for (const n of nodes) {
    if (n.type === "text") {
      if (!n.text) continue;
      const ms = n.marks ?? [];
      let common = 0;
      while (common < stack.length && common < ms.length && stack[common]!.key === markKey(ms[common]!)) common++;
      closeTo(common);
      for (let i = common; i < ms.length; i++) {
        const name = String(counter++);
        marks.set(name, ms[i]!);
        stack.push({ key: markKey(ms[i]!), name });
        out += `<${name}>`;
      }
      out += escapeMessage(n.text);
    } else {
      closeTo(0);
      const name = String(counter++);
      atoms.set(name, n);
      out += `<${name}/>`;
    }
  }
  closeTo(0);
  return { message: out, marks, atoms };
}

/** Does the message contain anything worth translating (a letter or digit outside tags)? */
function hasProse(message: string): boolean {
  return /[\p{L}\p{N}]/u.test(message.replace(/<\/?\d+\/?>/g, ""));
}

/** Decode a translated message back into inline nodes. Throws if it is incompatible. */
export function decodeInline(translated: string, enc: InlineEncoding, source: string): RichNode[] {
  const compat = messagesCompatible(source, translated);
  if (!compat.ok) throw new Error(`Incompatible translation: ${compat.problems.join("; ")}`);
  const ast = parseMessage(translated);
  const out: RichNode[] = [];
  const walk = (nodes: MessageNode[], active: RichMark[]) => {
    for (const n of nodes) {
      if (n.type === "text") {
        if (n.value === "") continue;
        const node: RichNode = { type: "text", text: n.value };
        if (active.length) node.marks = active.map((m) => structuredClone(m));
        out.push(node);
      } else if (n.type === "tag") {
        if (n.selfClosing) {
          const atom = enc.atoms.get(n.name);
          if (!atom) throw new Error(`Unknown tag <${n.name}/>`);
          out.push(structuredClone(atom));
        } else {
          const mark = enc.marks.get(n.name);
          if (!mark) throw new Error(`Unknown tag <${n.name}>`);
          walk(n.children, [...active, mark]);
        }
      } else {
        throw new Error(`Unexpected ${n.type} in translated richtext message`);
      }
    }
  };
  walk(ast, []);
  return out;
}

export interface RichBlockRef {
  /** path of child indexes from the doc root to the block */
  path: number[];
  encoding: InlineEncoding;
}

/** Find every block whose inline children should be translated. */
export function collectBlocks(doc: RichNode): RichBlockRef[] {
  const refs: RichBlockRef[] = [];
  const visit = (node: RichNode, path: number[]) => {
    const kids = node.content;
    if (!Array.isArray(kids) || kids.length === 0) return;
    if (node.type && NON_TRANSLATABLE_BLOCKS.has(node.type)) return;
    if (kids.every(isInlineNode)) {
      if (node.type === "doc") return;
      const encoding = encodeInline(kids);
      if (hasProse(encoding.message)) refs.push({ path, encoding });
      return;
    }
    kids.forEach((k, i) => visit(k, [...path, i]));
  };
  visit(doc, []);
  return refs;
}

/** Nested components embedded in richtext (`blok` nodes carry `attrs.body`). */
export function collectEmbeddedBloks(doc: RichNode): JsonObject[] {
  const found: JsonObject[] = [];
  const visit = (n: RichNode) => {
    if (n.type === "blok" && Array.isArray(n.attrs?.body)) {
      for (const b of n.attrs!.body as unknown[]) if (b && typeof b === "object") found.push(b as JsonObject);
    }
    n.content?.forEach(visit);
  };
  visit(doc);
  return found;
}

/**
 * Build a new document with translated blocks. Untouched subtrees are shared
 * with the input (so embedded bloks edited in place stay edited).
 * `translations[i]` belongs to `blocks[i]`; `undefined` or an unusable
 * translation keeps the source block and is reported through `warn`.
 */
export function rebuildRichtext(
  doc: RichNode,
  blocks: RichBlockRef[],
  translations: (string | undefined)[],
  warn: (msg: string) => void,
): RichNode {
  const replacements = new Map<string, RichNode[]>();
  blocks.forEach((b, i) => {
    const t = translations[i];
    if (t === undefined) {
      warn(`richtext block ${b.path.join(".")}: no translation, kept source`);
      return;
    }
    try {
      replacements.set(b.path.join("."), decodeInline(t, b.encoding, b.encoding.message));
    } catch (err) {
      warn(`richtext block ${b.path.join(".")}: ${(err as Error).message}; kept source`);
    }
  });
  const copy = (node: RichNode, path: number[]): RichNode => {
    const rep = replacements.get(path.join("."));
    if (rep && node.type !== "doc") return { ...node, content: rep };
    if (!Array.isArray(node.content)) return node;
    return { ...node, content: node.content.map((k, i) => copy(k, [...path, i])) };
  };
  return copy(doc, []);
}
