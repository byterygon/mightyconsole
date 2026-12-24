// Small parts the Docker screens share: an action whose failure stays on the page or in the dialog
// that sent it (guidelines §4.9), a time (§4.12) and a text that may be cut (§4.4).
import { useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AccessNotice, useRefusals } from "@/app/access-ui";
import { approvalIdOf } from "@/app/confirmations";
import { ErrorReference } from "@/app/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { RelativeTime } from "@/components/ui/relative-time";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { i18n } from "@/i18n/i18n";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import type { DescribedError } from "../types";
import { type ContainerVerb, fmt, verbDone, verbFailed } from "./format";

/** What a verb is sent for: the id the server takes, and the name a person knows. */
export interface ActionTarget {
  id: string;
  name: string;
}

export interface Failure {
  title: string;
  /** Each object that failed with Docker's reason; the name is left out where the title says it. */
  items: readonly { name?: string; error: string }[];
  /** The call itself failed: no object has a result. */
  cause?: DescribedError;
}

/** Several targets are always containers: the other kinds are removed one at a time. */
const nameOf = (targets: readonly ActionTarget[]) => (targets.length === 1 ? targets[0]!.name : i18n.t(($) => $.count.container, { ns: "docker", count: targets.length }));

/**
 * Runs a verb on Docker objects: which one runs, and the last failure until the next try or
 * `clear`. A page and a dialog on it take one each, so a failure shows where it happened.
 */
export function useDockerAction(note: (e: unknown) => DescribedError) {
  const [busy, setBusy] = useState<ContainerVerb | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);

  /** The results and the targets that failed, or `null` when the call itself failed. */
  const run = async <R extends { error?: string }>(verb: ContainerVerb, targets: readonly ActionTarget[], call: () => Promise<readonly R[]>): Promise<{ results: readonly R[]; failed: ActionTarget[] } | null> => {
    setBusy(verb);
    setFailure(null);
    try {
      const results = await call();
      // The server answers in the order of the request.
      const failed = targets.flatMap((target, i) => (results[i]?.error === undefined ? [] : [{ target, error: results[i].error }]));
      const done = targets.length - failed.length;
      if (failed.length > 0) {
        setFailure({
          title: done > 0 ? i18n.t(($) => $.toast.partly, { ns: "docker", done: verbDone(verb, i18n.t(($) => $.count.container, { ns: "docker", count: done })), failed: failed.length }) : verbFailed(verb, nameOf(targets)),
          items: failed.map((f) => (targets.length === 1 ? { error: f.error } : { name: f.target.name, error: f.error })),
        });
      }
      return { results, failed: failed.map((f) => f.target) };
    } catch (e) {
      // The person closed the server's own question: nothing was sent.
      if (approvalIdOf(e) !== null) return null;
      const cause = note(e);
      setFailure({
        title: verbFailed(verb, nameOf(targets)),
        items: [{ ...(targets.length === 1 ? {} : { name: fmt().list(targets.map((x) => x.name)) }), error: [cause.title, cause.description].filter(Boolean).join(" ") }],
        cause,
      });
      return null;
    } finally {
      setBusy(null);
    }
  };

  const clear = useCallback(() => setFailure(null), []);
  return { busy, failure, run, clear };
}

/** Failures listed before the list scrolls inside the alert. */
const UNSCROLLED = 6;

/** Which objects an action failed on, and why, with a way to dismiss it. */
export function FailureAlert({ failure, onClose }: { failure: Failure | null; onClose(): void }) {
  const { t } = useTranslation("errors");
  const refuse = useRefusals();
  if (failure === null) return null;
  const refusal = failure.cause?.denied ? refuse(failure.cause.denied) : null;
  if (refusal) return <AccessNotice refusal={refusal} onClose={onClose} />;
  const unreachable = failure.cause?.code === "Unavailable" && !failure.cause.kind;
  const scrolls = failure.items.length > UNSCROLLED;
  return (
    <Alert intent="danger" onDismiss={onClose}>
      <AlertTitle>{failure.title}</AlertTitle>
      <AlertDescription>
        <ul className={cn("m-0 flex list-none flex-col gap-stack-xs p-0", scrolls && ["max-h-panel-xs overflow-y-auto", focusRing])} {...(scrolls ? { tabIndex: 0, "aria-label": failure.title } : {})}>
          {failure.items.map((item, i) => (
            <li key={item.name ?? i} className="wrap-anywhere">
              {item.name ? <span className="font-mono text-code">{item.name}: </span> : null}
              {unreachable ? t(($) => $.unreachable) : <span {...(failure.cause && failure.cause.code === undefined ? {} : { lang: "en" })}>{item.error}</span>}
            </li>
          ))}
        </ul>
        {failure.cause ? <ErrorReference error={failure.cause} /> : null}
      </AlertDescription>
    </Alert>
  );
}

const TIME_ZONE = new Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * "3 days ago", the date, year and zone in its tooltip; a dash without a time (Docker's zero time is
 * the year 1). A tooltip and a timer per row are slow in thousands of rows: `many` puts the absolute
 * time in the browser's own title instead.
 */
export function When({ ms, many = false }: { ms: number; many?: boolean }) {
  if (!(ms > 0)) return <>—</>;
  const now = Date.now();
  // A host whose clock is ahead: "now", never "in 5 s".
  if (!many) return <RelativeTime date={ms} timeZone={TIME_ZONE} {...(ms > now ? { now: ms } : {})} />;
  return (
    <span title={new Intl.DateTimeFormat(fmt().locale, { dateStyle: "medium", timeStyle: "long" }).format(ms)}>
      <RelativeTime date={ms} timeZone={TIME_ZONE} tooltip={false} now={Math.max(ms, now)} />
    </span>
  );
}

/**
 * A text on one line: when it is cut (or `children` say less than `text`), the whole text is in a
 * tooltip on hover and focus. A link inside takes the focus itself (`link`).
 */
export function FullText({ text, children = text, link = false, className }: { text: string; children?: ReactNode; link?: boolean; className?: string }) {
  const [cut, setCut] = useState(false);
  const measure = useCallback(
    (element: HTMLElement | null) => {
      if (!element) return undefined;
      const check = () => setCut([element, ...element.children].some((e) => e.scrollWidth > e.clientWidth));
      check();
      if (typeof ResizeObserver === "undefined") return undefined;
      const observer = new ResizeObserver(check);
      observer.observe(element);
      return () => observer.disconnect();
    },
    [text], // eslint-disable-line react-hooks/exhaustive-deps -- another text is measured again
  );
  const hidden = cut || (typeof children === "string" && children !== text);
  return (
    <Tooltip disabled={!hidden}>
      <TooltipTrigger render={<span ref={measure} className={cn("block min-w-0 truncate", hidden && !link && focusRing, className)} {...(hidden && !link ? { tabIndex: 0 } : {})} />}>
        {children}
      </TooltipTrigger>
      <TooltipContent className="wrap-anywhere">{text}</TooltipContent>
    </Tooltip>
  );
}
