import { TranslateIcon } from "@sanity/icons";
import { definePlugin, type DocumentActionComponent } from "sanity";
import { useState } from "react";
import type { LoquaPluginConfig } from "./config.js";
import { LoquaTool, TranslateDialog } from "./ui.js";

const SYSTEM_TYPE = /^(sanity\.|translation\.|system\.|media\.)/;

export function createTranslateAction(config: LoquaPluginConfig): DocumentActionComponent {
  const action: DocumentActionComponent = (props) => {
    const [open, setOpen] = useState(false);
    const hasDoc = Boolean(props.draft || props.published);
    return {
      label: "Translate with Loqua",
      icon: TranslateIcon,
      disabled: !hasDoc,
      title: hasDoc ? undefined : "Save the document first",
      onHandle: () => setOpen(true),
      dialog: open && {
        type: "dialog",
        header: "Translate with Loqua",
        onClose: () => {
          setOpen(false);
          props.onComplete();
        },
        content: (
          <TranslateDialog
            documentId={props.id}
            documentType={props.type}
            config={config}
            onClose={() => {
              setOpen(false);
              props.onComplete();
            }}
          />
        ),
      },
    };
  };
  return action;
}

/**
 * Loqua for Sanity Studio: a "Translate with Loqua" document action and a "Loqua" tool with per-locale status.
 *
 * ```ts
 * plugins: [loquaTranslate({ locales: ["es", "fr"], sourceLocale: "en", model: "document" })]
 * ```
 */
export const loquaTranslate = definePlugin<LoquaPluginConfig>((config) => {
  const allowed = (type: string) => (config.documentTypes ? config.documentTypes.includes(type) : !SYSTEM_TYPE.test(type));
  const action = createTranslateAction(config);
  return {
    name: "@loqua/sanity",
    document: {
      actions: (prev, context) => (allowed(context.schemaType) ? [...prev, action] : prev),
    },
    tools: [
      {
        name: "loqua",
        title: "Loqua",
        icon: TranslateIcon,
        component: () => <LoquaTool config={config} />,
      },
    ],
  };
});

export type { LoquaPluginConfig, LoquaLocale, LoquaProxyConfig } from "./config.js";
export { useLoqua, useLoquaSecrets, secretsDocId } from "./credentials.js";
export { TranslateDialog, LoquaTool, ConnectionSettings } from "./ui.js";
