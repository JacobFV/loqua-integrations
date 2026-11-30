# @generic-translation/google-drive

Translate Google Docs, Sheets, Slides and plain text-like files that live in Google Drive, using
[Generic Translation](https://generic-translation.pages.dev). It talks to Google with `fetch` and WebCrypto only (no
`googleapis` dependency), so it runs on Node 20+ and on edge runtimes such as Cloudflare Workers.

> **Not on npm yet.** Until the `@generic-translation/*` packages are published, link `@generic-translation/core` locally
> (see `pnpm-workspace.yaml`) and install this package from a checkout.

## What is and is not verified

Please read this before relying on the package.

**Exercised for real**

- The Generic Translation side. `test/live.test.ts` (`GENERIC_TRANSLATION_LIVE=1 pnpm test`) signs up a throwaway `@example.com` user on the
  live Generic Translation API, creates a project and key, then sends text extracted from fixture Doc / Sheet / Slides
  / Markdown data through the real `/translate` and `/files` routes (upload, job wait, download
  polling), checks that bold and link runs came back intact, and deletes the project. It passed.

**Not exercised against any real Google service.** There was no Google Cloud project, OAuth client or
service-account key available when this was written. Every Google call is built from the current
public REST references (Drive v3, Docs v1, Sheets v4, Slides v1, and the service-account OAuth flow) and tested
only against an in-memory fake of those endpoints that lives in `test/fake/`. The fake enforces the rules
we know about (UTF-16 indices, no splitting surrogate pairs, the segment's final newline cannot be
deleted, field masks must be valid), but it is our reading of the docs, not Google. In particular nothing has
been confirmed against real Google for:

- exact JSON returned by `documents.get`, `presentations.get`, `values:batchGet`, `files.list`;
- index behaviour of `batchUpdate` in real documents (lists, tables, footnotes, headers, named ranges,
  suggestions, tabs), and how Docs/Slides style inherited text inserted at an index;
- `files.copy` preserving object ids and structure for Docs/Slides/Sheets;
- Drive `appProperties` queries, `modifiedTime`/`version` semantics, shared-drive behaviour, quotas;
- the service-account JWT exchange and domain-wide delegation (the JWT is verified with WebCrypto in tests
  and follows the documented header/claims, but no token has been minted by Google);
- the CLI against real credentials.

Treat a first run as a trial: use `--dry-run`, run against a copy of a folder, and check the output.

## Install

```sh
npm install @generic-translation/google-drive @generic-translation/core
```

## Google setup

1. In a Google Cloud project enable the **Drive**, **Docs**, **Sheets** and **Slides** APIs.
2. Obtain credentials, either:
   - an **OAuth access token** for a user (scope `https://www.googleapis.com/auth/drive`; the one scope covers
     Drive, Docs, Sheets and Slides calls). The narrower `drive.file` scope only reaches files your app created or
     the user explicitly opened with it, so it is not enough to translate arbitrary existing files; or
   - a **service account** key (JSON). The service account is its own Google identity: **share the source file or
     folder with its `client_email` (Editor if you want copies written beside the source, Viewer is enough to
     read) and pass `targetFolderId` of a folder it can write to.** Files a service account creates without a
     parent folder land in the service account's own, invisible Drive. With Google Workspace domain-wide
     delegation you can pass `subject` to act as a real user instead.
3. A Generic Translation project and API key (`translations:generate`, `files:write` and `files:read`).

## Usage

```ts
import { GenericTranslation } from "@generic-translation/core";
import { translateDriveFile, translateDriveFolder } from "@generic-translation/google-drive";

const genericTranslation = new GenericTranslation({ apiKey: process.env.GENERIC_TRANSLATION_API_KEY });

// OAuth token...
const auth = { accessToken: process.env.GOOGLE_ACCESS_TOKEN! };
// ...or a service account
// const auth = { serviceAccount: JSON.parse(keyJson), subject: "optional-user@example.com" };

const results = await translateDriveFile({
  auth, genericTranslation,
  fileId: "1AbC...",
  locales: ["es", "ja"],
  targetFolderId: "1XyZ...", // optional
});
// [{ action: "created", targetId, targetName: "Handbook (es)", units: 42, warnings: [] }, ...]

await translateDriveFolder({
  auth, genericTranslation, folderId: "1Fold...", locales: ["fr"],
  include: ["*.md", "Handbook*"], exclude: ["Archive/**"], kinds: ["doc", "slides"],
  dryRun: true,           // plan only, nothing is written
  concurrency: 3,
});
```

