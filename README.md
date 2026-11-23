# Loqua integrations

Connectors that move content from the tools your team already writes in through
[Loqua](https://loqua-web.jacobfv123.workers.dev) translation and back again. Each package in this
repository is standalone: its own `package.json`, lockfile, build, tests and README, and it is
published to npm on its own.

| Package | Directory | What it translates |
| --- | --- | --- |
| [`@loqua/sanity`](./sanity) | `sanity/` | Sanity documents (strings, Portable Text, nested objects), as a Studio plugin plus a server helper. Document-level and field-level i18n layouts. |
| [`@loqua/storyblok`](./storyblok) | `storyblok/` | Storyblok stories (text, markdown, rich text), through the Management API, a CLI, and a webhook handler. Field-level and folder-level translation. |
| [`@loqua/google-drive`](./google-drive) | `google-drive/` | Google Docs, Sheets, Slides and plain files in Drive, written back as translated copies. CLI included. |

All three depend on [`@loqua/core`](https://github.com/JacobFV/loqua-core) for the message format
(ICU with numbered tags, so inline formatting survives translation) and the API client.

## Honesty note

These packages were written without access to a Sanity project, a Storyblok space or a Google Cloud
OAuth client. Each was built against the vendor's published API reference and exercised with
recorded-shape mocks or in-memory fakes. The Loqua half (translating extracted content and
reassembling it) was run against the live Loqua API. Every package README lists exactly what is and
is not verified against the real third-party service; read it before relying on a connector in
production.

## Development

```sh
# core must sit next to this repo: packages/core (built), packages/integrations (this repo)
cd sanity        # or storyblok / google-drive
pnpm install
pnpm build
pnpm test
```

Each package's `pnpm-workspace.yaml` links `@loqua/core` to `../../core` for local development.
The opt-in live tests run with `LOQUA_LIVE=1 pnpm test`; they create a throwaway project on the
hosted API and delete it afterwards.

## License

MIT
