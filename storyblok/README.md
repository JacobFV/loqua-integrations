# @generic-translation/storyblok

Translate [Storyblok](https://www.storyblok.com) stories with [Generic Translation](https://generic-translation.pages.dev).
It reads stories and component schemas through the Management API, sends the translatable text to Generic Translation
(keeping rich-text formatting intact), and writes the result back as field-level translations or as
copies inside language folders.

- Fetch-only, no Storyblok SDK. The library entry runs on Node 20+ and Cloudflare Workers.
- A CLI (`generic-translation-storyblok`) and a Fetch-API webhook handler for "story published".

> Not on npm yet. Until `@generic-translation/*` is published, link it from a checkout of
> [`generic-translation-integrations`](https://github.com/generic-translation/generic-translation-integrations).

## What was and was not verified

**Read this before pointing it at a real space.** The author had no Storyblok space, so nothing here has
been run against Storyblok's servers.

| Verified for real | Not verified against Storyblok |
| --- | --- |
| The Generic Translation half: a test (`GENERIC_TRANSLATION_LIVE=1`) sends text extracted from a fixture story to the live Generic Translation API, reassembles it, and checks marks, link attrs, hard breaks and untouched code blocks survive. It passed once. | Every Management API call: endpoints, query params, request/response bodies, auth headers, pagination headers, rate-limit behaviour. Written from Storyblok's documentation and from memory of the API shape, tested only against an in-memory fake that returns those same shapes. |
| Extraction, richtext tag encoding, reassembly, field vs folder logic, retry/pagination/concurrency, webhook signature maths (against Node's `crypto`). | That a story written with `field__i18n__<lang>` keys or `translated_slugs_attributes` displays correctly in the Visual Editor. |
| | Folder mode: creating folders, `group_id` linking of translated stories as alternates, `with_slug` lookups. |
| | The webhook payload field names (`action`, `story_id`, `space_id`, `full_slug`) and that Storyblok signs with HMAC-SHA1 of the raw body in `webhook-signature` (documented, but the header is only sent if a secret is set in the webhook). |
| | Whether a 429 carries `Retry-After` (the docs do not say; we honour it if present, else back off exponentially). Plan limits differ (3 or 6 requests/s); the default throttle is 3. |
| | Richtext node/mark names beyond those in the fixtures (paragraph, heading, lists, blockquote, code_block, hard_break, image, blok, bold/italic/link...). Unknown inline nodes are treated as opaque self-closing tags; unknown marks are carried through untouched. |

Please try `--dry-run` first, and use a duplicate/sandbox space before a production one.

## Install

```sh
npm install @generic-translation/storyblok
```

## CLI

```sh
export STORYBLOK_TOKEN=...        # personal access token (or STORYBLOK_OAUTH_TOKEN)
export GENERIC_TRANSLATION_API_KEY=gt-api-...   # needs translations:generate

# preview
generic-translation-storyblok translate --space 123456 --story home --locales es,fr --dry-run
# field-level, whole space
generic-translation-storyblok translate --space 123456 --all --locales es,fr --source en
# folder-level, source stories under en/
generic-translation-storyblok translate --space 123456 --all --locales es --mode folder --source-folder en
```

Flags: `--story <id|full-slug>` or `--all`, `--locales`, `--source`, `--mode field|folder`, `--source-folder`,
`--starts-with`, `--concurrency`, `--region eu|us|ca|ap|cn`, `--oauth`, `--all-fields`, `--translate-slugs`,
`--publish`, `--dry-run`.

## Library

```ts
import { GenericTranslation } from "@generic-translation/core";
import { StoryblokClient, genericTranslationTranslator, translateStory, translateSpace } from "@generic-translation/storyblok";

const client = new StoryblokClient({ spaceId: 123456, token: process.env.STORYBLOK_TOKEN!, region: "eu" });
const translator = genericTranslationTranslator(new GenericTranslation({ apiKey: process.env.GENERIC_TRANSLATION_API_KEY }));

await translateStory({ client, translator, story: "home", locales: ["es", "fr"], mode: "field" });

const report = await translateSpace({
  client, translator, locales: ["es"], mode: "folder", sourceFolder: "en",
  concurrency: 3, dryRun: true, filter: (s) => !s.full_slug.startsWith("en/legal/"),
});
```

Lower-level pieces are exported too: `extractFields(content, components)` (segments plus a `rebuild`),
`encodeInline`/`decodeInline` for richtext, `StoryblokClient` methods, and your own `Translator`
(`(segments, locale) => Promise<(string | undefined)[]>`) if you do not want Generic Translation.

### What gets translated

Fields of type `text`, `textarea`, `markdown` and `richtext`, found by walking the story content with the
component schemas (nested `bloks`, and bloks embedded in richtext, included). By default only fields
flagged `translatable: true` are touched (`translatableOnly: false` / `--all-fields` lifts that, which suits
folder mode when you never flagged fields). Assets, multilinks (hrefs), options, numbers, booleans, `table`
and custom fields are left alone.

- `text`/`textarea`: one ICU message (braces and apostrophes escaped).
- `markdown`: split on blank lines (code fences skipped) and sent as opaque `STRING` messages.
- `richtext`: one message per block (paragraph, heading, list item...). Runs of marked text become numbered
  tags, e.g. `Read the <0><1>docs</1></0> and <2>learn</2><3/>now`, where tag 1 is a link and 3 is a hard
  break. Marks and attrs (`href`, `target`, `uuid`, heading `level`, ...) are kept on your side and put back
  onto whatever order the translator returns. A translation that drops or invents tags is rejected and
  that block keeps its source text (reported as a warning). Code blocks are skipped.

If Generic Translation cannot translate a field, that field is left untouched and a warning is returned.

### Modes

- **field** (default): writes `title__i18n__es` etc. next to the original keys of the same story, one PUT
  for all locales. With `translateSlugs` it also sends `translated_slugs_attributes` (name + slugified path).
- **folder**: finds or creates `es/...` folders and creates or updates the translated copy (same `group_id`
  as the source). `sourceFolder` strips a source-language folder from the target path. Stories inside a
  target language folder are never used as sources.

Re-runs are idempotent: nothing is written when the result equals what is stored.

### Webhook

```ts
import { createStoryblokWebhookHandler } from "@generic-translation/storyblok";

const handler = createStoryblokWebhookHandler({
  client, translator, locales: ["es", "fr"], secret: process.env.STORYBLOK_WEBHOOK_SECRET!,
  waitUntil: (p) => ctx.waitUntil(p), // Workers; omit on Node to answer after translating
});
export default { fetch: (req: Request, env, c) => handler(req) };
```

Requests without a valid `webhook-signature` get 401. Translating with `publish: true` would re-fire
"published"; unchanged results are not written, so the loop ends after one extra delivery. Prefer saving
as draft.

## Development

```sh
pnpm install && pnpm build && pnpm test && pnpm typecheck
GENERIC_TRANSLATION_LIVE=1 pnpm test      # also runs the real-Generic Translation test
```

MIT
