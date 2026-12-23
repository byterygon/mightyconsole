// "Use this theme": files for an app, or a link. The text of a file comes from `exportTheme` of
// @byterygon/design-tokens, the function `by-tokens export` calls, with the header source
// `<name>.theme.json` (the name the theme-file download has), so `by-tokens export <format> --theme
// <name>.theme.json` prints the same bytes. A test compares them. The link is the Studio's address
// with the state in its hash (`encodeState`): the theme travels inside it and nothing is uploaded.
import { EXPORT_FORMATS, type ExportFormat, type ExportResult, exportFormat, exportTheme } from "@byterygon/design-tokens/build";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/alert/alert";
import { Button } from "@/components/button/button";
import { CodeBlock } from "@/components/code-block/code-block";
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from "@/components/dialog/dialog";
import { Icon } from "@/components/icon/icon";
import { Input } from "@/components/input/input";
import { Spinner } from "@/components/spinner/spinner";
import { ArrowDownload, Copy } from "@/lib/icons";
import { useEffect, useRef, useState } from "react";
import type { Check } from "../check.ts";
import { Choice, copyText, downloadText, useNotify } from "../parts.tsx";
import { type View, stateHash } from "../state/persist.ts";
import type { ThemeDoc } from "../state/theme-edit.ts";

/** What a download holds for a theme and a format: exactly `exportTheme`'s result. */
export const studioExport = (theme: ThemeDoc, format: ExportFormat): Promise<ExportResult> => exportTheme(theme, format);

/** Above this many characters a link may be cut by mail and chat tools: warn. */
export const SHARE_LINK_WARN = 2000;
/** Above this many characters the Studio offers no link: send the theme file instead. */
export const SHARE_LINK_MAX = 32_000;

/** `href` with its hash replaced by `hash`. */
export function shareLink(href: string, hash: string): string {
  const at = href.indexOf("#");
  return `${at === -1 ? href : href.slice(0, at)}${hash}`;
}

/** The formats in everyday words, the common ones first: what each is called, who it is for, what to do with it. */
const WORDS: Partial<Record<ExportFormat, readonly [name: string, audience: string, next: string]>> = {
  css: ["CSS file", "For any web app", "Add the file to the app and load it before the app's own styles."],
  tailwind: ["Tailwind theme", "For apps with Tailwind 4", "Load it after Tailwind and after the CSS file."],
  shadcn: ["shadcn/ui colours", "For apps with shadcn/ui parts", "Load it after the CSS file."],
  figma: ["Figma variables", "For a design in Figma", "Figma reads it with a plugin that imports variables."],
  theme: ["Theme file", "To change the theme again later", "Open it here with Themes, then Open a theme file or link."],
};
const EXPERT: Partial<Record<ExportFormat, string>> = { dtcg: "Design token tools", ts: "Canvas, charts, tests", monaco: "Code editors", registry: "Self-hosted registry" };
const COMMON = Object.keys(WORDS) as ExportFormat[];
const REST = EXPORT_FORMATS.map((info) => info.format).filter((format) => !COMMON.includes(format));

/** Downloads one format of a theme; false when the theme breaks a rule and nothing is made. */
export async function downloadFormat(theme: ThemeDoc, format: ExportFormat): Promise<string | undefined> {
  const info = exportFormat(format)!;
  const result = await studioExport(theme, format);
  if (!result.ok || result.content === undefined) return undefined;
  const name = info.download(result.theme);
  downloadText(result.content, name, info.mediaType);
  return name;
}

/** The theme file, for the places that offer it outside the dialog: also of a theme that is not readable yet. */
export async function downloadThemeFile(theme: ThemeDoc): Promise<string> {
  const made = await downloadFormat(theme, "theme");
  if (made !== undefined) return made;
  const name = exportFormat("theme")!.download(String(theme["name"]));
  downloadText(`${JSON.stringify(theme, null, 2)}\n`, name, "application/json");
  return name;
}

const PREVIEW_CHARS = 400_000;

export interface UseDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly theme: ThemeDoc;
  readonly label: string;
  readonly view: View;
  readonly check: Check;
  readonly advanced: boolean;
  readonly onReadable: () => void;
}

