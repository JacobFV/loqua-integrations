import { schemaFromTypes } from "../../src/core/index.js";

export const rawTypes = [
  {
    name: "callout",
    type: "object",
    fields: [
      { name: "tone", type: "string", options: { list: ["info", "warn"] } },
      { name: "text", type: "text" },
    ],
  },
  {
    name: "article",
    type: "document",
    fields: [
      { name: "title", type: "string" },
      { name: "slug", type: "slug" },
      { name: "publishedAt", type: "datetime" },
      { name: "language", type: "string" },
      { name: "author", type: "reference" },
      { name: "website", type: "url" },
      { name: "views", type: "number" },
      { name: "internalNote", type: "string", options: { genericTranslation: { translate: false } } },
      { name: "category", type: "string", options: { list: ["news", "blog"] } },
      { name: "summary", type: "text" },
      { name: "tags", type: "array", of: [{ type: "string" }] },
      { name: "seo", type: "object", fields: [{ name: "metaTitle", type: "string" }, { name: "metaDescription", type: "text" }] },
      { name: "cover", type: "image", fields: [{ name: "alt", type: "string" }, { name: "caption", type: "string" }] },
      {
        name: "sections",
        type: "array",
        of: [
          {
            type: "object",
            name: "section",
            fields: [{ name: "heading", type: "string" }, { name: "code", type: "string", options: { genericTranslation: { translate: false } } }],
          },
        ],
      },
      {
        name: "body",
        type: "array",
        of: [
          { type: "block", of: [{ type: "object", name: "mention", fields: [{ name: "label", type: "string" }] }] },
          { type: "callout" },
          { type: "image", fields: [{ name: "alt", type: "string" }] },
        ],
      },
    ],
  },
];

export const schema = schemaFromTypes(rawTypes);

export function articleDoc(): Record<string, any> {
  return {
    _id: "article-1",
    _type: "article",
    _rev: "r1",
    _createdAt: "2024-01-01T00:00:00Z",
    _updatedAt: "2024-02-01T00:00:00Z",
    title: "Hello world",
    slug: { _type: "slug", current: "hello-world" },
    publishedAt: "2024-01-01T00:00:00Z",
    author: { _type: "reference", _ref: "author-1" },
    website: "https://example.com/hello",
    views: 12,
    internalNote: "Do not translate me",
    category: "news",
    summary: "A short summary.\nSecond line.",
    tags: ["alpha", "beta"],
    seo: { metaTitle: "SEO title", metaDescription: "SEO description" },
    cover: { _type: "image", asset: { _type: "reference", _ref: "image-abc-100x100-png" }, alt: "A cat", caption: "Sleeping" },
    sections: [
      { _key: "s1", _type: "section", heading: "First", code: "const x = 1" },
      { _key: "s2", _type: "section", heading: "Second", code: "const y = 2" },
    ],
    body: [
      {
        _type: "block",
        _key: "b1",
        style: "h2",
        markDefs: [],
        children: [{ _type: "span", _key: "b1s0", text: "Getting started", marks: [] }],
      },
      {
        _type: "block",
        _key: "b2",
        style: "normal",
        markDefs: [{ _key: "lnk1", _type: "link", href: "https://example.com/docs" }],
        children: [
          { _type: "span", _key: "b2s0", text: "Read the ", marks: [] },
          { _type: "span", _key: "b2s1", text: "docs", marks: ["lnk1"] },
          { _type: "span", _key: "b2s2", text: " and ", marks: [] },
          { _type: "span", _key: "b2s3", text: "bold", marks: ["strong"] },
          { _type: "span", _key: "b2s4", text: " then bold-italic", marks: ["strong", "em"] },
          { _type: "mention", _key: "m1", label: "Ada" },
          { _type: "span", _key: "b2s5", text: " {not a variable} done.", marks: [] },
        ],
      },
      { _type: "callout", _key: "c1", tone: "info", text: "Heads up!" },
      { _type: "image", _key: "i1", asset: { _type: "reference", _ref: "image-x" }, alt: "Diagram" },
      {
        _type: "block",
        _key: "b3",
        style: "normal",
        listItem: "bullet",
        level: 1,
        markDefs: [],
        children: [{ _type: "span", _key: "b3s0", text: "Item one", marks: [] }],
      },
      { _type: "block", _key: "b4", style: "normal", markDefs: [], children: [{ _type: "span", _key: "b4s0", text: "", marks: [] }] },
    ],
  };
}
