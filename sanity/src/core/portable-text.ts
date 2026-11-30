import { escapeMessage, parseMessage, type MessageNode } from "@generic-translation/core";

/* eslint-disable @typescript-eslint/no-explicit-any */

export type PortableTextBlock = {
  _type: "block";
  _key?: string;
  style?: string;
  children?: any[];
  markDefs?: any[];
  [k: string]: unknown;
};

type TagInfo = { kind: "mark"; mark: string } | { kind: "object"; child: any };

export interface BlockMessage {
  message: string;
  tags: Map<string, TagInfo>;
}

export function isSpan(child: any): boolean {
  return !!child && typeof child === "object" && typeof child.text === "string" && (child._type === "span" || child._type === undefined);
}

export function isBlock(value: any): value is PortableTextBlock {
  return !!value && typeof value === "object" && value._type === "block" && Array.isArray(value.children);
}

/** Plain text of a block (spans only). */
export function blockText(block: PortableTextBlock): string {
  return (block.children ?? []).filter(isSpan).map((c) => c.text).join("");
}

/**
 * Serialize a block to one message. Each mark run (a decorator such as `strong`, or a link annotation) becomes a
 * numbered tag `<0>…</0>` in document order; inline objects become self-closing tags `<1/>`. Marks that stay
 * active across spans share a single tag, so the translator sees `<0>bold <1>and italic</1></0>`.
 */
export function blockToMessage(block: PortableTextBlock): BlockMessage {
  const tags = new Map<string, TagInfo>();
  const stack: { mark: string; id: number }[] = [];
  let out = "";
  let next = 0;
  const closeTo = (len: number) => {
    while (stack.length > len) out += `</${stack.pop()!.id}>`;
  };
  const kids = block.children ?? [];
  for (let ci = 0; ci < kids.length; ci++) {
    const child = kids[ci];
    if (isSpan(child)) {
      const text: string = child.text;
      if (text === "") continue;
      const marks: string[] = [...new Set<string>(Array.isArray(child.marks) ? child.marks : [])];
      let keep = 0;
      while (keep < stack.length && marks.includes(stack[keep]!.mark)) keep++;
      closeTo(keep);
      for (const m of marks) {
        if (stack.some((s) => s.mark === m)) continue;
        const id = next++;
        tags.set(String(id), { kind: "mark", mark: m });
        out += `<${id}>`;
        stack.push({ mark: m, id });
      }
      out += escapeMessage(text);
    } else {
      // An inline object stays inside the open marks only if the next span continues them.
      const following = kids.slice(ci + 1).find((c) => isSpan(c) && c.text !== "");
      const nextMarks: string[] = following && Array.isArray(following.marks) ? following.marks : [];
      let keep = 0;
      while (keep < stack.length && nextMarks.includes(stack[keep]!.mark)) keep++;
      closeTo(keep);
      const id = next++;
      tags.set(String(id), { kind: "object", child });
      out += `<${id}/>`;
    }
  }
  closeTo(0);
  return { message: out, tags };
}

interface Piece {
  text?: string;
  marks: string[];
  object?: any;
}

function collect(nodes: MessageNode[], marks: string[], tags: Map<string, TagInfo>, out: Piece[]): void {
  for (const n of nodes) {
    if (n.type === "text") {
      out.push({ text: n.value, marks });
    } else if (n.type === "tag") {
      const info = tags.get(n.name);
      if (!info) {
        collect(n.children, marks, tags, out);
      } else if (info.kind === "object") {
        out.push({ object: info.child, marks: [] });
      } else {
        collect(n.children, marks.includes(info.mark) ? marks : [...marks, info.mark], tags, out);
      }
    } else {
      throw new Error(`Unexpected ${n.type} node in a Portable Text message`);
    }
  }
}

/**
 * Rebuild a block from a translated message. Block fields, `markDefs`, `_key`, inline objects (by tag number, so
 * the translator may move them) and span `_key`s (reused in order) are preserved. Marks follow the tags, so a
 * translator that reorders runs reorders the formatting with them.
 */
export function messageToBlock(block: PortableTextBlock, translated: string): PortableTextBlock {
  const { tags } = blockToMessage(block);
  const pieces: Piece[] = [];
  collect(parseMessage(translated), [], tags, pieces);
  // merge adjacent text pieces with equal marks
  const merged: Piece[] = [];
  for (const p of pieces) {
    const last = merged[merged.length - 1];
    if (p.text !== undefined && last && last.text !== undefined && sameMarks(last.marks, p.marks)) last.text += p.text;
    else merged.push({ ...p });
  }
  const origKeys = (block.children ?? []).filter(isSpan).map((c) => c._key as string | undefined);
  let spanIdx = 0;
  const used = new Set<string>((block.children ?? []).map((c: any) => c?._key).filter(Boolean));
  const children: any[] = merged
    .filter((p) => p.object !== undefined || (p.text ?? "") !== "")
    .map((p) => {
      if (p.object !== undefined) return p.object;
      const orig = origKeys[spanIdx];
      let key = orig;
      if (!key) {
        const base = `${block._key ?? "b"}s${spanIdx}`;
        key = base;
        let n = 0;
        while (used.has(key)) key = `${base}_${++n}`;
      }
      spanIdx++;
      used.add(key);
      return { _type: "span", _key: key, text: p.text, marks: p.marks };
    });
  if (children.length === 0) {
    children.push({ _type: "span", ...(origKeys[0] ? { _key: origKeys[0] } : {}), text: "", marks: [] });
  }
  return { ...block, children };
}

function sameMarks(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((m) => b.includes(m));
}
