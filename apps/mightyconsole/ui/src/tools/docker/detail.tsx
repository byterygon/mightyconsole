// The parts of a Docker thing's own page: the facts, the labels, and the values that may hold a
// secret (a container's environment, a volume's driver options).
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/app/page";
import { Button } from "@/components/ui/button";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/cn";
import { ChevronDown, ChevronRight, Eye, EyeOff } from "@/lib/icons";
import { Section } from "../nats/parts";
import { HIDDEN } from "./format";
import { FullText } from "./parts";

const mono = "font-mono text-code";

/** A table inside a page's text: its first and last column start and end where the text does. */
export const edgeTable = "[&_td:first-child]:ps-[var(--by-border-width-0)] [&_td:last-child]:pe-[var(--by-border-width-0)] [&_th:first-child]:ps-[var(--by-border-width-0)] [&_th:last-child]:pe-[var(--by-border-width-0)]";

export interface FactItem {
  term: string;
  /** A text stays on one line, whole in its tooltip; nothing is a dash. */
  value: ReactNode;
  mono?: boolean;
  /** The whole text, where `value` is short for it. */
  full?: string;
  /** What Copy names; it copies the whole text. */
  copy?: string;
}

/** Facts one under the other, each term as wide in every list of a page. */
export function Facts({ label, items }: { label: string; items: readonly FactItem[] }) {
  return (
    <DescriptionList aria-label={label} divided className="data-divided:[&_[data-slot=description-list-item]:last-child]:border-b data-divided:[&_[data-slot=description-list-item]]:py-0 [&_[data-slot=description-list-term]]:w-field">
      {items.map(({ term, value, mono: code, full, copy }) => {
        const text = full ?? (typeof value === "string" ? value : "");
        return (
          <DescriptionListItem key={term} className="min-h-control-sm items-center">
            <DescriptionListTerm>{term}</DescriptionListTerm>
            <DescriptionListDetails className="flex items-center gap-inline-xs">
              {value === "" ? "—" : text === "" ? value : <FullText text={text} {...(code ? { className: mono } : {})}>{value}</FullText>}
              {copy !== undefined && text !== "" ? <CopyButton value={text} what={copy} className="shrink-0" /> : null}
            </DescriptionListDetails>
          </DescriptionListItem>
        );
      })}
    </DescriptionList>
  );
}

/** The labels, folded. */
export function Labels({ labels }: { labels: Readonly<Record<string, string>> }) {
  const { t } = useTranslation("docker");
  const [open, setOpen] = useState(false);
  const list = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
  return (
    <section aria-label={t(($) => $.overview.labels)} className="flex flex-col gap-stack-sm">
      <button type="button" className="flex items-center gap-inline-sm text-start text-body-1-strong text-fg" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon icon={open ? ChevronDown : ChevronRight} /> {t(($) => $.overview.labels)} <span className="text-body-1 text-fg-muted">{list.length}</span>
      </button>
      {open ? (
        <Table aria-label={t(($) => $.overview.labels)} size="small">
          <TableBody>
            {list.map(([k, v]) => (
              <TableRow key={k}>
                <TableCell className={cn(mono, "w-panel-sm")} wrap>
                  {k}
                </TableCell>
                <TableCell className={cn(mono, "break-all")} wrap>
                  {v}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </section>
  );
}

/**
 * Names with their values hidden until shown, as any of them may hold a password: a hidden value is
 * nowhere in the page, and a copied one is not in the toast. What is shown is this component's own
 * state: give it a `key` that changes with the connection and the thing.
 */
export function HiddenValues({ title, label = title, count, values, empty }: { title: string; /** The table's name. */ label?: string; count: string; values: readonly { name: string; value: string }[]; /** In place of no values. */ empty?: ReactNode }) {
  const { t } = useTranslation("docker");
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const allShown = values.length > 0 && values.every((v) => shown.has(v.name));
  const toggle = (name: string) =>
    setShown((s) => {
      const next = new Set(s);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  return (
    <Section
      title={title}
      note={values.length > 0 ? count : undefined}
      action={
        values.length > 0 ? (
          <Button appearance="subtle" size="small" onClick={() => setShown(new Set(allShown ? [] : values.map((v) => v.name)))}>
            <Icon icon={allShown ? EyeOff : Eye} /> {allShown ? t(($) => $.overview.hideAll) : t(($) => $.overview.showAll)}
          </Button>
        ) : null
      }
    >
      {values.length === 0 ? (
        empty
      ) : (
        <Table aria-label={label} size="small" className={edgeTable}>
          <TableBody>
            {values.map(({ name, value }) => {
              const visible = shown.has(name);
              return (
                <TableRow key={name}>
                  <TableCell className={cn(mono, "w-panel-xs")}>{name}</TableCell>
                  <TableCell className={cn(mono, "break-all", visible ? "text-fg" : "text-fg-muted")} wrap>
                    {visible ? value || <span className="text-fg-muted">{t(($) => $.overview.empty)}</span> : HIDDEN}
                  </TableCell>
                  <TableCell align="end" className="w-control-lg">
                    <span className="flex items-center justify-end gap-inline-xs">
                      <IconButton size="small" appearance="subtle" aria-label={visible ? t(($) => $.overview.hide, { name }) : t(($) => $.overview.show, { name })} aria-pressed={visible} onClick={() => toggle(name)}>
                        <Icon icon={visible ? EyeOff : Eye} />
                      </IconButton>
                      <CopyButton secret value={value} what={t(($) => $.overview.valueOf, { name })} />
                    </span>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}
