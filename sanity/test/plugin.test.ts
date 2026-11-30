import { describe, expect, it } from "vitest";
import type { SanityClient } from "sanity";
import { genericTranslationTranslate } from "../src/plugin/index.js";
import { normalizeLocales } from "../src/plugin/config.js";
import { getTranslationStatus, type SanityClientLike } from "../src/server.js";

// Compile-time check: a real SanityClient satisfies the structural client type.
export function _assignable(c: SanityClient): SanityClientLike {
  return c;
}
void getTranslationStatus;

describe("plugin", () => {
  const plugin = (genericTranslationTranslate as any)({ locales: ["es", { id: "fr", title: "French" }], documentTypes: ["article"] });
  it("registers a document action only for configured types, plus a tool", () => {
    expect(plugin.name).toBe("@generic-translation/sanity");
    const prev = [() => null] as any[];
    expect(plugin.document.actions(prev, { schemaType: "article" })).toHaveLength(2);
    expect(plugin.document.actions(prev, { schemaType: "other" })).toHaveLength(1);
    expect(plugin.tools).toHaveLength(1);
    expect(plugin.tools[0]).toMatchObject({ name: "generic-translation", title: "Generic Translation" });
  });
  it("skips system types by default", () => {
    const p = (genericTranslationTranslate as any)({ locales: ["es"] });
    const prev = [] as any[];
    expect(p.document.actions(prev, { schemaType: "sanity.imageAsset" })).toHaveLength(0);
    expect(p.document.actions(prev, { schemaType: "translation.metadata" })).toHaveLength(0);
    expect(p.document.actions(prev, { schemaType: "post" })).toHaveLength(1);
  });
  it("normalizes locales", () => {
    expect(normalizeLocales(["es", { id: "fr", title: "French" }, { id: "de" }])).toEqual([
      { id: "es", title: "es" }, { id: "fr", title: "French" }, { id: "de", title: "de" },
    ]);
  });
});
