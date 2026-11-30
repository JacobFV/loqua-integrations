import { describe, expect, it } from "vitest";
import { setup } from "./helpers.js";
import { M } from "./fake/google.js";
import { slideText, slideTexts, type FakeSlides } from "./fake/slidemodel.js";
import { colLetters, isTranslatableCell, rangeOrigin } from "../src/sheets.js";

const bold = { bold: true };
const link = { link: { url: "https://example.com" } };

describe("Sheets", () => {
  it("translates only string cells; keeps formulas, numbers, booleans, dates, URLs; writes RAW", async () => {
    const t = setup();
    const src = t.g.add({
      name: "Budget",
      mimeType: M.sheet,
      sheet: {
        sheets: [
          { title: "Q1 'plan'", rows: [["Item", "Cost", "=A1&\"!\""], ["Coffee beans", 12.5, true], [null, "", "https://example.com/x"], ["", "2024-01-05", 45292], ["Total", "=SUM(B2:B3)"]] },
          { title: "Chart", rows: [], sheetType: "OBJECT" },
          { title: "Two", rows: [[], [null, "Second tab"]] },
        ],
      },
    });
    const [r] = await t.file(src.id);
    expect(r).toMatchObject({ action: "created", units: 5 });
    const copy = t.g.files.get(r!.targetId!)!;
    expect(copy.sheet!.sheets[0]!.rows).toEqual([
      ["[es:Item]", "[es:Cost]", '=A1&"!"'],
      ["[es:Coffee beans]", 12.5, true],
      [null, "", "https://example.com/x"],
      ["", "2024-01-05", 45292],
      ["[es:Total]", "=SUM(B2:B3)"],
    ]);
    expect(copy.sheet!.sheets[2]!.rows[1]).toEqual([null, "[es:Second tab]"]);
    expect(src.sheet!.sheets[0]!.rows[0]![0]).toBe("Item");
    const write = t.g.log.find((l) => /values:batchUpdate/.test(l.url))!.body as { valueInputOption: string };
    expect(write.valueInputOption).toBe("RAW");
    const [again] = await t.file(src.id);
    expect(again!.action).toBe("skipped");
  });

  it("helpers: column letters, range origins, translatable cells", () => {
    expect([0, 25, 26, 27, 701, 702].map(colLetters)).toEqual(["A", "Z", "AA", "AB", "ZZ", "AAA"]);
    expect(rangeOrigin("Sheet1!B2:D9")).toEqual([1, 1]);
    expect(rangeOrigin("'My!Sheet'!AA10")).toEqual([9, 26]);
    expect(isTranslatableCell("=SUM(A1)")).toBe(false);
    expect(isTranslatableCell("123")).toBe(false);
    expect(isTranslatableCell("Hello")).toBe(true);
    expect(isTranslatableCell(5)).toBe(false);
  });
});

describe("Slides", () => {
  function deck(): FakeSlides {
    return {
      slides: [
        {
          objectId: "s1",
          elements: [
            { objectId: "title", text: slideText([[{ text: "Big ", style: {} }, { text: "news \u{1F600}", style: bold }]]) },
            { objectId: "body", text: slideText(["First point", [{ text: "Second ", style: {} }, { text: "link", style: link }, " here"]]) },
            { objectId: "tbl", table: [[slideText(["A1 cell"]), slideText([[{ text: "B1", style: bold }, " cell"]])], [slideText(["A2 \u{1F680} cell"]), slideText(["2024"])]] },
            { objectId: "grp", group: [{ objectId: "inner", text: slideText(["Grouped text"]) }] },
            { objectId: "num", text: slideText([["Page ", { inline: "autoText" }, " of deck"]]) },
          ],
        },
      ],
    };
  }

  it("translates shapes, multi-paragraph text, table cells and groups into a copy with formatting preserved", async () => {
    const t = setup();
    const src = t.g.add({ name: "Deck", mimeType: M.slides, slides: deck() });
    const [r] = await t.file(src.id);
    expect(r).toMatchObject({ action: "created", kind: "slides" });
    const copy = t.g.files.get(r!.targetId!)!;
    const texts = slideTexts(copy.slides!);
    expect(texts.map((x) => x.text)).toEqual([
      "[es:Big ][es:news \u{1F600}]",
      "[es:First point]",
      "[es:Second ][es:link][es: here]",
      "[es:A1 cell]",
      "[es:B1][es: cell]",
      "[es:A2 \u{1F680} cell]",
      "2024",
      "[es:Grouped text]",
      "[es:Page ][es: of deck]",
    ]);
    // body paragraphs are separate messages
    expect(t.genericTranslation.sent.map((s) => s.source)).toContain("First point");
    expect(texts[2]!.runs.map((x) => x.style)).toEqual([{}, link, {}]);
    expect(texts[4]!.runs.map((x) => x.style)).toEqual([bold, {}]);
    // source untouched; autoText element still there
    expect(slideTexts(src.slides!)[0]!.text).toBe("Big news \u{1F600}");
    expect(copy.slides!.slides[0]!.elements[4]!.text!.units.filter((u) => u.t === "inline").length).toBe(1);
  });

  it("marks reordered by the translator keep their styles", async () => {
    const t = setup({ reverse: true });
    const src = t.g.add({ name: "Deck", mimeType: M.slides, slides: deck() });
    const [r] = await t.file(src.id);
    const texts = slideTexts(t.g.files.get(r!.targetId!)!.slides!);
    expect(texts[2]!.runs).toEqual([
      { text: "[es: here]", style: {} },
      { text: "[es:link]", style: link },
      { text: "[es:Second ]", style: {} },
    ]);
  });
});

