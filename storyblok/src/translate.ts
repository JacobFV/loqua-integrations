import { StoryblokClient } from "./client.js";
import { extractFields, i18nKey, type ExtractedField } from "./extract.js";
import type { ComponentMap, JsonObject, Story, Translator, TranslatedSlug, TranslationMode } from "./types.js";

export interface TranslateStoryOptions {
  client: StoryblokClient;
  translator: Translator;
  /** Story id, full slug, or an already-fetched story (with `content`). */
  story: number | string | Story;
  /** Target language codes (as configured in the space, e.g. `es`, `pt-br`). */
  locales: string[];
  /** `field` (default): `field__i18n__<lang>` keys. `folder`: one story per language folder. */
  mode?: TranslationMode;
  /** Default language of the space; never translated into. */
  sourceLocale?: string;
  /** Publish after writing. Beware: publishing triggers "published" webhooks. */
  publish?: boolean;
  /** Read everything, translate and write nothing. */
  dryRun?: boolean;
  /** Honour the `translatable` flag (default true). */
  translatableOnly?: boolean;
  /** Also translate story name/slug (field mode: `translated_slugs_attributes`; folder mode: name + slug). */
  translateSlugs?: boolean;
  /** Folder mode: the folder that holds source-language stories (stripped from the target path). */
  sourceFolder?: string;
  /** Storyblok language code -> Generic Translation locale code. */
  localeMap?: Record<string, string>;
  /** Pre-fetched component schemas (skips a request). */
  components?: ComponentMap;
}

export type LocaleAction = "created" | "updated" | "unchanged" | "dry-run" | "skipped";

export interface LocaleResult {
  locale: string;
  action: LocaleAction;
  /** Folder mode: id of the translated story. */
  storyId?: number;
  fields: number;
  segments: number;
  warnings: string[];
  reason?: string;
}

export interface StoryResult {
  storyId: number;
  fullSlug: string;
  mode: TranslationMode;
  locales: LocaleResult[];
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual((a as JsonObject)[k], (b as JsonObject)[k]));
}