`auth.accessToken` may also be a function (called before each request) so you can plug in your own refresh logic.
Errors per file do not throw: each result has `action: "error"` and an `error` string.

### CLI

```sh
export GENERIC_TRANSLATION_API_KEY=gt-api-...
export GOOGLE_ACCESS_TOKEN=ya29...        # or --service-account key.json
npx generic-translation-drive translate <fileOrFolderId> --locales es,fr --dry-run
npx generic-translation-drive translate <folderId> --locales de --include "*.md" --target-folder <id>
```

Run `generic-translation-drive --help` for every flag. The exit code is 1 if any file errored.

## What it does per file type

| Type | How |
| --- | --- |
| Google Doc | Reads the structural JSON (`documents.get`, all tabs, body, headers, footers, footnotes, table cells, list items). Each paragraph becomes one message per stretch of text runs. Runs whose style differs from the paragraph's dominant style become numbered tags (`Click <0>here</0> and <1>bold</1>`), so bold, italic, links and colours survive and can be reordered by the translator. The doc is **copied** (`files.copy`), then `documents.batchUpdate` rewrites the copy: for each stretch it deletes the old range, inserts the translation and re-applies each styled piece, ordered back-to-front per segment so earlier indices stay valid. Indices are UTF-16 code units (emoji take two). Inline elements (footnote references, images, people chips) are left in place; they split a paragraph into separate messages instead of being moved. |
| Google Sheet | Reads cells with `valueRenderOption=FORMULA`; translates string cells only (formulas, numbers, booleans, dates, bare URLs and strings without letters are skipped); copies the spreadsheet and writes translated cells with `values.batchUpdate` (`RAW`, so text is never reinterpreted). Tab names and chart/object sheets are not translated. |
| Google Slides | Text in shapes, table cells and grouped shapes on slides, using `deleteText` / `insertText` / `updateTextStyle` with fixed ranges on a copy. Auto text (slide numbers, dates) stays. Not translated: speaker notes, layouts and masters, alt text, text inside images. |
| Plain files (txt, md, mdx, html, json, yaml, srt, po, strings, resx, xliff, csv) | Downloaded, uploaded to Generic Translation's `/files` route with the matching `fileFormat` (from the extension, or `fileFormat` option), translated file polled and written to `<name> (es).<ext>` next to the source; an existing translation is updated in place. `.xml` is ambiguous, so pass `fileFormat: "androidxml"` yourself. Files over 5 MB or containing NUL bytes are refused. |

Google forms, drawings, shortcuts, PDFs, images and other binaries are reported as `unsupported` (or skipped, for shortcuts).

### Naming, idempotency and re-runs

Copies are named `<name> (<locale>)` (`nameTemplate` overrides). Each translated file carries
`genericTranslationSourceId`, `genericTranslationLocale` and `genericTranslationSourceRev` in Drive **`appProperties`** (or `properties` with
`propertyStore: "properties"`). A re-run looks the copy up by source id + locale (+ parent folder):

- source unchanged (same revision/`md5Checksum`/`version`) -> `skipped`;
- source changed (or `force: true`) -> plain files are updated in place (same id); for Docs, Sheets and Slides there is
  no way to re-sync an existing copy's structure, so a **new copy is made and the stale one is moved to the bin**
  (`staleCopies: "keep"` to keep it). The file id and sharing of a native copy therefore change on update;
- `translateDriveFolder` ignores files that carry those markers, so outputs are never translated again.

`appProperties` are private to the OAuth client / service account that wrote them: another client will not see them
and will make a second copy. Use `propertyStore: "properties"` if several clients share a folder.

### Caveats

- Documents with unresolved suggested edits: indices follow `documents.get`'s default view; accept or reject suggestions first.
- A translation that loses or invents formatting tags is rejected for that paragraph (original text kept, a warning is
  returned); newlines in a translation become soft line breaks so paragraph structure cannot change.
- Translations are cached per run, so identical strings are sent to Generic Translation once.
- Generic Translation usage is billed as usual; use `dryRun` to count units first.

## Development

```sh
pnpm install
pnpm build
pnpm test        # in-memory fakes; no network
pnpm typecheck
GENERIC_TRANSLATION_LIVE=1 pnpm test test/live.test.ts   # real Generic Translation API, still no Google
```

## License

MIT
