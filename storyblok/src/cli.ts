import { parseArgs } from "node:util";
import { GenericTranslation } from "@generic-translation/core";
import { StoryblokClient, type Region } from "./client.js";
import { genericTranslationTranslator } from "./translator.js";
import { translateSpace, translateStory, type StoryResult } from "./translate.js";

const HELP = `generic-translation-storyblok - translate Storyblok stories with Generic Translation

Usage:
  generic-translation-storyblok translate --space <id> (--story <id|full-slug> | --all) --locales es,fr [options]

Options:
  --space <id>          Storyblok space id (or STORYBLOK_SPACE_ID)
  --story <id|slug>     Translate one story
  --all                 Translate every story in the space
  --locales <a,b>       Target language codes
  --source <code>       Default language code (never translated into)
  --mode field|folder   field: field__i18n__<lang> keys (default); folder: copy under <lang>/ folders
  --source-folder <f>   Folder mode: folder holding source stories (stripped from target path)
  --starts-with <slug>  With --all: only stories under this slug prefix
  --concurrency <n>     With --all: stories in parallel (default 2)
  --region eu|us|ca|ap|cn
  --oauth               Treat the token as an OAuth token (default: personal access token)
  --all-fields          Also translate fields not marked translatable
  --translate-slugs     Also translate story names / slugs
  --publish             Publish after writing
  --dry-run             Show what would change, write nothing
  -h, --help

Environment:
  STORYBLOK_TOKEN (personal access token) or STORYBLOK_OAUTH_TOKEN, STORYBLOK_SPACE_ID,
  GENERIC_TRANSLATION_API_KEY, GENERIC_TRANSLATION_PROJECT_ID, GENERIC_TRANSLATION_API_URL
`;

function printResult(r: StoryResult): void {
  for (const l of r.locales) {
    const extra = [l.reason, ...l.warnings.map((w) => `warning: ${w}`)].filter(Boolean).join("; ");
    console.log(`${r.fullSlug} [${l.locale}] ${l.action} (${l.fields} fields, ${l.segments} segments)${extra ? ` - ${extra}` : ""}`);
  }
}

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      space: { type: "string" },
      story: { type: "string" },
      all: { type: "boolean" },
      locales: { type: "string" },
      source: { type: "string" },
      mode: { type: "string" },
      "source-folder": { type: "string" },
      "starts-with": { type: "string" },
      concurrency: { type: "string" },
      region: { type: "string" },
      oauth: { type: "boolean" },
      "all-fields": { type: "boolean" },
      "translate-slugs": { type: "boolean" },
      publish: { type: "boolean" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help || positionals[0] !== "translate") {
    console.log(HELP);
    return values.help ? 0 : 1;
  }
  const env = process.env;
  const spaceId = values.space ?? env.STORYBLOK_SPACE_ID;
  const token = values.oauth ? env.STORYBLOK_OAUTH_TOKEN ?? env.STORYBLOK_TOKEN : env.STORYBLOK_TOKEN ?? env.STORYBLOK_OAUTH_TOKEN;
  const locales = (values.locales ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const mode = values.mode ?? "field";
  const problems: string[] = [];
  if (!spaceId) problems.push("--space is required");
  if (!token) problems.push("set STORYBLOK_TOKEN (personal access token) or STORYBLOK_OAUTH_TOKEN");
  if (!locales.length) problems.push("--locales is required");
  if (mode !== "field" && mode !== "folder") problems.push("--mode must be field or folder");
  if (!values.story && !values.all) problems.push("pass --story or --all");
  if (!env.GENERIC_TRANSLATION_API_KEY && !values["dry-run"]) problems.push("set GENERIC_TRANSLATION_API_KEY");
  if (problems.length) {
    console.error(problems.map((p) => `error: ${p}`).join("\n"));
    return 2;
  }
  const client = new StoryblokClient({
    spaceId: spaceId!,
    token: token!,
    tokenType: values.oauth || (!env.STORYBLOK_TOKEN && env.STORYBLOK_OAUTH_TOKEN) ? "oauth" : "personal",
    region: (values.region as Region | undefined) ?? "eu",
  });
  const genericTranslation = new GenericTranslation({
    ...(env.GENERIC_TRANSLATION_API_KEY ? { apiKey: env.GENERIC_TRANSLATION_API_KEY } : {}),
    ...(values.source ? { sourceLocale: values.source } : {}),
  });
  const common = {
    client,
    translator: genericTranslationTranslator(genericTranslation),
    locales,
    mode: mode as "field" | "folder",
    ...(values.source ? { sourceLocale: values.source } : {}),
    ...(values["source-folder"] ? { sourceFolder: values["source-folder"] } : {}),
    publish: values.publish ?? false,
    dryRun: values["dry-run"] ?? false,
    translatableOnly: !values["all-fields"],
    translateSlugs: values["translate-slugs"] ?? false,
  };
  if (values.story) {
    printResult(await translateStory({ ...common, story: values.story }));
    return 0;
  }
  const res = await translateSpace({
    ...common,
    ...(values["starts-with"] ? { startsWith: values["starts-with"] } : {}),
    concurrency: values.concurrency ? Number(values.concurrency) : 2,
    onProgress: ({ story, result, error }) => {
      if (result) printResult(result);
      else console.error(`${story.full_slug}: FAILED ${error?.message}`);
    },
  });
  console.log(`${res.stories.length} stories processed, ${res.errors.length} failed`);
  return res.errors.length ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