export function slugify(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

async function loadStory(client: StoryblokClient, ref: number | string | Story): Promise<Story> {
  if (typeof ref === "object") return ref.content ? ref : client.getStory(ref.id);
  if (typeof ref === "number" || /^\d+$/.test(ref)) return client.getStory(ref);
  const found = await client.findByFullSlug(ref.replace(/^\/+|\/+$/g, ""));
  if (!found) throw new Error(`Story not found: ${ref}`);
  return found.content ? found : client.getStory(found.id);
}

/** Translate the extracted fields of a cloned content tree in place; returns counts. */
async function translateInto(
  fields: ExtractedField[],
  translator: Translator,
  genericTranslationLocale: string,
  apply: (f: ExtractedField, value: unknown) => void,
  warnings: string[],
): Promise<number> {
  const all = fields.flatMap((f) => f.segments);
  const translated = all.length ? await translator(all, genericTranslationLocale) : [];
  if (translated.length !== all.length) throw new Error("Translator returned the wrong number of results");
  let offset = 0;
  let done = 0;
  for (const f of fields) {
    const slice = translated.slice(offset, offset + f.segments.length);
    offset += f.segments.length;
    const value = f.rebuild(slice, (m) => warnings.push(m));
    if (value !== undefined) {
      apply(f, value);
      done++;
    }
  }
  return done;
}

export async function translateStory(opts: TranslateStoryOptions): Promise<StoryResult> {
  const { client, translator } = opts;
  const mode = opts.mode ?? "field";
  const story = await loadStory(client, opts.story);
  if (story.is_folder) return { storyId: story.id, fullSlug: story.full_slug, mode, locales: opts.locales.map((l) => skip(l, "is a folder")) };
  if (!story.content) return { storyId: story.id, fullSlug: story.full_slug, mode, locales: opts.locales.map((l) => skip(l, "no content")) };
  const components = opts.components ?? (await client.listComponents());
  const targets = opts.locales.filter((l) => l !== opts.sourceLocale);
  const genericTranslationLocale = (l: string) => opts.localeMap?.[l] ?? l;
  const extractOpts = { translatableOnly: opts.translatableOnly ?? true };

  const result: StoryResult = { storyId: story.id, fullSlug: story.full_slug, mode, locales: [] };

  if (mode === "field") {
    const content = structuredClone(story.content);
    const fields = extractFields(content, components, extractOpts);
    const slugAttrs: TranslatedSlug[] = [];
    for (const locale of targets) {
      const warnings: string[] = [];
      const segCount = fields.reduce((n, f) => n + f.segments.length, 0);
      if (opts.dryRun) {
        result.locales.push({ locale, action: "dry-run", fields: fields.length, segments: segCount, warnings });
        continue;
      }
      const done = await translateInto(fields, translator, genericTranslationLocale(locale), (f, v) => {
        f.parent[i18nKey(f.key, locale)] = v;
      }, warnings);
      if (opts.translateSlugs) {
        const [name] = await translator([{ source: story.name, context: "storyblok:story.name", dataFormat: "STRING" }], genericTranslationLocale(locale));
        if (name) {
          const existing = (story.translated_slugs ?? []).find((s) => s.lang === locale);
          slugAttrs.push({ ...(existing?.id ? { id: existing.id } : {}), lang: locale, name, path: slugify(name) || story.slug });
        } else warnings.push("story name: no translation");
      }
      result.locales.push({ locale, action: "updated", fields: done, segments: segCount, warnings });
    }
    if (opts.dryRun) return result;
    const changed = !deepEqual(content, story.content) || slugAttrs.some((a) => {
      const ex = (story.translated_slugs ?? []).find((s) => s.lang === a.lang);
      return !ex || ex.name !== a.name || ex.path !== a.path;
    });
    if (!changed) {
      for (const r of result.locales) r.action = "unchanged";
      return result;
    }
    await client.updateStory(story.id, {
      content,
      ...(slugAttrs.length ? { translated_slugs_attributes: slugAttrs } : {}),
    }, { publish: opts.publish });
    return result;
  }

  // folder mode
  const folderCache = new Map<string, Story | undefined>();
  const lookup = async (fullSlug: string) => {
    if (!folderCache.has(fullSlug)) folderCache.set(fullSlug, await client.findByFullSlug(fullSlug));
    return folderCache.get(fullSlug);
  };
  let rel = story.full_slug.replace(/^\/+|\/+$/g, "");
  if (opts.sourceFolder) {
    const prefix = opts.sourceFolder.replace(/^\/+|\/+$/g, "") + "/";
    if (rel.startsWith(prefix)) rel = rel.slice(prefix.length);
  }
  const parts = rel.split("/");
  const leaf = parts.pop()!;

  for (const locale of targets) {
    const warnings: string[] = [];
    const content = structuredClone(story.content);
    const fields = extractFields(content, components, extractOpts);
    const segCount = fields.reduce((n, f) => n + f.segments.length, 0);
    const targetSlug = [locale, ...parts, leaf].join("/");
    const existing = await lookup(targetSlug);
    if (opts.dryRun) {
      result.locales.push({
        locale, action: "dry-run", fields: fields.length, segments: segCount, warnings,
        ...(existing ? { storyId: existing.id } : {}),
        reason: existing ? "would update" : "would create",
      });
      continue;
    }
    const done = await translateInto(fields, translator, genericTranslationLocale(locale), (f, v) => {
      f.parent[f.key] = v;
    }, warnings);
    let name = story.name;
    let slug = story.slug;
    if (opts.translateSlugs) {
      const [t] = await translator([{ source: story.name, context: "storyblok:story.name", dataFormat: "STRING" }], genericTranslationLocale(locale));
      if (t) {
        name = t;
        // Keep the slug stable if the existing translated story already has one.
        slug = existing?.slug ?? (slugify(t) || story.slug);
      } else warnings.push("story name: no translation");
    }
    if (existing) {
      const full = existing.content ? existing : await client.getStory(existing.id);
      if (deepEqual(full.content, content) && (!opts.translateSlugs || full.name === name)) {
        result.locales.push({ locale, action: "unchanged", storyId: existing.id, fields: done, segments: segCount, warnings });
        continue;
      }
      await client.updateStory(existing.id, { content, ...(opts.translateSlugs ? { name } : {}) }, { publish: opts.publish });
      result.locales.push({ locale, action: "updated", storyId: existing.id, fields: done, segments: segCount, warnings });
      continue;
    }
    // ensure language folder + intermediate folders
    let parentId: number | undefined;
    let acc = locale;
    const chain = [locale, ...parts];
    for (let i = 0; i < chain.length; i++) {
      acc = chain.slice(0, i + 1).join("/");
      let folder = await lookup(acc);
      if (!folder) {
        folder = await client.createStory({
          name: chain[i], slug: chain[i], is_folder: true, ...(parentId !== undefined ? { parent_id: parentId } : {}),
        });
        folderCache.set(acc, folder);
      }
      parentId = folder.id;
    }
    const created = await client.createStory({
      name, slug, parent_id: parentId, content,
      ...(story.group_id ? { group_id: story.group_id } : {}),
    }, { publish: opts.publish });
    folderCache.set(targetSlug, created);
    result.locales.push({ locale, action: "created", storyId: created.id, fields: done, segments: segCount, warnings });
  }
  return result;
}

function skip(locale: string, reason: string): LocaleResult {
  return { locale, action: "skipped", fields: 0, segments: 0, warnings: [], reason };
}

// ---------------------------------------------------------------------------

export interface TranslateSpaceOptions extends Omit<TranslateStoryOptions, "story"> {
  /** Only stories whose full slug starts with this (server-side filter). */
  startsWith?: string;
  /** Extra client-side filter. */
  filter?: (story: Story) => boolean;
  /** Stories translated in parallel (default 2). */
  concurrency?: number;
  /** Stop after this many stories. */
  limit?: number;
  onProgress?: (event: { story: Story; result?: StoryResult; error?: Error }) => void;
}

export interface SpaceResult {
  stories: StoryResult[];
  errors: { storyId: number; fullSlug: string; error: Error }[];
}

/** Run `fn` over `items` with at most `limit` in flight. */
export async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
}

