import { TranslateIcon } from "@sanity/icons";
import { definePlugin, type DocumentActionComponent } from "sanity";
import { useState } from "react";
import type { GenericTranslationPluginConfig } from "./config.js";
import { GenericTranslationTool, TranslateDialog } from "./ui.js";

const SYSTEM_TYPE = /^(sanity\.|translation\.|system\.|media\.)/;

export function createTranslateAction(config: GenericTranslationPluginConfig): DocumentActionComponent {
  const action: DocumentActionComponent = (props) => {
    const [open, setOpen] = useState(false);
    const hasDoc = Boolean(props.draft || props.published);
    return {
      label: "Translate with Generic Translation",
      icon: TranslateIcon,
      disabled: !hasDoc,
      title: hasDoc ? undefined : "Save the document first",
      onHandle: () => setOpen(true),
      dialog: open && {
        type: "dialog",
        header: "Translate with Generic Translation",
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
 * Generic Translation for Sanity Studio: a "Translate with Generic Translation" document action and a "Generic Translation" tool with per-locale status.
 *
 * ```ts
 * plugins: [genericTranslationTranslate({ locales: ["es", "fr"], sourceLocale: "en", model: "document" })]
 * ```
 */
export const genericTranslationTranslate = definePlugin<GenericTranslationPluginConfig>((config) => {
  const allowed = (type: string) => (config.documentTypes ? config.documentTypes.includes(type) : !SYSTEM_TYPE.test(type));
  const action = createTranslateAction(config);
  return {
    name: "@generic-translation/sanity",
    document: {
      actions: (prev, context) => (allowed(context.schemaType) ? [...prev, action] : prev),
    },
    tools: [
      {
        name: "generic-translation",
        title: "Generic Translation",
        icon: TranslateIcon,
        component: () => <GenericTranslationTool config={config} />,
      },
    ],
  };
});

export type { GenericTranslationPluginConfig, GenericTranslationLocale, GenericTranslationProxyConfig } from "./config.js";
export { useGenericTranslation, useGenericTranslationSecrets, secretsDocId } from "./credentials.js";
export { TranslateDialog, GenericTranslationTool, ConnectionSettings } from "./ui.js";
