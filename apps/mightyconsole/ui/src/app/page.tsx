// The layout of a tool screen (TSK-91, DOC-21 §3.1 "Tab content", the layout rules of Open
// question 45): one surface per region. The tab is one layer; a header (title, a muted subtitle
// with the context, the actions on its row), a bar of filters in one row, then the content region
// that starts with a divider. Spacing comes from the token roles on the 4 px grid: the page gutter
// is inset-lg (24 / 16), header → bar → content stack-md (16 / 12). Tables sit directly on the
// layer (TSK-90's Table) with their first and last cells on the page gutter.
import { useTranslation } from "react-i18next";
import { type ComponentProps, type ReactNode, createContext, useContext } from "react";
import { Icon } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import { ChevronLeft, ChevronRight, Copy } from "@/lib/icons";
import type { LinkEvent, TabPlace } from "@/tools/types";
import { placeData, placeHandlers, usePlaceLinks } from "./place-link";

/** A tool screen: header, bar and region in a column that fills the tab. */
export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex min-h-0 flex-1 flex-col", className)}>{children}</div>;
}

export interface PageHeaderProps {
  /** The screen's title (subtitle-1). As text, it and the subtitle are cut with an ellipsis and whole in their tooltip. */
  title: ReactNode;
  /** Beside the title: a status badge, a copy button. */
  adornment?: ReactNode;
  /** One muted line of context: profile, namespace, count. */
  subtitle?: ReactNode;
  /** On the title row's end, the primary action last. */
  actions?: ReactNode;
  /** For a screen with many actions: they go under the title when they would leave it less than panel-xs. */
  wrapActions?: boolean;
  /** Below the subtitle: a row of facts (DescriptionList), for detail screens. */
  children?: ReactNode;
}

export function PageHeader({ title, adornment, subtitle, actions, wrapActions = false, children }: PageHeaderProps) {
  return (
    <header className="flex shrink-0 flex-col gap-stack-md px-inset-lg pt-inset-lg">
      <div className={cn("flex items-start gap-inline-xl", wrapActions && "flex-wrap justify-end gap-y-stack-sm")}>
        <div className={cn("flex min-w-0 flex-1 flex-col gap-stack-xs", wrapActions && "min-w-panel-xs")}>
          <h2 className="flex min-w-0 items-center gap-inline-md text-subtitle-1 text-fg">
            <span className="truncate" title={typeof title === "string" ? title : undefined}>{title}</span>
            {adornment}
          </h2>
          {subtitle ? (
            <p className="truncate text-body-1 text-fg-muted" title={typeof subtitle === "string" ? subtitle : undefined}>
              {subtitle}
            </p>
          ) : null}
        </div>
        {actions ? <div className={cn("flex items-center gap-inline-md", wrapActions ? "max-w-full flex-wrap justify-end" : "shrink-0")}>{actions}</div> : null}
      </div>
      {children}
    </header>
  );
}

/** The filters of a screen in one row, under the header. */
export function PageBar({ children, className, "aria-label": label }: { children: ReactNode; className?: string; "aria-label"?: string }) {
  return (
    <div role="group" aria-label={label} className={cn("flex shrink-0 flex-wrap items-center gap-inline-md px-inset-lg pt-stack-md", className)}>
      {children}
    </div>
  );
}

/** The content under the header and the bar: starts with a divider, fills the rest. */
export function PageRegion({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mt-stack-md flex min-h-0 flex-1 flex-col border-t border-border-subtle", className)}>{children}</div>;
}

/** Under a table: the range, paging, a note. */
export function PageFooter({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 items-center gap-inline-md border-t border-border-subtle px-inset-lg py-stack-sm text-caption-1 text-fg-muted">{children}</div>;
}

/** A Table's classes that put its first and last cells on the page gutter. */
/** A filter chip, as the mockup's .chip: 24 px, a pill, caption-1; checked, the accent's subtle wash and the strong weight. Put on a small outline ToggleButton. */
export const chipClass = "gap-inline-xs rounded-full text-caption-1 data-pressed:border-transparent data-pressed:bg-accent-subtle data-pressed:text-accent-subtle-fg data-pressed:text-caption-1-strong data-pressed:hover:bg-accent-subtle";

export const gutterTable = "[&_th:first-child]:ps-inset-lg [&_td:first-child]:ps-inset-lg [&_th:last-child]:pe-inset-lg [&_td:last-child]:pe-inset-lg";

/** A short notice (the shell provides the toast; outside it, nothing is shown). */
export interface Notice {
  title: string;
  description?: ReactNode;
  type: "success" | "warning";
  /** One button under the text (Open workflow); the toast then stays longer. */
  action?: { label: string; onClick(): void };
}
export const NoticeContext = createContext<(notice: Notice) => void>(() => {});

/**
 * Copies a value and says so (DOC-21 Open question 45 (j)): a subtle icon button with a tooltip; a
 * toast names what was copied; a refused clipboard says so. `labelled` makes it a button with its
 * words ("Copy the subject") for a place where the copy is the way out (a refusal's last resort).
 */
export function CopyButton({ value, what, className, labelled, secret = false }: { value: string; what: string; className?: string; labelled?: boolean; /** The value may be a secret: the toast does not repeat it. */ secret?: boolean }) {
  const notify = useContext(NoticeContext);
  const { t } = useTranslation("shell");
  // `what` is the caller's noun ("the workflow id"); each area words its own.
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      notify({ title: t(($) => $.copy.copied, { what }), ...(secret ? {} : { description: value.length > 64 ? `${value.slice(0, 61)}…` : value }), type: "success" });
    } catch {
      notify({ title: t(($) => $.copy.failed, { what }), description: t(($) => $.copy.failedDetail), type: "warning" });
    }
  };
  if (labelled)
    return (
      <Button appearance="outline" {...(className ? { className } : {})} onClick={(e) => (e.stopPropagation(), void copy())}>
        <Icon icon={Copy} /> {t(($) => $.copy.label, { what })}
      </Button>
    );
  return (
    <Tooltip>
      <TooltipTrigger render={<IconButton size="small" appearance="subtle" aria-label={t(($) => $.copy.label, { what })} {...(className ? { className } : {})} onClick={(e) => (e.stopPropagation(), void copy())} />}>
        <Icon icon={Copy} />
      </TooltipTrigger>
      <TooltipContent>{t(($) => $.copy.label, { what })}</TooltipContent>
    </Tooltip>
  );
}

