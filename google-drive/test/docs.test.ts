import { describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { renderDoc, type BlockSpec, type RunSpec } from "./fake/docmodel.js";
import type { Style } from "./fake/textbuf.js";

const link = { link: { url: "https://example.com" } };
const bold = { bold: true };

async function run(blocks: BlockSpec[], lopts = {}, extra?: Parameters<ReturnType<typeof setup>["addDoc"]>[2], tabbed = false) {
  const t = setup(lopts);
  const src = t.addDoc("Doc", blocks, extra, tabbed);
  const [r] = await t.file(src.id);
  const copy = t.g.files.get(r!.targetId!)!;
  return { t, src, r: r!, copy, paras: t.read(copy) };
}

describe("Docs translation", () => {
  it("translates into a copy, leaves the source untouched, names and marks the copy", async () => {
    const t = setup();
    const src = t.addDoc("Guide", [{ p: "Hello world" }, { p: "Second paragraph" }]);
    const before = JSON.stringify(renderDoc(src.doc!, src.id, src.name));
    const [r] = await t.file(src.id);
    expect(r).toMatchObject({ action: "created", kind: "doc", locale: "es", targetName: "Guide (es)", units: 2 });
    expect(JSON.stringify(renderDoc(src.doc!, src.id, src.name))).toBe(before);
    const copy = t.g.files.get(r!.targetId!)!;
    expect(t.read(copy).map((p) => p.text)).toEqual(["[es:Hello world]", "[es:Second paragraph]"]);
    expect(copy.name).toBe("Guide (es)");
    expect(copy.parents).toEqual(["root-folder"]);
    expect(copy.appProperties).toMatchObject({ genericTranslationSourceId: src.id, genericTranslationLocale: "es" });
  });

  it("sends a numbered-tag message and restores link/bold styles exactly", async () => {
    const { t, paras } = await run([{ p: ["Click ", { text: "here", style: link }, " and ", { text: "bold", style: bold }, " done"] }]);
    expect(t.genericTranslation.sent[0]!.source).toBe("Click <0>here</0> and <1>bold</1> done");
    expect(paras[0]!.runs).toEqual([
      { text: "[es:Click ]", style: {} },
      { text: "[es:here]", style: link },
      { text: "[es: and ]", style: {} },
      { text: "[es:bold]", style: bold },
      { text: "[es: done]", style: {} },
    ]);
  });

  it("survives marks reordered by the translator", async () => {
    const { paras } = await run([{ p: ["A ", { text: "b", style: bold }, " c ", { text: "d", style: link }, " e"] }], { reverse: true });
    expect(paras[0]!.runs).toEqual([
      { text: "[es: e]", style: {} },
      { text: "[es:d]", style: link },
      { text: "[es: c ]", style: {} },
      { text: "[es:b]", style: bold },
      { text: "[es:A ]", style: {} },
    ]);
  });

  it("resets inherited styles: plain text after a bold-dominant run is not bold", async () => {
    const { paras } = await run([{ p: [{ text: "Loud and long bold text", style: bold }, " tail"] }]);
    // bold is dominant -> base style; " tail" is the tagged (plain) run
    expect(paras[0]!.runs).toEqual([
      { text: "[es:Loud and long bold text]", style: bold },
      { text: "[es: tail]", style: {} },
    ]);
  });

  it("handles emoji / surrogate pairs in source and translation (UTF-16 indices)", async () => {
    const { paras, t } = await run(
      [
        { p: ["Say \u{1F30D} ", { text: "bold \u{1F600}\u{1F600}", style: bold }, " end \u{1F44D}"] },
        { p: "\u{1F680} launch" },
        { p: [{ text: "\u{1F600}", style: bold }, " only emoji first"] },
      ],
      { emoji: true },
    );
    expect(t.genericTranslation.sent.length).toBe(3);
    expect(paras[0]!.runs).toEqual([
      { text: "[es:Say \u{1F30D} ]\u{1F30D}", style: {} },
      { text: "[es:bold \u{1F600}\u{1F600}]\u{1F30D}", style: bold },
      { text: "[es: end \u{1F44D}]\u{1F30D}", style: {} },
    ]);
    expect(paras[1]!.text).toBe("[es:\u{1F680} launch]\u{1F30D}");
  });

  it("works for many paragraphs (back-to-front ordering) with growing and shrinking translations", async () => {
    const blocks: BlockSpec[] = Array.from({ length: 25 }, (_, i) => ({ p: ["Paragraph ", { text: String(i), style: i % 2 ? bold : link }, " has \u{1F600} text"] }));
    const { paras } = await run(blocks, { wrap: false });
    expect(paras.map((p) => p.text)).toEqual(blocks.map((_, i) => `Paragraph ${i} has \u{1F600} text`));
    const shrink = await run(blocks, { reverse: true, wrap: false });
    expect(shrink.paras[3]!.text).toBe(" has \u{1F600} text3Paragraph ");
  });

  it("translates table cells, list items and keeps structure", async () => {
    const { paras, copy } = await run([
      { p: "Intro" },
      { table: [["Name", [{ text: "Role", style: bold }]], ["Ada", "Engineer \u{1F600}"]] },
      { p: "Item one", bullet: true },
      { p: "Item two", bullet: true },
    ]);
    expect(paras.map((p) => p.text)).toEqual(["[es:Intro]", "[es:Name]", "[es:Role]", "[es:Ada]", "[es:Engineer \u{1F600}]", "[es:Item one]", "[es:Item two]"]);
    expect(paras[2]!.runs[0]!.style).toEqual(bold);
    const rendered = renderDoc(copy.doc!, copy.id, copy.name) as { body: { content: { table?: unknown; paragraph?: { bullet?: unknown } }[] } };
    expect(rendered.body.content.filter((c) => c.table).length).toBe(1);
    expect(rendered.body.content.filter((c) => c.paragraph?.bullet).length).toBe(2);
  });

  it("treats inline elements (footnote refs) as barriers: they stay in place", async () => {
    const { t, copy, paras } = await run([{ p: ["See", { inline: "footnoteReference" }, " the note"] }]);
    expect(t.genericTranslation.sent.map((s) => s.source)).toEqual(["See", " the note"]);
    expect(paras[0]!.text).toBe("[es:See][es: the note]");
    expect(copy.doc!.tabs[0]!.segs[""]!.units.filter((u) => u.t === "inline").length).toBe(1);
  });

  it("translates headers, footers and footnotes (own index spaces, segment ids)", async () => {
    const { t, copy } = await run([{ p: "Body text" }], {}, { headers: { h1: [{ p: "Header text" }] }, footnotes: { fn1: [{ p: "Note text" }] } });
    const seg = (k: string) => copy.doc!.tabs[0]!.segs[k]!.units.map((u) => (u.t === "c" ? u.ch : "")).join("");
    expect(seg("header:h1")).toBe("[es:Header text]\n");
    expect(seg("footnote:fn1")).toBe("[es:Note text]\n");
    expect(t.read(copy)[0]!.text).toBe("[es:Body text]");
  });

  it("supports tabbed documents (tabId on every request)", async () => {
    const { paras } = await run([{ p: "Tab text" }], {}, undefined, true);
    expect(paras[0]!.text).toBe("[es:Tab text]");
  });

  it("keeps original text and warns when a translation drops formatting tags", async () => {
    const t = setup({ dropTags: true });
    const src = t.addDoc("D", [{ p: ["Hello ", { text: "bold", style: bold }, " world"] }, { p: "Plain" }]);
    const [r] = await t.file(src.id);
    expect(r!.warnings.some((w) => /formatting tags/.test(w))).toBe(true);
    const paras = t.read(t.g.files.get(r!.targetId!)!);
    expect(paras[0]!.text).toBe("Hello bold world");
    expect(paras[0]!.runs[1]).toEqual({ text: "bold", style: bold });
    expect(paras[1]!.text).toBe("[es:Plain]");
  });

  it("leaves paragraphs untouched and warns when Generic Translation fails a string", async () => {
    const t = setup({ fail: (s) => s === "Bad" });
    const src = t.addDoc("D", [{ p: "Bad" }, { p: "Good" }]);
    const [r] = await t.file(src.id);
    expect(t.read(t.g.files.get(r!.targetId!)!).map((p) => p.text)).toEqual(["Bad", "[es:Good]"]);
    expect(r!.warnings.join()).toMatch(/could not translate/);
  });

  it("skips numbers-only, empty paragraphs and dedupes identical strings", async () => {
    const t = setup();
    const src = t.addDoc("D", [{ p: "" }, { p: "2024" }, { p: "Same" }, { p: "Same" }, { p: "   " }]);
    await t.file(src.id);
    expect(t.genericTranslation.sent.map((s) => s.source)).toEqual(["Same"]);
  });

  it("fuzz: per-character text and style survive random run layouts", async () => {
    let seed = 12345;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
    const styles: Style[] = [{}, bold, link, { italic: true }, { underline: true, bold: true }];
    const words = ["alpha ", "b\u{1F600}", "gamma delta", "x", " ", "\u{1F680}\u{1F680}", "é"];
    const blocks: BlockSpec[] = [];
    const expected: { ch: string; style: Style }[][] = [];
    for (let p = 0; p < 40; p++) {
      const runs: RunSpec[] = [];
      const n = 1 + rnd(6);
      const spec: { text: string; style: Style }[] = [];
      for (let i = 0; i < n; i++) {
        const text = words[rnd(words.length)]! + (rnd(2) ? words[rnd(words.length)]! : "") + "a";
        const style = styles[rnd(styles.length)]!;
        runs.push({ text, style });
        const last = spec[spec.length - 1];
        if (last && JSON.stringify(last.style) === JSON.stringify(style)) last.text += text;
        else spec.push({ text, style });
      }
      blocks.push({ p: runs });
      expected.push(spec.flatMap((s) => [...`[es:${s.text}]`].map((ch) => ({ ch, style: s.style }))));
    }
    const { paras } = await run(blocks);
    paras.forEach((p, i) => {
      const actual = p.runs.flatMap((r) => [...r.text].map((ch) => ({ ch, style: r.style })));
      expect(actual).toEqual(expected[i]);
    });
  });
});
