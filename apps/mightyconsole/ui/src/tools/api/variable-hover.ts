// What `{{name}}` stands for, on hover in a code editor (DOC-40 §4.1; mockup api-auth v-hint): the
// editor's own hover, so its keys show it too. A secret says its name and place only.
import { useCallback, useEffect, useRef } from "react";
import type { CodeEditorProps } from "@/components/ui/code-editor";
import { useFromWord } from "./from-word";
import { type Given, variableAt, variableNamed, valueText } from "./variables";

/** `text` as Markdown code, whatever backticks it holds; one line, cut when long. */
function code(text: string): string {
  const line = text.replace(/\s+/g, " ");
  const short = line.length > 200 ? `${line.slice(0, 200)}…` : line;
  const ticks = "`".repeat(Math.max(0, ...[...short.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
  return short === "" ? "" : `${ticks} ${short} ${ticks}`;
}

export function hoverText(given: Given, from: (place: { from: Given["from"]; of?: string | undefined }) => string): string {
  const lines = given.places.map((p, n) => {
    const line = `${from(p)} ${p.from === "secret" ? "•••" : code(valueText(p.value))}`;
    return n === 0 ? line : `~~${line}~~`;
  });
  return [`**${given.name.replace(/[_*]/g, "\\$&")}**`, ...(lines.length > 0 ? lines : [`${from(given)} ${code(given.value ?? "")}`])].join("\n\n");
}

/** `onEditorReady` of an editor whose text may name `variables`. */
export function useVariableHover(variables: readonly Given[]): NonNullable<CodeEditorProps["onEditorReady"]> {
  const from = useFromWord();
  const latest = useRef({ variables, from });
  latest.current = { variables, from };
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  return useCallback((editor, monaco) => {
    stop.current?.();
    const model = editor.getModel();
    if (!model) return;
    // Any language: the body's changes with its media type, the model stays.
    const provider = monaco.languages.registerHoverProvider("*", {
      provideHover(target, position) {
        if (target.uri.toString() !== model.uri.toString()) return null;
        const at = variableAt(target.getLineContent(position.lineNumber), position.column - 1);
        const given = at && variableNamed(latest.current.variables, at.name);
        if (!at || !given) return null;
        return { range: new monaco.Range(position.lineNumber, at.start + 1, position.lineNumber, at.end + 1), contents: [{ value: hoverText(given, latest.current.from), isTrusted: false, supportHtml: false }] };
      },
    });
    stop.current = () => provider.dispose();
  }, []);
}
