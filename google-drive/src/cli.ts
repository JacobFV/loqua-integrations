import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { Drive, GoogleHttp, MIME, translateDriveFile, translateDriveFolder, type DriveAuth, type TranslateResult } from "./index.js";

const HELP = `generic-translation-drive - translate Google Docs, Sheets, Slides and plain files in Drive with Generic Translation

Usage:
  generic-translation-drive translate <fileOrFolderId> --locales es,fr [options]

Options:
  --locales <list>         Target locales, comma separated (required)
  --source-locale <code>   Source locale (default: project default)
  --target-folder <id>     Write translated copies into this Drive folder
  --dry-run                Report what would be translated; write nothing
  --force                  Re-translate even if the source is unchanged
  --include <glob>         Folder mode: only matching names/paths (repeatable)
  --exclude <glob>         Folder mode: skip matching names/paths (repeatable)
  --kinds <list>           Folder mode: doc,sheet,slides,file
  --modified-after <iso>   Folder mode: only files modified after this time
  --no-recursive           Folder mode: do not descend into sub-folders
  --max-files <n>          Folder mode: stop after n files
  --concurrency <n>        Folder mode: files in parallel (default 2)
  --service-account <path> Service-account JSON key (or GOOGLE_APPLICATION_CREDENTIALS)
  --subject <email>        Impersonate this Workspace user (domain-wide delegation)
  --json                   Print results as JSON

Environment:
  GOOGLE_ACCESS_TOKEN      OAuth access token with the drive scope
  GENERIC_TRANSLATION_API_KEY, GENERIC_TRANSLATION_PROJECT_ID, GENERIC_TRANSLATION_API_URL
`;

function die(msg: string): never {
  console.error(`generic-translation-drive: ${msg}`);
  process.exit(2);
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      locales: { type: "string" },
      "source-locale": { type: "string" },
      "target-folder": { type: "string" },
      "dry-run": { type: "boolean" },
      force: { type: "boolean" },
      include: { type: "string", multiple: true },
      exclude: { type: "string", multiple: true },
      kinds: { type: "string" },
      "modified-after": { type: "string" },
      "no-recursive": { type: "boolean" },
      "max-files": { type: "string" },
      concurrency: { type: "string" },
      "service-account": { type: "string" },
      subject: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, id] = positionals;
  if (values.help || !command) {
    console.log(HELP);
    return command || values.help ? 0 : 2;
  }
  if (command !== "translate") die(`unknown command "${command}"`);
  if (!id) die("missing file or folder id");
  if (!values.locales) die("--locales is required");
  const locales = values.locales.split(",").map((s) => s.trim()).filter(Boolean);

  let auth: DriveAuth;
  const saPath = values["service-account"] ?? process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (process.env.GOOGLE_ACCESS_TOKEN) auth = { accessToken: process.env.GOOGLE_ACCESS_TOKEN };
  else if (saPath) {
    const key = JSON.parse(readFileSync(saPath, "utf8")) as { client_email: string; private_key: string; private_key_id?: string; token_uri?: string };
    auth = { serviceAccount: key, ...(values.subject ? { subject: values.subject } : {}) };
  } else die("set GOOGLE_ACCESS_TOKEN or pass --service-account <key.json>");

  const apiKey = process.env.GENERIC_TRANSLATION_API_KEY;
  if (!apiKey) die("set GENERIC_TRANSLATION_API_KEY");
  const genericTranslation = {
    apiKey,
    ...(process.env.GENERIC_TRANSLATION_PROJECT_ID ? { projectId: process.env.GENERIC_TRANSLATION_PROJECT_ID } : {}),
    ...(process.env.GENERIC_TRANSLATION_API_URL ? { baseUrl: process.env.GENERIC_TRANSLATION_API_URL } : {}),
    ...(values["source-locale"] ? { sourceLocale: values["source-locale"] } : {}),
  };
  const common = {
    auth,
    genericTranslation,
    locales,
    ...(values["source-locale"] ? { sourceLocale: values["source-locale"] } : {}),
    ...(values["target-folder"] ? { targetFolderId: values["target-folder"] } : {}),
    ...(values["dry-run"] ? { dryRun: true } : {}),
    ...(values.force ? { force: true } : {}),
  };

  const probe = await new Drive(new GoogleHttp({ auth })).get(id);
  const printed: TranslateResult[] = [];
  const onResult = (r: TranslateResult) => {
    printed.push(r);
    if (!values.json) {
      const tail = r.error ? ` - ${r.error}` : r.targetName ? ` -> ${r.targetName}` : "";
      console.error(`${r.action.padEnd(11)} [${r.locale}] ${r.sourceName}${tail}${r.units !== undefined ? ` (${r.units} units)` : ""}`);
      for (const w of r.warnings) console.error(`            warning: ${w}`);
    }
  };
  let results: TranslateResult[];
  if (probe.mimeType === MIME.folder) {
    results = await translateDriveFolder({
      ...common,
      folderId: id,
      onResult,
      ...(values.include ? { include: values.include } : {}),
      ...(values.exclude ? { exclude: values.exclude } : {}),
      ...(values.kinds ? { kinds: values.kinds.split(",") as never } : {}),
      ...(values["modified-after"] ? { modifiedAfter: values["modified-after"] } : {}),
      ...(values["no-recursive"] ? { recursive: false } : {}),
      ...(values["max-files"] ? { maxFiles: Number(values["max-files"]) } : {}),
      ...(values.concurrency ? { concurrency: Number(values.concurrency) } : {}),
    });
  } else results = await translateDriveFile({ ...common, fileId: id, onResult });
  if (values.json) console.log(JSON.stringify(results, null, 2));
  else console.error(`${results.length} result(s), ${results.filter((r) => r.action === "error").length} error(s)`);
  return results.some((r) => r.action === "error") ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(`generic-translation-drive: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
