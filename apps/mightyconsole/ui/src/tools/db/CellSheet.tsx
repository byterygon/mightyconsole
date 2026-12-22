// The cell viewer (DOC-33 §2, OQ 23; mockup v-json, v-text, v-null, v-bytes), moved from DBee's
// sheet from the right: titled with the column, then its type, the row and the size. The value in
// its own viewer: JSON as a tree or text (JsonViewer, with Find and Copy), long text wrapped,
// bytes as hex or Base64, NULL said as NULL and told apart from the empty string.
import type { ColumnFormat } from "@byterygon/data-grid";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { JsonView } from "@/app/json-view";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CodeBlock } from "@/components/ui/code-block";
import { EmptyState, EmptyStateDescription, EmptyStateTitle } from "@/components/ui/empty-state";
import { HexView } from "@/components/ui/hex-view";
import { Icon } from "@/components/ui/icon";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useFormat } from "@/i18n/format";
import { Copy } from "@/lib/icons";

const parses = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** A `\x…` value's bytes. */
export function bytesOf(value: string): Uint8Array {
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  const out = new Uint8Array(Math.floor(hex.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function base64Of(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export interface CellSheetProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  name: string;
  format: ColumnFormat | undefined;
  /** 1-based. */
  row: number;
  /** The full value; `null` is NULL, `undefined` a row not loaded. */
  value: string | null | undefined;
  /** Opens the column's profile (DOC-19 §4.2). */
  onProfile(): void;
}

export function CellSheet({ open, onOpenChange, name, format, row, value, onProfile }: CellSheetProps) {
  const { t } = useTranslation("db");
  const f = useFormat();
  const [wrap, setWrap] = useState(true);
  const [bytesAs, setBytesAs] = useState<"hex" | "base64">("hex");
  const binary = format?.family === "binary" && typeof value === "string";
  const bytes = binary ? bytesOf(value) : null;
  const size = value === null || value === undefined ? t(($) => $.cell.null) : f.bytes(bytes ? bytes.length : new TextEncoder().encode(value).length);
  const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => undefined);
  const copyButton = (text: string) => (
    <Button size="small" appearance="subtle" className="ms-auto" onClick={() => copy(text)}>
      <Icon icon={Copy} /> {t(($) => $.cell.copy)}
    </Button>
  );
  return (
    <Sheet open={open && value !== undefined} onOpenChange={onOpenChange} side="right" size="md">
      <SheetContent>
        <SheetHeader>
          <SheetTitle className="truncate">{name}</SheetTitle>
          <SheetDescription>{t(($) => $.cell.meta, { type: format?.label ?? "", row: f.count(row), size })}</SheetDescription>
        </SheetHeader>
        <div className="px-inset-lg">
          <Button size="small" appearance="secondary" onClick={onProfile}>
            {t(($) => $.profile.title)}
          </Button>
        </div>
        <SheetBody className="flex min-h-0 flex-col gap-stack-sm" data-testid="db-cell">
          {value === null || value === undefined ? (
            <EmptyState variant="inline">
              <EmptyStateTitle className="font-mono">NULL</EmptyStateTitle>
              <EmptyStateDescription>{t(($) => $.cell.nullHint)}</EmptyStateDescription>
            </EmptyState>
          ) : bytes ? (
            <>
              <div className="flex items-center gap-inline-sm">
                <ToggleGroup aria-label={t(($) => $.cell.bytesAs)} value={[bytesAs]} onValueChange={(v) => v[0] && setBytesAs(v[0] as "hex" | "base64")}>
                  <ToggleGroupItem value="hex">Hex</ToggleGroupItem>
                  <ToggleGroupItem value="base64">Base64</ToggleGroupItem>
                </ToggleGroup>
                {/* HexView has its own Copy hex and Copy text. */}
                {bytesAs === "base64" ? copyButton(base64Of(bytes)) : null}
              </div>
              {bytesAs === "hex" ? <HexView bytes={bytes} bytesPerRow={8} aria-label={t(($) => $.cell.value)} className="min-h-0 flex-1" /> : <CodeBlock code={base64Of(bytes)} appearance="inset" wrap aria-label={t(($) => $.cell.value)} className="min-h-0 flex-1" />}
            </>
          ) : format?.family === "json" && parses(value) ? (
            // The JSON view has its own Tree | Text, Find and Copy (TSK-112).
            <JsonView modeKey="db.cell" aria-label={t(($) => $.cell.value)} text={value} defaultExpandDepth={2} className="min-h-0 flex-1" />
          ) : (
            <>
              <div className="flex items-center gap-inline-sm">
                <label className="flex items-center gap-inline-sm text-body-1">
                  <Checkbox checked={wrap} onCheckedChange={(on) => setWrap(on === true)} /> {t(($) => $.cell.wrap)}
                </label>
                {copyButton(value)}
              </div>
              {value === "" ? <p className="text-body-1 text-fg-muted">{t(($) => $.cell.empty)}</p> : <CodeBlock code={value} appearance="inset" wrap={wrap} aria-label={t(($) => $.cell.value)} className="min-h-0 flex-1" />}
            </>
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
