import { Badge, Box, Button, Card, Checkbox, Flex, Spinner, Text, TextInput } from "@sanity/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useClient, useSchema } from "sanity";
import { baseId } from "../core/documents.js";
import { genericTranslationTranslator } from "../core/translate.js";
import { getTranslationStatus, translateDocument, type LocaleResult, type LocaleStatus, type SanityClientLike } from "../server.js";
import { DEFAULT_API_VERSION, normalizeLocales, type GenericTranslationPluginConfig } from "./config.js";
import { useGenericTranslation, useGenericTranslationSecrets } from "./credentials.js";

function useStudioClient(config: GenericTranslationPluginConfig): SanityClientLike {
  return useClient({ apiVersion: config.apiVersion ?? DEFAULT_API_VERSION }) as unknown as SanityClientLike;
}

const stateTone = (s: LocaleStatus["state"]) =>
  s === "published" ? "positive" : s === "draft" ? "primary" : s === "partial" ? "caution" : "default";

function describe(s: LocaleStatus): string {
  if (s.state === "partial") return `partial ${s.done}/${s.total}`;
  if (s.state === "published" && s.total !== undefined) return `done ${s.done}/${s.total}`;
  return s.outdated ? `${s.state} (source changed)` : s.state;
}

/** Shown when no API key / proxy is configured; lets an editor with write access store a key. */
export function ConnectionSettings({ config }: { config: GenericTranslationPluginConfig }) {
  const { secrets, save, loading } = useGenericTranslationSecrets(config);
  const [apiKey, setApiKey] = useState("");
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    if (secrets?.projectId) setProjectId(secrets.projectId);
  }, [secrets]);
  const onSave = async () => {
    setBusy(true);
    try {
      await save({ apiKey: apiKey || secrets?.apiKey, projectId: projectId || undefined });
      setApiKey("");
      setMsg("Saved.");
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Flex direction="column" gap={3}>
      <Text size={1} muted>
        Generic Translation is not connected. Paste a project API key (needs the translations:generate permission). It is stored in
        the private document secrets.{config.genericTranslation?.secretsNamespace ?? "generic-translation"}, readable by Studio users with dataset
        read access. For stricter isolation configure a proxy instead.
      </Text>
      <TextInput
        type="password"
        placeholder={secrets?.apiKey ? "API key saved (enter a new one to replace)" : "gt-api-..."}
        value={apiKey}
        onChange={(e) => setApiKey(e.currentTarget.value)}
        disabled={loading}
      />
      <TextInput
        placeholder="Project id (optional when the key is project-scoped)"
        value={projectId}
        onChange={(e) => setProjectId(e.currentTarget.value)}
      />
      <Flex gap={2} align="center">
        <Button text="Save" tone="primary" onClick={onSave} disabled={busy || (!apiKey && !secrets?.apiKey)} />
        {msg && <Text size={1}>{msg}</Text>}
      </Flex>
    </Flex>
  );
}

