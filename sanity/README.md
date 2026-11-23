# @loqua/sanity

Translate [Sanity](https://www.sanity.io) content with [Loqua](https://loqua-web.jacobfv123.workers.dev).

- A **Studio plugin**: a "Translate with Loqua" document action (locale picker, progress, per-locale status) and a
  "Loqua" tool that lists translation status for every document.
- A framework-free **core** (`@loqua/sanity/core`) that walks a document against its schema, turns strings and
  Portable Text blocks into Loqua messages, and rebuilds the translated document.
- A **server helper** (`@loqua/sanity/server`): `translateDocument(client, id, opts)` for scripts and webhooks.
- Both i18n models: **document-level** (translated sibling documents, with or without the
  `@sanity/document-internationalization` metadata layout) and **field-level** (`{ en, es }` objects and
  `internationalizedArray`).

> **Not on npm yet.** Until the `@loqua/*` packages are published, link this package locally (see Development).

## Status and honesty section

This package was built **without access to a Sanity project or a running Studio**. What was and was not exercised:

| | |
| --- | --- |
| Exercised for real | The Loqua half: a fixture article was extracted, sent through the live Loqua API (`/translate`), and reassembled (`LOQUA_LIVE=1` test; Portable Text link and strong marks, `markDefs`, keys and the inline object survived a real Spanish translation). `tsc` type-checks the whole plugin against the real `sanity@6.25` and `@sanity/ui@4` types, and the bundle builds. |
| Tested against mocks only | Everything that touches Sanity: reads and writes go through an in-memory fake of the client methods used (`getDocuments`, `fetch`, `transaction().createOrReplace/createIfNotExists/patch/delete/commit`). The fake was written from the documented client API, not recorded from a real dataset. |
| Never run | The React UI inside a real Studio (the dialog, the tool, the secrets form), the `definePlugin` registration in a live `sanity dev`, GROQ queries against a real dataset, document permissions, `drafts.` / publish behaviour on a real dataset, and interaction with the real `@sanity/document-internationalization` and `sanity-plugin-internationalized-array` plugins. The metadata and array layouts follow those plugins' current READMEs (`translation.metadata` with `translations[]` items of `_type: "internationalizedArrayReferenceValue"`, `language` + weak `value` reference; array values as `{ _key, _type: "internationalizedArray…Value", language, value }`), but have not been validated by installing them. |

Please report mismatches you hit in a real project.

## Install

```sh
npm install @loqua/sanity @loqua/core
```

Peer dependencies (only for the Studio entry): `sanity@^6`, `@sanity/ui@^4`, `react`. The `/core` and `/server`
entries need neither React nor Sanity. Only `sanity@6.25` was used for type-checking; `sanity@5` may work but is
unverified, so it is not declared.

## Studio setup

```ts
// sanity.config.ts
import { defineConfig } from "sanity";
import { loquaTranslate } from "@loqua/sanity";

export default defineConfig({
  // …
  plugins: [
    loquaTranslate({
      sourceLocale: "en",
      locales: ["es", "fr", { id: "ja", title: "Japanese" }],
      model: "document",            // or "field"
      layout: "metadata",           // document model: also keep translation.metadata documents
      documentTypes: ["article", "page"],
    }),
  ],
});
```

Open a document, choose **Translate with Loqua** from the document actions menu, tick locales, and run. Translations
are written as **drafts** by default so editors can review them (`publish: true` writes published documents). Existing
translations are never overwritten unless you tick *Overwrite existing*.

The **Loqua** tool (top bar) shows a row per source document with a badge per locale (missing / draft / published /
partial `x/y` / source changed) and a *Translate missing* button.

### Plugin options

| Option | Default | Meaning |
| --- | --- | --- |
| `locales` | required | Target locales: `"es"` or `{ id, title }`. |
| `sourceLocale` | `"en"` | The locale content is written in. |
| `model` | `"document"` | `"document"` or `"field"` (see below). |
| `layout` | `"metadata"` | Document model: `"metadata"` or `"sibling"`. |
| `languageField` | `"language"` | Language field on translated documents. Must exist in the schema. |
| `documentTypes` | all non-system types | Types that get the action and appear in the tool. |
| `skipFields` | `[]` | Field names never translated. |
| `publish` | `false` | Write published documents instead of drafts. |
| `apiVersion` | `2025-02-19` | Studio client API version. |
| `loqua.projectId` / `loqua.baseUrl` | | Override project / API URL. |
| `loqua.secretsNamespace` | `"loqua"` | Secrets document is `secrets.<namespace>`. |
| `loqua.proxy` | | `{ url, headers? }`: send requests to your own proxy (below). |
| `loqua.apiKey` | | Hard-coded key, local development only. |

## Where does the Loqua API key live? (trade-off)

A Studio is a browser app, so **anything the Studio can use, an editor's browser can read**. Three options, in order of
how much exposure they have:

1. **Proxy (`loqua.proxy`)** — recommended for production. The Studio calls `proxy.url` (which must mirror Loqua's
   `/v1/…` routes); your server authenticates the editor (however you like; supply headers via `proxy.headers`,
   cookies are sent with `credentials: "include"`), then forwards the request to Loqua adding the real
   `Authorization: Bearer lq-api-…`. The key never reaches a browser. Cost: you run a small server (a Cloudflare
   Worker or an edge function is enough). The plugin does not ship one.
2. **Sanity secrets document (default)** — the key is stored in the private document `secrets.loqua` (type
   `pluginSecrets`, same convention as `@sanity/studio-secrets`; the plugin has a small form for it, shown when no
   key is configured). It is **not** in the bundle or your repo, and ids starting with `secrets.` are not publicly
   readable, but any Studio user with dataset read access can read it, and the key is used from their browser. Give it
   only the `translations:generate` permission, one key per Studio, and rotate it when people leave.
3. **`loqua.apiKey` in the config** — ends up in the public Studio bundle. Local development only.

For headless use (`translateDocument` in a script or webhook) just read the key from your environment; nothing
reaches a browser.

## Library usage (scripts, webhooks, other editors)

```ts
import { createClient } from "@sanity/client";
import { Loqua } from "@loqua/core";
import { translateDocument } from "@loqua/sanity/server";

const sanity = createClient({ projectId, dataset, apiVersion: "2025-02-19", token: process.env.SANITY_TOKEN, useCdn: false });
const loqua = new Loqua({ apiKey: process.env.LOQUA_API_KEY });

const result = await translateDocument(sanity, "article-123", {
  locales: ["es", "fr"],
  sourceLocale: "en",
  model: "document",
  loqua,
  // schema: pass the compiled schema or schemaFromTypes([...]) to get exact field rules (otherwise heuristics)
});
// result.results: [{ locale, status: "created" | "updated" | "skipped" | "failed", documentId, units, warnings, error? }]
```

Other exports of `@loqua/sanity/server` (which re-exports everything in `/core`): `getTranslationStatus`,
`SanityClientLike` (a `SanityClient` satisfies it; checked by the type tests).

## What gets translated

With a schema (`useSchema()` in the Studio, or `schemaFromTypes(defineTypeObjects)` anywhere):

- `string` and `text` fields, strings inside arrays, nested objects, array-of-object members, image `alt`/`caption`
  and other custom fields on `image`/`file`.
- Portable Text blocks and custom block types (their own string fields), including inline objects' string fields.
- **Not translated:** `slug`, `reference`, `url`, `email`, `date`, `datetime`, `number`, `boolean`, `geopoint`,
  asset/hotspot/crop, fields with `options.list`, fields not in the schema, the language field, system fields
  (`_id`, `_type`, `_key`…), strings that are only URLs, dates, emails or contain no letters, and anything marked
  out:

```ts
defineField({ name: "sku", type: "string", options: { loqua: { translate: false } } })   // field, object, array, or type
defineField({ name: "mood", type: "string", options: { list: [...], loqua: { translate: true } } }) // opt a list back in
```

Without a schema (webhooks that only have the document) a conservative heuristic walk is used: it skips slugs,
references, assets, keys such as `href`/`url`/`id`/`language`, and non-prose strings.

### Portable Text

A block becomes **one message**. Each mark run is a numbered tag in document order and inline objects are
self-closing tags:

```
Read the <0>docs</0> and <1>bold<2> then bold-italic</2></1><3/> '{'not a variable'}' done.
```

`<0>` is the link annotation (its `markDefs` entry, `href` included, is kept untouched), `<1>` strong, `<2>` emphasis
inside it, `<3/>` an inline `mention` object. Translators may reorder the tags; marks follow the tag numbers.
Preserved: block `_key`, `style`, `listItem`, `level`, `markDefs`, custom block types, inline objects (verbatim) and
span `_key`s (reused in order; extra spans get derived unique keys). Adjacent spans with identical marks are merged.
A translation that drops or invents tags/variables is rejected (the source text is kept and a warning is returned),
using `messagesCompatible` from `@loqua/core`. Mark order inside a span may differ from the original (the set is the
same).

Plain strings are sent with `dataFormat: "STRING"` (no escaping hazards); blocks use ICU. The `context` sent with each
unit is e.g. `sanity article.body (Portable Text, h2)` so the translator knows what it is looking at.

## i18n models

### Document-level (`model: "document"`)

For a source document `article-123` and locale `es`, a sibling `article-123__i18n_es` is written (as
`drafts.article-123__i18n_es` unless `publish: true`) with every translatable field translated and
`language: "es"` set. IDs are deterministic, so re-runs update instead of duplicating. Stale system fields
(`_rev`, `_createdAt`, `_updatedAt`) are dropped; references (author etc.) are copied as-is.

With `layout: "metadata"` a `translation.metadata` document (`translation.metadata.article-123`) is created or
extended in the layout of `@sanity/document-internationalization` (`schemaTypes`, `translations[]` of
`{ _key, _type: "internationalizedArrayReferenceValue", language, value: weak reference with _strengthenOnPublish }`),
including the source locale. If that plugin already linked a translation (random id), it is detected through the
metadata document and **reused** rather than duplicated. Siblings and metadata are written in one transaction.
`layout: "sibling"` writes siblings only.

Your schema needs the language field (`defineField({ name: "language", type: "string", readOnly: true, hidden: true })`)
exactly as `@sanity/document-internationalization` requires.

Status: *draft* / *published* by which version exists, *source changed* when the source's `_updatedAt` is newer than the
translation's (an approximation; no revision bookkeeping is stored on your documents).

### Field-level (`model: "field"`)

Localized fields are detected from the data, no schema needed:

- `internationalizedArray…` values: `[{ _key, _type: "internationalizedArrayStringValue", language, value }]`
  (also the older `_key`-is-the-language form), values can be strings or Portable Text arrays;
- object style (`localeString` etc.): an object whose keys are all locale codes and include the source locale:
  `{ en: "Hello", es: "Hola" }`.

Only these fields are read (source locale) and written (target locale); everything else in the document is left alone.
Missing target slots are added in the style already used by that field. Existing target values are kept unless
`existing: "overwrite"`. The write is a single patch to the draft (created from the published document if needed) with
`ifRevisionID`, so a concurrent edit makes the call fail instead of being overwritten. Field-level values are walked
heuristically (the localized value's own type is not resolved), though `options.loqua.translate: false` on the
localized field's type is honoured when a schema is passed.

## Limits worth knowing

- Marks/annotations with custom translatable fields (for example an annotation with a `title`) are kept verbatim; only
  inline *objects* and block-level fields are walked.
- Image/file `alt` text is translated; asset references are copied.
- References are not remapped to translated documents.
- Rate limits and quota are Loqua's (`translateMany` sends 50 messages per request).
- `drafts.` handling assumes the default draft/publish workflow (not Content Releases or versions).

## Development

```sh
pnpm install   # links @loqua/core from ../../core (see pnpm-workspace.yaml); build core first
pnpm build
pnpm test
pnpm typecheck
LOQUA_LIVE=1 pnpm exec vitest run test/live.test.ts   # signs up a throwaway @example.com user on the live API,
                                                      # creates a project + key, translates the fixture, deletes the project
```

## License

MIT