describe("plain files", () => {
  it("sends content through Generic Translation /files with the right format and creates `name (es).ext` next to the source", async () => {
    const t = setup();
    const src = t.g.add({ name: "readme.md", mimeType: "text/markdown", parents: ["dir"], text: "# Title\n\nHello\n" });
    const [r] = await t.file(src.id);
    expect(t.genericTranslation.uploads[0]).toMatchObject({ fileName: "readme.md", fileFormat: "md", locales: ["es"], content: "# Title\n\nHello\n" });
    expect(r).toMatchObject({ action: "created", targetName: "readme (es).md" });
    const out = t.g.files.get(r!.targetId!)!;
    expect(out).toMatchObject({ parents: ["dir"], mimeType: "text/markdown", text: "[es] # Title\n\n[es] Hello\n" });
  });

  it("updates the same file in place when the source changes, skips when unchanged", async () => {
    const t = setup();
    const src = t.g.add({ name: "a.json", mimeType: "application/json", text: '{"a":"b"}' });
    const [a] = await t.file(src.id);
    expect(t.genericTranslation.uploads[0]!.fileFormat).toBe("json");
    expect((await t.file(src.id))[0]!.action).toBe("skipped");
    src.text = '{"a":"c"}';
    t.g.touch(src);
    const [b] = await t.file(src.id);
    expect(b).toMatchObject({ action: "updated", targetId: a!.targetId });
    expect(t.g.files.get(a!.targetId!)!.text).toContain('"c"');
    expect(t.copies(src.id).length).toBe(1);
  });

  it("detects formats from extension or mime and refuses binary / oversized / unknown", async () => {
    const t = setup();
    const mk = (name: string, mimeType: string, text = "hello") => t.g.add({ name, mimeType, text }).id;
    for (const [name, mime, fmt] of [["x.yml", "application/octet-stream", "yaml"], ["s.srt", "application/x-subrip", "srt"], ["p.html", "text/html", "html"], ["noext", "text/plain", "txt"], ["m.po", "text/x-gettext", "po"]] as const) {
      await t.file(mk(name, mime));
      expect(t.genericTranslation.uploads.at(-1)!.fileFormat).toBe(fmt);
    }
    expect((await t.file(mk("bin.txt", "text/plain", "a\u0000b")))[0]).toMatchObject({ action: "unsupported", error: "File looks binary" });
    const big = t.g.add({ name: "big.txt", mimeType: "text/plain", text: "x".repeat(50) });
    expect((await t.file(big.id, { maxFileBytes: 10 }))[0]!.action).toBe("unsupported");
    expect((await t.file(mk("a.bin", "application/octet-stream")))[0]!.action).toBe("unsupported");
    expect((await t.file(mk("a.xml", "text/xml")))[0]!.action).toBe("unsupported");
    expect((await t.file(mk("a.xml", "text/xml"), { fileFormat: "androidxml" }))[0]!.action).toBe("created");
  });
});