export function TranslateDialog({
  documentId,
  documentType,
  config,
  onClose,
}: {
  documentId: string;
  documentType: string;
  config: GenericTranslationPluginConfig;
  onClose: () => void;
}) {
  const client = useStudioClient(config);
  const schema = useSchema();
  const conn = useGenericTranslation(config);
  const sourceLocale = config.sourceLocale ?? "en";
  const locales = useMemo(() => normalizeLocales(config.locales).filter((l) => l.id !== sourceLocale), [config.locales, sourceLocale]);
  const [status, setStatus] = useState<LocaleStatus[] | null>(null);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [overwrite, setOverwrite] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Record<string, string>>({});
  const [results, setResults] = useState<LocaleResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    getTranslationStatus(client, documentId, {
      locales: locales.map((l) => l.id),
      sourceLocale,
      model: config.model,
      layout: config.layout,
    })
      .then((s) => {
        setStatus(s);
        setSelected((prev) => (Object.keys(prev).length ? prev : Object.fromEntries(s.map((x) => [x.locale, x.state === "missing" || x.state === "partial"]))));
      })
      .catch((e: Error) => setError(e.message));
  }, [client, documentId, locales, sourceLocale, config.model, config.layout]);
  useEffect(refresh, [refresh]);

  const chosen = locales.filter((l) => selected[l.id]).map((l) => l.id);

  const run = async () => {
    if (conn.status !== "ready") return;
    setRunning(true);
    setError(null);
    setResults(null);
    try {
      const res = await translateDocument(client, documentId, {
        locales: chosen,
        sourceLocale,
        model: config.model,
        layout: config.layout,
        languageField: config.languageField,
        translator: genericTranslationTranslator(conn.genericTranslation),
        schema: schema as unknown as { get(n: string): object | undefined },
        existing: overwrite ? "overwrite" : "skip",
        publish: config.publish,
        skipFields: config.skipFields,
        onProgress: ({ locale, done, total }) => setProgress((p) => ({ ...p, [locale]: `${done}/${total}` })),
      });
      setResults(res.results);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  if (conn.status === "loading") return <Flex padding={4} justify="center"><Spinner /></Flex>;
  if (conn.status === "missing") return <ConnectionSettings config={config} />;

  return (
    <Flex direction="column" gap={4}>
      <Text size={1} muted>
        Translate this {documentType} from {sourceLocale} using Generic Translation. Existing translations are left alone unless you
        tick overwrite.
      </Text>
      {!status && !error && <Spinner />}
      <Flex direction="column" gap={2}>
        {locales.map((l) => {
          const s = status?.find((x) => x.locale === l.id);
          return (
            <Card key={l.id} padding={2} border radius={2}>
              <Flex align="center" gap={3}>
                <Checkbox
                  checked={Boolean(selected[l.id])}
                  disabled={running}
                  onChange={(e) => setSelected((p) => ({ ...p, [l.id]: e.currentTarget.checked }))}
                />
                <Box flex={1}>
                  <Text size={1}>{l.title ?? l.id} <Text as="span" size={0} muted>({l.id})</Text></Text>
                </Box>
                {progress[l.id] && running && <Text size={0} muted>{progress[l.id]}</Text>}
                {s && <Badge tone={stateTone(s.state)}>{describe(s)}</Badge>}
              </Flex>
            </Card>
          );
        })}
      </Flex>
      <Flex align="center" gap={2}>
        <Checkbox checked={overwrite} disabled={running} onChange={(e) => setOverwrite(e.currentTarget.checked)} />
        <Text size={1}>Overwrite existing translations</Text>
      </Flex>
      {results && (
        <Flex direction="column" gap={2}>
          {results.map((r) => (
            <Text key={r.locale} size={1}>
              {r.locale}: {r.status}
              {r.error ? ` (${r.error})` : ""}
              {r.warnings.length ? `, ${r.warnings.length} segment(s) kept in the source language` : ""}
            </Text>
          ))}
        </Flex>
      )}
      {error && <Card tone="critical" padding={3} radius={2}><Text size={1}>{error}</Text></Card>}
      <Flex gap={2} justify="flex-end">
        <Button text="Close" mode="ghost" onClick={onClose} disabled={running} />
        <Button
          text={running ? "Translating…" : `Translate (${chosen.length})`}
          tone="primary"
          onClick={run}
          disabled={running || chosen.length === 0}
        />
      </Flex>
    </Flex>
  );
}

interface Row {
  id: string;
  type: string;
  title: string;
  statuses: LocaleStatus[];
}

/** The "Generic Translation" tool: translation status per locale for every document of the configured types. */
export function GenericTranslationTool({ config }: { config: GenericTranslationPluginConfig }) {
  const client = useStudioClient(config);
  const schema = useSchema();
  const conn = useGenericTranslation(config);
  const sourceLocale = config.sourceLocale ?? "en";
  const languageField = config.languageField ?? "language";
  const locales = useMemo(() => normalizeLocales(config.locales).filter((l) => l.id !== sourceLocale), [config.locales, sourceLocale]);
  const types = useMemo(
    () => config.documentTypes ?? (schema.getTypeNames?.() ?? []).filter((n: string) => schema.get(n)?.type?.name === "document" && !n.startsWith("sanity.") && !n.startsWith("translation.") && n !== "media.tag"),
    [config.documentTypes, schema],
  );
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const docs: { _id: string; _type: string; title?: string }[] = await client.fetch(
        `*[_type in $types && !(_id in path("drafts.**")) && (!defined(${languageField}) || ${languageField} == $source)][0...200]{_id,_type,"title":coalesce(title,name,"")}`,
        { types, source: sourceLocale },
      );
      const out: Row[] = [];
      for (const d of docs) {
        const statuses = await getTranslationStatus(client, d._id, {
          locales: locales.map((l) => l.id),
          sourceLocale,
          model: config.model,
          layout: config.layout,
        });
        out.push({ id: d._id, type: d._type, title: typeof d.title === "string" && d.title ? d.title : d._id, statuses });
      }
      setRows(out);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [client, types, locales, sourceLocale, languageField, config.model, config.layout]);
  useEffect(() => {
    void load();
  }, [load]);

  const translateMissing = async (row: Row) => {
    if (conn.status !== "ready") return;
    setBusy(row.id);
    try {
      await translateDocument(client, row.id, {
        locales: row.statuses.filter((s) => s.state === "missing" || s.state === "partial").map((s) => s.locale),
        sourceLocale,
        model: config.model,
        layout: config.layout,
        languageField: config.languageField,
        translator: genericTranslationTranslator(conn.genericTranslation),
        schema: schema as unknown as { get(n: string): object | undefined },
        publish: config.publish,
        skipFields: config.skipFields,
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Box padding={4}>
      <Flex direction="column" gap={4}>
        <Text size={3} weight="semibold">Generic Translation translations</Text>
        {conn.status === "missing" && <ConnectionSettings config={config} />}
        {error && <Card tone="critical" padding={3} radius={2}><Text size={1}>{error}</Text></Card>}
        {!rows && !error && <Spinner />}
        {rows?.length === 0 && <Text size={1} muted>No documents of the configured types.</Text>}
        {rows?.map((r) => (
          <Card key={r.id} padding={3} border radius={2}>
            <Flex align="center" gap={3} wrap="wrap">
              <Box flex={1}>
                <Text size={1} weight="medium">{r.title}</Text>
                <Text size={0} muted>{r.type} · {baseId(r.id)}</Text>
              </Box>
              {r.statuses.map((s) => (
                <Badge key={s.locale} tone={stateTone(s.state)}>{s.locale}: {describe(s)}</Badge>
              ))}
              <Button
                text="Translate missing"
                fontSize={1}
                disabled={busy !== null || conn.status !== "ready" || !r.statuses.some((s) => s.state === "missing" || s.state === "partial")}
                onClick={() => translateMissing(r)}
                loading={busy === r.id}
              />
            </Flex>
          </Card>
        ))}
      </Flex>
    </Box>
  );
}