export async function translateSpace(opts: TranslateSpaceOptions): Promise<SpaceResult> {
  const { client } = opts;
  const mode = opts.mode ?? "field";
  const components = opts.components ?? (await client.listComponents());
  const startsWith = opts.startsWith ?? (mode === "folder" && opts.sourceFolder ? `${opts.sourceFolder.replace(/\/+$/, "")}/` : undefined);
  const stories: Story[] = [];
  for await (const s of client.listStories({ story_only: true, ...(startsWith ? { starts_with: startsWith } : {}) })) {
    if (s.is_folder) continue;
    // never re-translate the output of folder mode
    if (mode === "folder" && opts.locales.some((l) => s.full_slug === l || s.full_slug.startsWith(`${l}/`))) continue;
    if (opts.filter && !opts.filter(s)) continue;
    stories.push(s);
    if (opts.limit && stories.length >= opts.limit) break;
  }
  const out: SpaceResult = { stories: [], errors: [] };
  await pool(stories, opts.concurrency ?? 2, async (s) => {
    try {
      const result = await translateStory({ ...opts, components, story: s.content ? s : s.id });
      out.stories.push(result);
      opts.onProgress?.({ story: s, result });
    } catch (err) {
      out.errors.push({ storyId: s.id, fullSlug: s.full_slug, error: err as Error });
      opts.onProgress?.({ story: s, error: err as Error });
    }
  });
  return out;
}
