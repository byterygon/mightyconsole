// Rules that are hard to picture from words, drawn right and wrong with the real components. Each
// pair hangs on a sentence of docs/design/guidelines.md (`quote`): a test fails when it is gone.
// Every right side keeps all the rules that apply to it; the wrong side breaks that one alone.
import type { ReactNode } from "react";
import { LONG_NAME } from "@/blocks/block-shell";
import { Badge } from "@/components/badge/badge";
import { Button } from "@/components/button/button";
import { Card, CardContent } from "@/components/card/card";
import { Checkbox } from "@/components/checkbox/checkbox";
import { Icon } from "@/components/icon/icon";
import { Switch } from "@/components/switch/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/table/table";
import { cn } from "@/lib/cn";
import { ErrorCircle, Flash } from "@/lib/icons";

export interface DrawnRule {
  /** The section it belongs to. */
  readonly rule: string;
  readonly title: string;
  /** The components whose pages show it. */
  readonly components: readonly string[];
  /** The words of the guidelines it draws. */
  readonly quote: string;
  readonly good: { readonly picture: ReactNode; readonly why: string };
  readonly bad: { readonly picture: ReactNode; readonly why: string };
}

type Look = "primary" | "secondary";
const formFooter = (test: Look, cancel: Look, save: Look) => (
  <div className="flex items-center gap-inline-md border-t border-border-muted pt-inset-sm">
    <Button appearance={test}>Test connection</Button>
    <Button appearance={cancel} className="ms-auto">
      Cancel
    </Button>
    <Button appearance={save}>Save</Button>
  </div>
);

const statusTable = (team: (name: string, tone: "success" | "warning") => ReactNode) => (
  <Table aria-label="Services">
    <TableHeader>
      <TableRow>
        <TableHead>Name</TableHead>
        <TableHead>Team</TableHead>
        <TableHead>Status</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      <TableRow>
        <TableCell>payments-api</TableCell>
        <TableCell>{team("Billing", "success")}</TableCell>
        <TableCell>
          <Badge variant="danger">Failed</Badge>
        </TableCell>
      </TableRow>
      <TableRow>
        <TableCell>orders-api</TableCell>
        <TableCell>{team("Shop", "warning")}</TableCell>
        <TableCell>
          <Badge variant="success">Running</Badge>
        </TableCell>
      </TableRow>
    </TableBody>
  </Table>
);

const fact = (label: string, value: string) => (
  <Card className="flex-1">
    <CardContent className="flex flex-col gap-stack-xs">
      <span className="text-caption-1 text-fg-muted">{label}</span>
      <span className="text-subtitle-1 tabular-nums">{value}</span>
    </CardContent>
  </Card>
);
const facts = (
  <div className="flex gap-gap-md">
    {fact("Storage", "12 GB")}
    {fact("Memory", "612 MB")}
  </div>
);

const setting = (control: ReactNode) => (
  <Card>
    <CardContent className="flex items-center gap-inline-lg">
      <Icon icon={Flash} size="lg" tone="muted" />
      <span className="flex-1">Sound on failure</span>
      {control}
    </CardContent>
  </Card>
);

const nameTable = (wrap: boolean) => (
  <Table aria-label="Streams" className="table-fixed">
    <TableHeader>
      <TableRow>
        <TableHead>Name</TableHead>
        <TableHead align="end" className="w-24">Messages</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      <TableRow>
        <TableCell wrap={wrap} title={LONG_NAME}>
          {LONG_NAME}
        </TableCell>
        <TableCell align="end">12,840</TableCell>
      </TableRow>
      <TableRow>
        <TableCell>search-index</TableCell>
        <TableCell align="end">2,655</TableCell>
      </TableRow>
    </TableBody>
  </Table>
);

/** A box that looks like an input with a value; nothing in a drawing can be typed into. */
const input = (value: string, invalid = false) => <span className={cn("flex h-control-md items-center rounded-md border bg-surface px-control-x", invalid ? "border-danger" : "border-border")}>{value}</span>;