const linkLook = "max-w-full cursor-pointer truncate rounded-sm text-start text-body-1 text-fg-link hover:underline";

/**
 * A link-styled button for table cells and lists: the link colour, no padding, an underline on
 * hover, the focus ring. With `place` it is a link to that place (DOC-21 §3.2.1, Open question
 * 68 (l)): a real `<a href>` marked `data-place`, opened where openIntent says, with the tab's
 * place menu on a right-click; outside the shell (a screen rendered on its own) `onOpen` stands in.
 * With only `onOpen` it is a button that opens something that is not a place.
 */
export function LinkButton({ className, type = "button", onOpen, onClick, onAuxClick, onMouseDown, place, ...props }: ComponentProps<"button"> & { onOpen?: (event: LinkEvent) => void; place?: TabPlace }) {
  const links = usePlaceLinks();
  if (place && links) {
    const { children, title, id, style, ...rest } = props;
    const aria = Object.fromEntries(Object.entries(rest).filter(([k]) => k.startsWith("aria-") || k.startsWith("data-")));
    return (
      <a href={links.href(place)} data-place={placeData(place)} className={cn(linkLook, "inline-block align-bottom no-underline", focusRing, className)} title={title} id={id} style={style} {...aria} {...placeHandlers(links, place)}>
        {children}
      </a>
    );
  }
  return (
    <button
      type={type}
      className={cn(linkLook, focusRing, className)}
      onClick={(e) => {
        onClick?.(e);
        if (onOpen && !e.defaultPrevented) onOpen(e);
      }}
      onAuxClick={(e) => {
        onAuxClick?.(e);
        if (onOpen && e.button === 1) {
          e.preventDefault();
          onOpen(e);
        }
      }}
      onMouseDown={(e) => {
        onMouseDown?.(e);
        // The middle button would start the browser's autoscroll.
        if (onOpen && e.button === 1) e.preventDefault();
      }}
      {...props}
    />
  );
}

/** The click and middle-click handlers of an element that is a link to a place (a table row's name). */
export function linkHandlers(open: (event: LinkEvent) => void): Pick<ComponentProps<"button">, "onClick" | "onAuxClick" | "onMouseDown"> {
  return {
    onClick: (e) => open(e),
    onAuxClick: (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      open(e);
    },
    onMouseDown: (e) => {
      if (e.button === 1) e.preventDefault();
    },
  };
}

export interface PagerProps {
  /** "1–50 of 1,284". */
  range: ReactNode;
  page: number;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev(): void;
  onNext(): void;
  /** Back to page 1; the button shows only when given. */
  onFirst?: (() => void) | undefined;
  busy?: boolean;
}

/**
 * Previous and Next with the range (Open question 45 (i)): token APIs (Temporal) and offset APIs
 * alike; no jump to page n, which a token API cannot do.
 */
export function Pager({ range, page, hasPrev, hasNext, onPrev, onNext, onFirst, busy = false }: PagerProps) {
  const { t } = useTranslation("shell");
  return (
    <>
      <span className="text-fg">{range}</span>
      <span className="flex-1" />
      <span>{t(($) => $.pager.page, { page })}</span>
      {onFirst ? (
        <Button size="small" appearance="subtle" disabled={!hasPrev || busy} onClick={onFirst}>
          {t(($) => $.pager.first)}
        </Button>
      ) : null}
      <IconButton size="small" appearance="subtle" aria-label={t(($) => $.pager.previous)} disabled={!hasPrev || busy} onClick={onPrev}>
        <Icon icon={ChevronLeft} />
      </IconButton>
      <IconButton size="small" appearance="subtle" aria-label={t(($) => $.pager.next)} disabled={!hasNext || busy} onClick={onNext}>
        <Icon icon={ChevronRight} />
      </IconButton>
    </>
  );
}
