import { describe, expect, it } from "vitest";
import { blockToMessage, messageToBlock, type PortableTextBlock } from "../src/core/index.js";
import { articleDoc } from "./helpers/fixtures.js";

const span = (text: string, marks: string[] = [], key?: string) => ({ _type: "span", ...(key ? { _key: key } : {}), text, marks });
const block = (children: any[], extra: object = {}): PortableTextBlock => ({
  _type: "block", _key: "k", style: "normal", markDefs: [], children, ...extra,
});
const normalize = (b: PortableTextBlock) => ({
  ...b,
  children: b.children!.map((c) => (c.marks ? { ...c, marks: [...c.marks].sort() } : c)),
});

describe("blockToMessage", () => {
  it("emits plain text untouched", () => {
    expect(blockToMessage(block([span("Hello")])).message).toBe("Hello");
  });
  it("numbers mark runs in document order", () => {
    const b = block([span("a "), span("b", ["strong"]), span(" c "), span("d", ["em"])]);
    expect(blockToMessage(b).message).toBe("a <0>b</0> c <1>d</1>");
  });
  it("shares a tag across spans that keep a mark active", () => {
    const b = block([span("x", ["strong"]), span("y", ["strong", "em"]), span("z", ["strong"])]);
    expect(blockToMessage(b).message).toBe("<0>x<1>y</1>z</0>");
  });
  it("reopens marks when the nesting order differs", () => {
    const b = block([span("x", ["em"]), span("y", ["strong", "em"])]);
    // stack [em]; y adds strong inside
    expect(blockToMessage(b).message).toBe("<0>x<1>y</1></0>");
    const c = block([span("x", ["strong", "em"]), span("y", ["em"])]);
    expect(blockToMessage(c).message).toBe("<0><1>x</1></0><2>y</2>");
  });
  it("represents link annotations by their markDef key", () => {
    const b = block([span("see "), span("docs", ["l1"])], { markDefs: [{ _key: "l1", _type: "link", href: "https://x.test" }] });
    expect(blockToMessage(b).message).toBe("see <0>docs</0>");
  });
  it("uses self-closing tags for inline objects, which do not break surrounding marks", () => {
    const b = block([span("a", ["strong"]), { _type: "mention", _key: "m", label: "L" }, span("b", ["strong"])]);
    expect(blockToMessage(b).message).toBe("<0>a<1/>b</0>");
  });
  it("escapes ICU syntax in text", () => {
    expect(blockToMessage(block([span("use {x} and <b>")])).message).toBe("use '{'x'}' and '<'b>");
  });
});

describe("messageToBlock", () => {
  it("round-trips an identity translation exactly (single marks)", () => {
    const b = articleDoc().body[1] as PortableTextBlock;
    const { message } = blockToMessage(b);
    expect(normalize(messageToBlock(b, message))).toEqual(normalize(b));
  });
  it("round-trips text containing braces", () => {
    const b = articleDoc().body[1] as PortableTextBlock;
    const out = messageToBlock(b, blockToMessage(b).message);
    expect(out.children!.at(-1).text).toBe(" {not a variable} done.");
  });
  it("preserves block fields, markDefs and keys", () => {
    const b = articleDoc().body[4] as PortableTextBlock;
    const out = messageToBlock(b, "Elemento uno");
    expect(out).toMatchObject({ _key: "b3", listItem: "bullet", level: 1, style: "normal", markDefs: [] });
    expect(out.children).toEqual([{ _type: "span", _key: "b3s0", text: "Elemento uno", marks: [] }]);
  });
  it("follows tags when the translator reorders mark runs", () => {
    const b = block(
      [span("Read the "), span("docs", ["l1"]), span(" and "), span("bold", ["strong"]), span(".")],
      { markDefs: [{ _key: "l1", _type: "link", href: "https://x.test" }] },
    );
    const out = messageToBlock(b, "Lea lo <1>negrita</1> y la <0>documentación</0>.");
    expect(out.children!.map((c) => [c.text, c.marks])).toEqual([
      ["Lea lo ", []],
      ["negrita", ["strong"]],
      [" y la ", []],
      ["documentación", ["l1"]],
      [".", []],
    ]);
    expect(out.markDefs).toEqual(b.markDefs);
  });
  it("keeps nested marks nested after translation", () => {
    const b = block([span("x", ["strong"]), span("y", ["strong", "em"])]);
    const out = messageToBlock(b, "<0>equis <1>ye</1></0>");
    expect(out.children!.map((c) => [c.text, c.marks])).toEqual([["equis ", ["strong"]], ["ye", ["strong", "em"]]]);
  });
  it("moves inline objects with their tag and keeps them verbatim", () => {
    const m = { _type: "mention", _key: "m", label: "Ada" };
    const b = block([span("Hi "), m, span(" there")]);
    const out = messageToBlock(b, "Allí <0/> hola");
    expect(out.children!.map((c) => c.text ?? c.label)).toEqual(["Allí ", "Ada", " hola"]);
    expect(out.children![1]).toBe(m);
  });
  it("closes marks before an inline object that is not inside them", () => {
    const m = { _type: "mention", _key: "m", label: "Ada" };
    expect(blockToMessage(block([span("a", ["strong"]), m, span("b")])).message).toBe("<0>a</0><1/>b");
  });
  it("generates unique keys for extra spans and reuses original keys in order", () => {
    const b = block([span("one", [], "a"), span("two", ["strong"], "b")]);
    const out = messageToBlock(b, "uno <0>dos</0> tres <0>x</0>".replace(/ <0>x<\/0>/, ""));
    const keys = out.children!.map((c) => c._key);
    expect(keys.slice(0, 2)).toEqual(["a", "b"]);
    expect(new Set(keys).size).toBe(keys.length);
  });
  it("tolerates a translator that drops a tag by treating its children as plain text", () => {
    const b = block([span("a "), span("b", ["strong"])]);
    const out = messageToBlock(b, "a b");
    expect(out.children!.map((c) => c.text).join("")).toBe("a b");
  });
  it("keeps one empty span when the translation is empty", () => {
    const out = messageToBlock(block([span("x", [], "kk")]), "");
    expect(out.children).toEqual([{ _type: "span", _key: "kk", text: "", marks: [] }]);
  });
  it("unescapes ICU quoting", () => {
    const out = messageToBlock(block([span("x")]), "use '{'y'}'");
    expect(out.children![0].text).toBe("use {y}");
  });
});
