// Rows of name and value with a tick to leave one out, or the same rows as text (TSK-396; mockup
// api-request p-params, p-bulk, p-headers).
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { KeyValueEditor } from "@/components/ui/key-value-editor";
import { Textarea } from "@/components/ui/textarea";
import { List } from "@/lib/icons";
import { type Row, linesOf, rowsOf } from "./row-text";

/** Header names offered while one is typed. */
export const HEADER_NAMES = ["Accept", "Accept-Encoding", "Accept-Language", "Authorization", "Cache-Control", "Content-Type", "Cookie", "If-Match", "If-Modified-Since", "If-None-Match", "If-Unmodified-Since", "Idempotency-Key", "Origin", "Prefer", "Range", "Referer", "User-Agent", "X-Forwarded-For", "X-Request-Id", "X-Requested-With"];

export function TextSwitch({ text, onText }: { text: boolean; onText: (text: boolean) => void }) {
  const { t } = useTranslation("api");
  return (
    <Button size="small" appearance="subtle" className="ms-auto shrink-0" onClick={() => onText(!text)}>
      <Icon icon={List} /> {text ? t(($) => $.rows.asRows) : t(($) => $.rows.asText)}
    </Button>
  );
}

export function RowsText({ label, rows, onChange }: { label: string; rows: readonly Row[]; onChange: (rows: Row[]) => void }) {
  const { t } = useTranslation("api");
  // As typed: what the rows would write back drops blank lines and spaces under the cursor.
  const [text, setText] = useState(() => linesOf(rows));
  return (
    <>
      <p className="text-caption-1 text-fg-muted">{t(($) => $.rows.textLine)}</p>
      <Textarea aria-label={t(($) => $.rows.textOf, { label })} className="font-mono" rows={8} spellCheck={false} value={text} onValueChange={(next) => (setText(next), onChange(rowsOf(next)))} />
    </>
  );
}

export function Rows({ label, title, rows, onChange, addLabel, suggestions }: { label: string; title?: string; rows: readonly Row[]; onChange: (rows: Row[]) => void; addLabel: string; suggestions?: readonly string[] }) {
  const { t } = useTranslation("api");
  const [text, setText] = useState(false);
  return (
    <div className="flex flex-col gap-stack-xs">
      <div className="flex items-center gap-inline-md">
        {title ? <span className="text-caption-1-strong text-fg-muted">{title}</span> : null}
        <TextSwitch text={text} onText={setText} />
      </div>
      {text ? (
        <RowsText label={label} rows={rows} onChange={onChange} />
      ) : (
        <KeyValueEditor
          aria-label={label}
          keyLabel={t(($) => $.request.colName)}
          allowDuplicates
          canTurnOff
          keySuggestions={suggestions}
          value={rows.map((r) => ({ key: r.name, value: r.value, ...(r.off ? { off: true } : {}) }))}
          onChange={(next) => onChange(next.map((r) => ({ name: r.key, value: r.value, ...(r.off ? { off: true } : {}) })))}
          addLabel={addLabel}
          size="small"
        />
      )}
    </div>
  );
}
