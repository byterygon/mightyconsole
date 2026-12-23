// The Health rules sheet of a stream (DOC-28 §3.5, OQ 15, 16, mockup frames hr-sheet and
// hr-readonly): every rule for the stream and for its consumers, with an On checkbox and its
// numbers. Values are the stream's own where it has them (marked "changed", each rule with a
// Reset), else the profile's defaults; clearing a field goes back to them. Thresholds of streams
// that no longer exist are listed at the bottom with Delete. Save writes `extras.monitor.streams`
// on the profile, as editing it does; without the right to edit the profile the sheet reads only.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useFormMarks } from "@/app/form-parts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldError } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { NumberInput } from "@/components/ui/number-input";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ArrowCounterclockwise, Delete, Info, LockClosed } from "@/lib/icons";
import { cn } from "@/lib/cn";
import type { ProfileRecord } from "@/profiles/record";
import type { DescribedError, TabProps } from "../../types";
import { formatCount } from "../format";
import { i18n } from "@/i18n/i18n";
import { ruleName } from "./MonitorTab";
import { BOUNDS, CONSUMER_RULES, MINUTE, type RuleName, type Rules, type RulesPatch, STREAM_RULES, applyPatch, changedCount, orphans, problems, profileRules, streamPatch, withField, withStreamPatch, withoutRule } from "./rules";

/** Whether the person may change the profile, so its thresholds (DOC-28 OQ 3, DOC-27). */
export const mayEditProfile = (p: Pick<ProfileRecord, "access">) => p.access === undefined || p.access === "owner" || p.access === "edit";

export interface HealthRulesSheetProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  stream: string;
  /** The stream's consumers, named under "Rules for its consumers". */
  consumers: readonly string[];
  /** Streams that exist now: thresholds of any other are offered for deletion. */
  existing: ReadonlySet<string>;
  profile: ProfileRecord;
  updateProfile: TabProps["updateProfile"];
  note(error: unknown): DescribedError;
}

type Unit = "percent" | "minutes" | "count";

