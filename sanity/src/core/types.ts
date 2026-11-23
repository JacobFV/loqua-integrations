/** A path into a document: field names, array indexes, or `{ _key }` for keyed array members. */
export type PathSegment = string | number | { _key: string };
export type Path = PathSegment[];

/** Anything shaped like Sanity's compiled `Schema` (`useSchema()`), or built with {@link schemaFromTypes}. */
export interface SchemaLike {
  get(name: string): object | undefined | null;
}

export type UnitKind = "string" | "text" | "block";

/** One translatable segment extracted from a document. */
export interface Unit {
  /** Stable id: the stringified path (`body[_key=="a1"]`). */
  id: string;
  path: Path;
  kind: UnitKind;
  /** The message to translate (ICU with numbered tags for blocks, opaque text for plain strings). */
  source: string;
  dataFormat: "ICU" | "STRING";
  /** Short hint for the translator, e.g. `sanity article.body (Portable Text, h2)`. */
  context: string;
}

export interface WalkOptions {
  /** Schema used to decide what is translatable. Without it a conservative heuristic walk is used. */
  schema?: SchemaLike;
  /** Document type name; defaults to `doc._type`. */
  typeName?: string;
  /** Field holding the document language (never translated). Default `language`. */
  languageField?: string;
  /** Extra field names to never translate (matched on any level). */
  skipFields?: string[];
}

export interface TranslateInput {
  source: string;
  context?: string;
  dataFormat?: "ICU" | "STRING";
  id?: string;
}

export interface TranslateOutput {
  translation?: string;
  error?: string;
}

/** Translate a batch of messages into `targetLocale`. Results line up with `inputs`. */
export type Translator = (inputs: TranslateInput[], targetLocale: string) => Promise<TranslateOutput[]>;

export interface Warning {
  unitId: string;
  message: string;
}
