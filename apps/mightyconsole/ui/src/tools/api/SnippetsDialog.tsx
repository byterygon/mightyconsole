// Code (DOC-30 §3.16; mockup x-snippets): the request in curl, HTTP, fetch, Python, Go, Java and C#,
// made here from what the request shows; secret variables and credentials stay placeholders.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { CodeEditor } from "@/components/ui/code-editor";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Copy } from "@/lib/icons";
import { LANGUAGES, type Shape, type SnippetLanguage, snippet } from "./snippets";

const NAMES: Record<SnippetLanguage, string> = { curl: "curl", http: "HTTP", fetch: "fetch", python: "Python", go: "Go", java: "Java", csharp: "C#", websocat: "websocat" };
const EDITOR: Record<SnippetLanguage, string> = { curl: "plaintext", http: "plaintext", fetch: "plaintext", python: "plaintext", go: "plaintext", java: "plaintext", csharp: "plaintext", websocat: "plaintext" };

export function SnippetsDialog({ open, onOpenChange, shape }: { open: boolean; onOpenChange: (open: boolean) => void; shape: Shape }) {
  const { t } = useTranslation("api");
  const [chosen, setLanguage] = useState<SnippetLanguage>("curl");
  const language = shape.subprotocols ? "websocat" : chosen;
  const [copied, setCopied] = useState(false);
  const text = snippet(language, shape);
  return (
    <Dialog size="lg" open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(($) => $.snippets.title)}</DialogTitle>
          <DialogDescription>{t(($) => $.snippets.line)}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <ToggleGroup aria-label={t(($) => $.snippets.language)} size="small" value={[language]} onValueChange={(v) => v[0] && (setLanguage(v[0] as SnippetLanguage), setCopied(false))}>
            {(shape.subprotocols ? (["websocat"] as const) : LANGUAGES).map((l) => (
              <ToggleGroupItem key={l} value={l}>
                {NAMES[l]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <CodeEditor aria-label={t(($) => $.snippets.code)} readOnly language={EDITOR[language]} value={text} onValueChange={() => undefined} className="min-h-panel-xs" />
        </DialogBody>
        <DialogFooter>
          <Button appearance="subtle" onClick={() => onOpenChange(false)}>
            {t(($) => $.snippets.close)}
          </Button>
          <Button
            appearance="primary"
            onClick={() =>
              void navigator.clipboard.writeText(text).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            <Icon icon={Copy} /> {copied ? t(($) => $.snippets.copied) : t(($) => $.snippets.copy)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