export function HealthRulesSheet({ open, onOpenChange, stream, consumers, existing, profile, updateProfile, note }: HealthRulesSheetProps) {
  const { t } = useTranslation("nats");
  const readOnly = !updateProfile || !mayEditProfile(profile);
  const base = useMemo(() => profileRules(profile.extras), [profile.extras]);
  const [patch, setPatch] = useState<RulesPatch>({});
  const [dropped, setDropped] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const marks = useFormMarks(formRef);
  useEffect(() => {
    if (!open) return;
    marks.clear();
    setPatch(streamPatch(profile.extras, stream));
    setDropped(new Set());
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `marks` is a new object each render
  }, [open, profile.extras, stream]);

  const rules = applyPatch(base, patch);
  const issues = problems(rules);
  const left = orphans(profile.extras, existing).filter((s) => s !== stream && !dropped.has(s));

  const save = async () => {
    if (!updateProfile || saving || !marks.press(issues)) return;
    setSaving(true);
    setError(null);
    try {
      await updateProfile((r) => {
        let extras = withStreamPatch(r.extras, stream, patch);
        for (const s of dropped) extras = withStreamPatch(extras, s, {});
        return { ...r, extras };
      });
      onOpenChange(false);
    } catch (e) {
      setError(note(e));
    } finally {
      setSaving(false);
    }
  };

  const changed = (rule: RuleName) => patch[rule] !== undefined;
  const set = <R extends RuleName>(rule: R, field: keyof Rules[R] & string, value: unknown) => setPatch((p) => withField(p, base, rule, field, value));

  /** A number of a rule in its unit; empty goes back to the profile default. */
  const num = <R extends RuleName>(rule: R, field: keyof Rules[R] & string, unit: Unit) => {
    const key = `${rule}.${field}`;
    const raw = (rules[rule] as unknown as Record<string, number>)[field]!;
    const own = (patch[rule] as Record<string, unknown> | undefined)?.[field] !== undefined;
    const [min, max] = BOUNDS[key]!;
    const scale = unit === "minutes" ? MINUTE : 1;
    const label = `${ruleName(rule)} · ${fieldWord(key)}`;
    const unitText = unit === "percent" ? "%" : unit === "minutes" ? t(($) => $.monitor.rules.min) : null;
    // A number out of its bounds is marked at once; one wrong beside another only by Save (guidelines §4.2).
    const issue = issues[key] === "range" || marks.has(key) ? issues[key] : undefined;
    return (
      <Field render={<span />} invalid={issue !== undefined} className="inline-flex w-auto flex-row items-center gap-inline-xs">
        {/* The unit stands inside the field, as hr-sheet draws it. */}
        <span className="relative inline-flex">
          <NumberInput
            size="small"
            aria-label={label}
            value={raw / scale}
            min={Math.max(unit === "minutes" ? 1 / 60 : min, min / scale)}
            max={max / scale}
            format={{ maximumFractionDigits: unit === "minutes" ? 2 : 0, useGrouping: unit === "count" }}
            disabled={readOnly || !(rules[rule] as { on: boolean }).on}
            onValueChange={(v) => set(rule, field, v === null ? null : Math.round(v * scale))}
            className={cn("w-20 [&_[data-slot=number-input-decrement]]:hidden [&_[data-slot=number-input-increment]]:hidden", unitText && "[&_input]:pe-inset-xl", own && !readOnly && "[&_input]:bg-accent-subtle [&>div]:border-accent")}
          />
          {unitText ? (
            <span aria-hidden data-slot="field-unit" className="pointer-events-none absolute inset-y-0 end-inline-md flex items-center text-caption-1 text-fg-muted">
              {unitText}
            </span>
          ) : null}
        </span>
        {issue ? (
          <FieldError match>
            {issue === "order" ? t(($) => $.monitor.rules.order) : t(($) => $.monitor.rules.range, { min: formatCount(min / scale), max: formatCount(max / scale) })}
          </FieldError>
        ) : null}
      </Field>
    );
  };
  const dash = <span className="text-fg-subtle">—</span>;
  const text = (s: string) => <span className="text-caption-1 text-fg-muted">{s}</span>;

  const row = (rule: RuleName, warning: ReactNode, critical: ReactNode) => {
    const on = (rules[rule] as { on: boolean }).on;
    // Off, the rule's numbers are disabled: Save marks its checkbox, which takes focus instead.
    const wrongOff = !on && Object.keys(issues).some((key) => key.startsWith(`${rule}.`) && marks.has(key));
    return (
      <tr key={rule} className="border-t border-border-subtle">
        <td className="py-stack-xs pe-inline-sm">
          <Field render={<span />} invalid={wrongOff} className="inline-flex w-auto">
            <Checkbox checked={on} disabled={readOnly} onCheckedChange={(v) => set(rule, "on" as never, v)} aria-label={t(($) => $.monitor.rules.onOf, { rule: ruleName(rule) })} />
          </Field>
        </td>
        <td className="py-stack-xs pe-inline-sm font-semibold">
          <span className="inline-flex flex-wrap items-center gap-inline-xs">
            {ruleName(rule)}
            {changed(rule) && !readOnly ? (
              <Badge size="sm" appearance="tint" variant="info">
                {t(($) => $.monitor.rules.changed)}
              </Badge>
            ) : null}
          </span>
        </td>
        <td className={cn("py-stack-xs pe-inline-sm", !on && "opacity-50")}>
          <span className="inline-flex flex-wrap items-center gap-inline-xs text-caption-1 text-fg-muted">{warning}</span>
        </td>
        <td className={cn("py-stack-xs pe-inline-sm", !on && "opacity-50")}>
          <span className="inline-flex flex-wrap items-center gap-inline-xs text-caption-1 text-fg-muted">{critical}</span>
        </td>
        <td className="py-stack-xs text-end">
          {changed(rule) && !readOnly ? (
            <IconButton size="small" appearance="subtle" aria-label={t(($) => $.monitor.rules.resetRule, { rule: ruleName(rule) })} title={t(($) => $.monitor.rules.resetRule, { rule: ruleName(rule) })} onClick={() => setPatch((p) => withoutRule(p, rule))}>
              <Icon icon={ArrowCounterclockwise} />
            </IconButton>
          ) : null}
        </td>
      </tr>
    );
  };
  const head = (
    <thead>
      <tr className="text-start text-caption-1 font-semibold text-fg-muted">
        <th className="w-control-lg pb-stack-xs text-start">{t(($) => $.monitor.rules.on)}</th>
        <th className="w-1/3 pb-stack-xs text-start">{t(($) => $.monitor.rules.rule)}</th>
        <th className="pb-stack-xs text-start">{t(($) => $.monitor.rules.warningAt)}</th>
        <th className="w-1/4 pb-stack-xs text-start">{t(($) => $.monitor.rules.criticalAt)}</th>
        <th className="w-control-lg" />
      </tr>
    </thead>
  );
  const table = (label: string, body: ReactNode) => (
    <table aria-label={label} className="w-full table-fixed border-collapse text-body-1">
      {head}
      <tbody>{body}</tbody>
    </table>
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange} size="lg">
      <SheetContent className="max-w-panel-xl">
        <SheetHeader>
          <SheetTitle>{t(($) => $.monitor.rules.title, { stream })}</SheetTitle>
          <SheetDescription>{t(($) => $.monitor.rules.lead, { profile: profile.name })}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form
            ref={formRef}
            id="health-rules-form"
            noValidate
            className="flex flex-col gap-stack-md"
            onBlur={() => marks.settle(issues)}
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {readOnly ? (
              <Alert intent="info" icon={<Icon icon={LockClosed} />}>
                <AlertDescription>{t(($) => $.monitor.rules.readOnly, { profile: profile.name })}</AlertDescription>
              </Alert>
            ) : null}
            <h3 className="text-body-1-strong">{t(($) => $.monitor.rules.forStream)}</h3>
            {table(
              t(($) => $.monitor.rules.forStream),
              STREAM_RULES.map((rule) => {
                switch (rule) {
                  case "nearLimit":
                    return row(
                      rule,
                      num(rule, "warning", "percent"),
                      <>
                        {num(rule, "critical", "percent")} · {num(rule, "criticalDiscardNew", "percent")} {text(t(($) => $.monitor.rules.withDiscardNew))}
                      </>,
                    );
                  case "quiet":
                    return row(rule, <>{text(t(($) => $.monitor.rules.quietAfter))} {num(rule, "afterMs", "minutes")}</>, dash);
                  case "replicas":
                    return row(rule, text(t(($) => $.monitor.rules.replicaWarning)), text(t(($) => $.monitor.rules.replicaCritical)));
                  case "sourceBehind":
                    return row(
                      rule,
                      <>
                        {text(t(($) => $.monitor.rules.lagOver))} {num(rule, "lag", "count")} {text(t(($) => $.monitor.rules.orActiveOver))} {num(rule, "activeMs", "minutes")}
                      </>,
                      dash,
                    );
                }
              }),
            )}
            <h3 className="flex items-baseline gap-inline-sm text-body-1-strong">
              {t(($) => $.monitor.rules.forConsumers)}
              {consumers.length > 0 ? <span className="truncate text-caption-1 font-normal text-fg-muted">{consumers.join(", ")}</span> : null}
            </h3>
            {table(
              t(($) => $.monitor.rules.forConsumers),
              CONSUMER_RULES.map((rule) => {
                switch (rule) {
                  case "backlogGrows":
                    return row(
                      rule,
                      <>
                        {text(t(($) => $.monitor.rules.pendingRoseOver))} {num(rule, "samples", "count")} {text(t(($) => $.monitor.rules.samples))}
                      </>,
                      <>
                        {text(t(($) => $.monitor.rules.drainOver))} {num(rule, "drainMs", "minutes")}
                      </>,
                    );
                  case "ackPending":
                    return row(rule, <>{num(rule, "warning", "percent")} {text(t(($) => $.monitor.rules.ofMaxAckPending))}</>, text(t(($) => $.monitor.rules.atMaxAckPending)));
                  case "redeliveries":
                    return row(
                      rule,
                      <>
                        {text(t(($) => $.monitor.rules.anyInTheLast))} {num(rule, "windowMs", "minutes")}
                      </>,
                      <>
                        {text(t(($) => $.monitor.rules.rateRisingOver))} {num(rule, "risingSamples", "count")} {text(t(($) => $.monitor.rules.samples))}
                      </>,
                    );
                  case "deadLetters":
                    return row(rule, text(t(($) => $.monitor.rules.anyInTheLastHour)), dash);
                  case "idleWithWork":
                    return row(rule, <>{text(t(($) => $.monitor.rules.idleOver))} {num(rule, "afterMs", "minutes")}</>, dash);
                  case "paused":
                    return row(rule, text(t(($) => $.monitor.rules.pausedWarns)), dash);
                }
              }),
            )}
            {left.length > 0 && !readOnly ? (
              <section aria-label={t(($) => $.monitor.rules.orphans)} className="flex flex-col gap-stack-sm">
                <h3 className="text-body-1-strong">{t(($) => $.monitor.rules.orphans)}</h3>
                <ul className="flex flex-col rounded-md border border-border-subtle">
                  {left.map((s) => (
                    <li key={s} className="flex items-center gap-inline-md border-b border-border-subtle px-inline-md py-stack-sm last:border-b-0">
                      <span className="font-mono">{s}</span>
                      <span className="text-caption-1 text-fg-muted">{t(($) => $.monitor.rules.changedRules, { count: changedCount(streamPatch(profile.extras, s)) })}</span>
                      <span className="flex-1" />
                      <Button size="small" appearance="outline" onClick={() => setDropped((d) => new Set([...d, s]))} aria-label={t(($) => $.monitor.rules.deleteOf, { stream: s })}>
                        <Icon icon={Delete} /> {t(($) => $.monitor.rules.delete)}
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {!readOnly ? (
              <p className="flex items-center gap-inline-xs text-caption-1 text-fg-muted">
                <Icon icon={Info} size="sm" /> {t(($) => $.monitor.rules.saveNote, { profile: profile.name })}
              </p>
            ) : null}
            {error ? (
              <Alert intent="danger">
                <AlertDescription>
                  {error.title}
                  {error.description ? ` ${error.description}` : ""}
                </AlertDescription>
              </Alert>
            ) : null}
          </form>
        </SheetBody>
        <SheetFooter>
          {readOnly ? (
            <Button appearance="primary" onClick={() => onOpenChange(false)}>
              {t(($) => $.action.close, { ns: "common" })}
            </Button>
          ) : (
            <>
              <Button appearance="subtle" className="me-auto" disabled={changedCount(patch) === 0} onClick={() => setPatch({})}>
                <Icon icon={ArrowCounterclockwise} /> {t(($) => $.monitor.rules.resetAll, { stream })}
              </Button>
              <Button appearance="secondary" onClick={() => onOpenChange(false)}>
                {t(($) => $.action.cancel, { ns: "common" })}
              </Button>
              <Button appearance="primary" type="submit" form="health-rules-form" loading={saving}>
                {t(($) => $.action.save)}
              </Button>
            </>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/** A threshold's name in an input's label (for screen readers). */
function fieldWord(key: string): string {
  switch (key) {
    case "nearLimit.warning":
    case "ackPending.warning":
      return i18n.t(($) => $.monitor.rules.warningAt, { ns: "nats" });
    case "nearLimit.critical":
      return i18n.t(($) => $.monitor.rules.criticalAt, { ns: "nats" });
    case "nearLimit.criticalDiscardNew":
      return i18n.t(($) => $.monitor.rules.withDiscardNew, { ns: "nats" });
    case "quiet.afterMs":
      return i18n.t(($) => $.monitor.rules.quietAfter, { ns: "nats" });
    case "sourceBehind.lag":
      return i18n.t(($) => $.monitor.rules.lagOver, { ns: "nats" });
    case "sourceBehind.activeMs":
      return i18n.t(($) => $.monitor.rules.orActiveOver, { ns: "nats" });
    case "backlogGrows.samples":
      return i18n.t(($) => $.monitor.rules.pendingRoseOver, { ns: "nats" });
    case "backlogGrows.drainMs":
      return i18n.t(($) => $.monitor.rules.drainOver, { ns: "nats" });
    case "redeliveries.windowMs":
      return i18n.t(($) => $.monitor.rules.anyInTheLast, { ns: "nats" });
    case "redeliveries.risingSamples":
      return i18n.t(($) => $.monitor.rules.rateRisingOver, { ns: "nats" });
    default:
      return i18n.t(($) => $.monitor.rules.idleOver, { ns: "nats" });
  }
}
