/** A string sent to the translator. */
export interface Segment {
  source: string;
  context?: string;
  dataFormat: "ICU" | "STRING";
}

/**
 * Translates segments into one target locale. Results line up with `segments`;
 * `undefined` means "could not be translated" (the field is then left alone).
 */
export type Translator = (segments: Segment[], locale: string) => Promise<(string | undefined)[]>;

export type JsonObject = { [key: string]: unknown };

export interface FieldSchema {
  type?: string;
  translatable?: boolean;
  [key: string]: unknown;
}

/** One entry of `GET /spaces/:id/components`. */
export interface ComponentDef {
  name: string;
  schema?: Record<string, FieldSchema>;
  [key: string]: unknown;
}

/** Component schemas by name. */
export type ComponentMap = Record<string, ComponentDef>;

export interface TranslatedSlug {
  id?: number;
  lang: string;
  name?: string | null;
  path?: string | null;
}

/** The parts of a Management API story this package touches. */
export interface Story {
  id: number;
  uuid?: string;
  name: string;
  slug: string;
  full_slug: string;
  parent_id?: number | null;
  is_folder?: boolean;
  group_id?: string | null;
  published?: boolean;
  content?: JsonObject;
  translated_slugs?: TranslatedSlug[] | null;
  [key: string]: unknown;
}

export type TranslationMode = "field" | "folder";