const question = (title: string, body: string, cancel: string, action: string) => (
  <div className="flex w-full max-w-panel-md flex-col self-center overflow-hidden rounded-lg border border-border bg-surface shadow-dialog">
    <span className="border-b border-border-muted px-inset-md py-inset-sm text-body-1-strong">{title}</span>
    <div className="flex flex-col gap-stack-sm px-inset-md py-inset-sm">
      <span>{body}</span>
      <span>Type the name to confirm</span>
      {input("ORDERS")}
    </div>
    <div className="flex justify-end gap-inline-md border-t border-border-muted bg-canvas px-inset-md py-inset-sm">
      <Button appearance="secondary">{cancel}</Button>
      <Button appearance="danger">{action}</Button>
    </div>
  </div>
);

const nothing = (title: string, action?: string) => (
  <div className="flex flex-col items-center gap-stack-sm">
    <span className="text-body-1-strong">{title}</span>
    {action ? <Button appearance="secondary">{action}</Button> : null}
  </div>
);

const serverError = (message: string) => (
  <div className="flex flex-col gap-stack-xs">
    <span>Server</span>
    {input("nats://10.0.0.5:4222", true)}
    <span className="flex items-start gap-inline-xs text-caption-1 text-danger-fg">
      <Icon icon={ErrorCircle} filled />
      {message}
    </span>
  </div>
);

export const DRAWN_RULES: readonly DrawnRule[] = [
  {
    rule: "1",
    title: "One main button",
    components: ["button", "dialog", "sheet"],
    quote: "One accent button per page, dialog or sheet.",
    good: { picture: formFooter("secondary", "secondary", "primary"), why: "The eye lands on Save" },
    bad: { picture: formFooter("primary", "primary", "primary"), why: "Three buttons ask for the same attention" },
  },
  {
    rule: "2.1",
    title: "Colour has a meaning",
    components: ["badge"],
    quote: "Colour has a meaning or it is grey.",
    good: { picture: statusTable((name) => name), why: "Only the status has a colour" },
    bad: { picture: statusTable((name, tone) => <Badge variant={tone}>{name}</Badge>), why: "A team is not a status, so its colour says nothing" },
  },
  {
    rule: "2.2",
    title: "No card inside a card",
    components: ["card", "settings-card"],
    quote: "Cards sit on the canvas or on a pane, never inside another card.",
    good: { picture: facts, why: "Two cards, side by side" },
    bad: {
      picture: (
        <Card>
          <CardContent className="flex flex-col gap-stack-sm">
            <span className="text-caption-1 text-fg-muted">Usage</span>
            {facts}
          </CardContent>
        </Card>
      ),
      why: "A frame around frames adds nothing",
    },
  },
  {
    rule: "4.12",
    title: "Switch or checkbox",
    components: ["switch", "checkbox"],
    quote: "Yes or no, applied at once",
    good: { picture: setting(<Switch defaultChecked aria-label="Sound on failure" />), why: "The change applies at once, so it is a switch" },
    bad: { picture: setting(<Checkbox defaultChecked aria-label="Sound on failure" />), why: "A checkbox waits for a Save button, and there is none" },
  },
  {
    rule: "4.3",
    title: "Long names in a table",
    components: ["table"],
    quote: "A cell truncates with an ellipsis and a tooltip.",
    good: { picture: nameTable(false), why: "Every row keeps its height" },
    bad: { picture: nameTable(true), why: "One name pushes every row below it" },
  },
  {
    rule: "4.8",
    title: "A button says what it does",
    components: ["alert-dialog", "dialog", "button"],
    quote: "Buttons name the action",
    good: { picture: question("Delete stream ORDERS?", "Its 1,204 messages are deleted. This cannot be undone.", "Cancel", "Delete stream"), why: "The button alone tells what happens" },
    bad: { picture: question("Are you sure?", "Do you want to continue?", "No", "Yes"), why: "Nobody knows what Yes deletes" },
  },
  {
    rule: "4.10",
    title: "Nothing found",
    components: ["empty-state", "search-input"],
    quote: "Clear filters",
    good: { picture: nothing("No streams match ordrs", "Clear filters"), why: "Says why it is empty, and the way back" },
    bad: { picture: nothing("Nothing to show"), why: "Looks broken, with no next step" },
  },
  {
    rule: "5",
    title: "Errors help",
    components: ["field", "input", "alert"],
    quote: "Errors: what happened, then what to do,",
    good: { picture: serverError("Unable to reach nats://10.0.0.5:4222. Check that the server is running."), why: "The real address, and the next step" },
    bad: { picture: serverError("Something went wrong"), why: "Nothing to act on" },
  },
];