export function UseDialog({ open, onOpenChange, label, check, onReadable, ...rest }: UseDialogProps) {
  const [tab, setTab] = useState<"app" | "share">("app");
  return (
    <Dialog size="xl" open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="truncate" title={label}>
            Use {label}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-lg overflow-y-auto" style={{ minHeight: 400 }}>
          <Choice
            label="Where to use it"
            size="medium"
            value={tab}
            options={[
              ["app", "In an app"],
              ["share", "Share a link"],
            ]}
            onChange={setTab}
          />
          {check.ok ? null : (
            <Alert intent="danger">
              <AlertTitle>{check.title}</AlertTitle>
              <AlertDescription>{check.where}. Fix this before taking the theme away.</AlertDescription>
              <AlertActions>
                <Button appearance="secondary" size="small" onClick={onReadable}>
                  Make readable
                </Button>
              </AlertActions>
            </Alert>
          )}
          {open && (tab === "app" ? <InAnApp {...rest} blocked={!check.ok} /> : <ShareLink {...rest} blocked={!check.ok} />)}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

type PartProps = Pick<UseDialogProps, "theme" | "view" | "advanced"> & { readonly blocked: boolean };

function InAnApp({ theme, advanced, blocked }: PartProps) {
  const [chosen, setFormat] = useState<ExportFormat>("css");
  const notify = useNotify();
  const formats = advanced ? [...COMMON, ...REST] : COMMON;
  const format = formats.includes(chosen) ? chosen : "css";
  const info = exportFormat(format)!;
  const [result, setResult] = useState<{ theme: ThemeDoc; format: ExportFormat; value: ExportResult }>();
  useEffect(() => {
    let current = true;
    void studioExport(theme, format).then((value) => current && setResult({ theme, format, value }));
    return () => {
      current = false;
    };
  }, [theme, format]);
  const now = result?.theme === theme && result.format === format ? result.value : undefined;
  const content = blocked ? undefined : now?.content;
  const name = now?.theme ?? String(theme["name"]);
  const file = info.download(name);
  const words = WORDS[format];

  return (
    <div className="grid gap-gap-md" style={{ gridTemplateColumns: "232px minmax(0, 1fr)" }}>
      <div className="flex flex-col">
        <div role="group" aria-label="File" className="flex flex-col">
          {formats.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={id === format}
              data-format={id}
              onClick={() => setFormat(id)}
              className="flex cursor-pointer flex-col rounded-md border-0 bg-transparent px-inset-xs py-inline-sm text-start text-body-1 text-fg outline-none hover:bg-hover aria-pressed:bg-selected focus-visible:outline-solid focus-visible:outline-[length:var(--by-ring-width)] focus-visible:-outline-offset-[var(--by-ring-width)] focus-visible:outline-ring"
            >
              <span>{WORDS[id]?.[0] ?? exportFormat(id)!.label}</span>
              <span className="text-caption-1 text-fg-muted">{WORDS[id]?.[1] ?? EXPERT[id]}</span>
            </button>
          ))}
        </div>
        {advanced ? null : <span className="px-inset-xs py-inset-xs text-caption-1 text-fg-muted">{REST.length} more formats in Advanced</span>}
      </div>
      <section aria-label={words?.[0] ?? info.label} className="flex min-w-0 flex-col gap-stack-md">
        <div className="flex flex-col">
          <h3 className="text-subtitle-2 text-fg">{words?.[0] ?? info.label}</h3>
          <span className="truncate font-mono text-caption-1 text-fg-muted" title={file}>
            {file}
          </span>
        </div>
        <p className="text-body-1 text-fg">{advanced || !words ? info.install : words[2]}</p>
        <div className="flex flex-wrap items-center gap-inline-sm">
          <Button
            appearance="primary"
            disabled={content === undefined}
            onClick={() => {
              downloadText(content!, file, info.mediaType);
              notify(`${file} downloaded`);
            }}
          >
            <Icon icon={ArrowDownload} />
            Download
          </Button>
          <Button appearance="secondary" disabled={content === undefined} onClick={() => void copyText(content!).then((ok) => (ok ? notify("Copied") : notify("Unable to copy. Download the file instead.", { type: "danger" })))}>
            <Icon icon={Copy} />
            Copy
          </Button>
          {now || blocked ? null : <Spinner size="sm" label="Making the file" />}
        </div>
        {advanced && content !== undefined ? (
          <>
            <CodeBlock
              aria-label={`${info.label} contents`}
              className="max-h-panel-xs"
              language={info.mediaType === "application/json" ? "json" : "text"}
              code={content.length > PREVIEW_CHARS ? `${content.slice(0, PREVIEW_CHARS)}\n… (${content.length - PREVIEW_CHARS} more characters in the file)` : content}
            />
            <code className="font-mono text-caption-1 wrap-anywhere text-fg-muted">
              by-tokens export {format} --theme ./{name}.theme.json
            </code>
          </>
        ) : null}
      </section>
    </div>
  );
}

function ShareLink({ theme, view, blocked }: PartProps) {
  const [link, setLink] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const notify = useNotify();
  useEffect(() => {
    let current = true;
    void stateHash(theme, view).then((hash) => current && setLink(shareLink(location.href, hash)));
    return () => {
      current = false;
    };
  }, [theme, view]);
  const file = () => void downloadThemeFile(theme).then((name) => notify(`${name} downloaded`));
  const long = link.length.toLocaleString("en");
  if (link.length > SHARE_LINK_MAX && !blocked) {
    return (
      <Alert intent="danger">
        <AlertDescription>This theme is too large for a link. Send the theme file instead.</AlertDescription>
        <AlertActions>
          <Button appearance="secondary" size="small" onClick={file}>
            Download theme file
          </Button>
        </AlertActions>
      </Alert>
    );
  }
  return (
    <div className="flex flex-col gap-stack-md">
      <div className="flex flex-col gap-stack-xs">
        <label htmlFor="studio-share-link" className="text-body-1 text-fg">
          Link to this theme
        </label>
        <div className="flex gap-inline-sm">
          <Input id="studio-share-link" ref={field} className="min-w-0 flex-1 font-mono" readOnly disabled={blocked} value={blocked ? "" : link} onFocus={(event) => event.currentTarget.select()} />
          <Button
            appearance="primary"
            disabled={blocked || link === ""}
            onClick={() =>
              void copyText(link).then((ok) => {
                if (ok) return notify("Link copied");
                field.current?.focus();
                field.current?.select();
                notify("Unable to copy. The link is selected: press Ctrl+C.", { type: "danger" });
              })
            }
          >
            <Icon icon={Copy} />
            Copy link
          </Button>
        </div>
        <span className="text-caption-1 text-fg-muted">
          The link holds the whole theme. Nothing is uploaded.
          {location.protocol === "file:" ? " This Studio runs from a folder, so the link opens where the Studio is in the same place; the part from # works with any copy of it." : ""}
        </span>
      </div>
      {link.length > SHARE_LINK_WARN && !blocked ? (
        <Alert intent="warning">
          <AlertDescription>This link has {long} characters. Some mail and chat tools cut it. Send the theme file instead.</AlertDescription>
          <AlertActions>
            <Button appearance="secondary" size="small" onClick={file}>
              Download theme file
            </Button>
          </AlertActions>
        </Alert>
      ) : null}
    </div>
  );
}
