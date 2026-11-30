import { escapeMessage, parseMessage, type MessageNode } from "@generic-translation/core";
import type { ComponentMap, JsonObject, Segment, Story, Translator } from "../src/index.js";

/** Upper-cases prose, keeps tags: a stand-in for a real translator. */
export function upper(source: string): string {
  const ser = (nodes: MessageNode[]): string =>
    nodes
      .map((n) => {
        if (n.type === "text") return escapeMessage(n.value.toUpperCase());
        if (n.type === "tag") return n.selfClosing ? `<${n.name}/>` : `<${n.name}>${ser(n.children)}</${n.name}>`;
        throw new Error("unexpected node " + n.type);
      })
      .join("");
  return ser(parseMessage(source));
}

export function fakeTranslator(
  fn: (s: Segment, locale: string) => string | undefined = (s, l) =>
    s.dataFormat === "STRING" ? `[${l}] ${s.source}` : upper(s.source),
): Translator & { calls: { segments: Segment[]; locale: string }[] } {
  const calls: { segments: Segment[]; locale: string }[] = [];
  const t = (async (segments: Segment[], locale: string) => {
    calls.push({ segments, locale });
    return segments.map((s) => fn(s, locale));
  }) as Translator & { calls: typeof calls };
  t.calls = calls;
  return t;
}

export const components: ComponentMap = {
  page: {
    name: "page",
    schema: {
      title: { type: "text", translatable: true },
      internal_name: { type: "text" },
      intro: { type: "textarea", translatable: true },
      body_md: { type: "markdown", translatable: true },
      body: { type: "richtext", translatable: true },
      hero: { type: "asset" },
      cta_link: { type: "multilink", translatable: true },
      count: { type: "number" },
      flag: { type: "boolean" },
      kind: { type: "option", translatable: true },
      tags: { type: "options" },
      sections: { type: "bloks" },
    },
  },
  teaser: {
    name: "teaser",
    schema: {
      headline: { type: "text", translatable: true },
      note: { type: "text" },
      body: { type: "richtext", translatable: true },
    },
  },
};

export const richDoc = () => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Welcome home" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Read the " },
        { type: "text", text: "docs", marks: [{ type: "bold" }, { type: "link", attrs: { href: "https://example.com/docs", linktype: "url", target: "_blank" } }] },
        { type: "text", text: " and " },
        { type: "text", text: "learn", marks: [{ type: "italic" }] },
        { type: "hard_break" },
        { type: "text", text: "now {not a var} < 5" },
      ],
    },
    {
      type: "bullet_list",
      content: [
        { type: "list_item", content: [{ type: "paragraph", content: [{ type: "text", text: "First item" }] }] },
        { type: "list_item", content: [{ type: "paragraph", content: [{ type: "text", text: "Second item" }] }] },
      ],
    },
    { type: "code_block", attrs: { class: "language-js" }, content: [{ type: "text", text: "const x = 1" }] },
    { type: "paragraph" },
    {
      type: "blok",
      attrs: { id: "b1", body: [{ _uid: "emb1", component: "teaser", headline: "Embedded headline", note: "internal" }] },
    },
  ],
});

export const pageContent = (): JsonObject => ({
  _uid: "u0",
  component: "page",
  title: "Hello world",
  internal_name: "do-not-translate",
  intro: "It's a {fine} day",
  body_md: "# Title\n\nSome *markdown* text.\n\n```js\nconst a = 1;\n```\n\nLast paragraph.",
  body: richDoc(),
  hero: { id: 1, filename: "https://a.storyblok.com/f/1/x.png", alt: "pic" },
  cta_link: { id: "", url: "https://example.com", linktype: "url" },
  count: 3,
  flag: true,
  kind: "big",
  tags: ["a", "b"],
  sections: [
    { _uid: "u1", component: "teaser", headline: "Section one", note: "keep me", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Teaser body" }] }] } },
    { _uid: "u2", component: "teaser", headline: "Section two", note: "keep" },
  ],
});

/** In-memory Management API (recorded response shapes). */
export function fakeStoryblok(initial: Story[], comps: ComponentMap = components) {
  const stories = new Map<number, Story>(initial.map((s) => [s.id, structuredClone(s)]));
  let nextId = 1000;
  const log: { method: string; path: string; body?: any }[] = [];
  const failures: { match: RegExp; status: number; times: number; headers?: Record<string, string> }[] = [];
  const toListItem = (s: Story) => {
    const { content: _c, ...rest } = s;
    return rest;
  };
  const fetchImpl = async (input: any, init: any = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const path = url.pathname.replace(/^\/v1\/spaces\/\d+/, "");
    const body = init.body ? JSON.parse(init.body) : undefined;
    log.push({ method, path: path + url.search, body });
    const fail = failures.find((f) => f.match.test(`${method} ${path}`) && f.times > 0);
    if (fail) {
      fail.times--;
      return new Response("slow down", { status: fail.status, headers: fail.headers });
    }
    const j = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
    if (method === "GET" && path === "/components") return j({ components: Object.values(comps) });
    if (method === "GET" && path === "/stories") {
      let list = [...stories.values()];
      const q = url.searchParams;
      if (q.get("with_slug")) list = list.filter((s) => s.full_slug === q.get("with_slug"));
      if (q.get("starts_with")) list = list.filter((s) => s.full_slug.startsWith(q.get("starts_with")!));
      if (q.get("story_only")) list = list.filter((s) => !s.is_folder);
      const per = Number(q.get("per_page") ?? 25);
      const page = Number(q.get("page") ?? 1);
      return j({ stories: list.slice((page - 1) * per, page * per).map(toListItem) }, 200, { total: String(list.length), "per-page": String(per) });
    }
    let m = path.match(/^\/stories\/(\d+)$/);
    if (m && method === "GET") {
      const s = stories.get(Number(m[1]));
      return s ? j({ story: s }) : j({ error: "nf" }, 404);
    }
    if (m && method === "PUT") {
      const s = stories.get(Number(m[1]))!;
      Object.assign(s, body.story);
      if (body.story.translated_slugs_attributes) s.translated_slugs = body.story.translated_slugs_attributes.map((a: any, i: number) => ({ id: a.id ?? 500 + i, ...a }));
      return j({ story: s });
    }
    if (path === "/stories" && method === "POST") {
      const id = nextId++;
      const parent = body.story.parent_id ? stories.get(body.story.parent_id) : undefined;
      const s: Story = { ...body.story, id, full_slug: (parent ? parent.full_slug + "/" : "") + body.story.slug };
      stories.set(id, s);
      return j({ story: s }, 201);
    }
    return j({ error: "unhandled " + method + " " + path }, 500);
  };
  return { fetch: fetchImpl as unknown as typeof fetch, stories, log, failures };
}

export const sourceStory = (over: Partial<Story> = {}): Story => ({
  id: 1,
  name: "Home",
  slug: "home",
  full_slug: "home",
  is_folder: false,
  group_id: "grp-1",
  content: pageContent(),
  ...over,
});
