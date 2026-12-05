// About and Keyboard shortcuts (Mightyconsole spec §3.4, §3.6).
import { Button } from "@/components/ui/button";
import { Code } from "@/components/ui/code";
import { CodeBlock } from "@/components/ui/code-block";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import * as api from "@/gen/api";
import type { AppInfo } from "@/gen/api";
import { ACTIONS, LOCAL_KEYS, displayKeys } from "../shortcuts";
import { InfoHint } from "@/components/ui/info-hint";
import { Trans, useTranslation } from "react-i18next";

export interface AboutDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  info: AppInfo | null;
  /** Correlation ids and messages of errors this session, newest first (at most 100). */
  diagnostics: readonly string[];
}

export function AboutDialog({ open, onOpenChange, info, diagnostics }: AboutDialogProps) {
  const { t } = useTranslation("dialogs");
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="lg">
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(($) => $.about.title)}</DialogTitle>
          <DialogDescription>{t(($) => $.about.lead)}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-stack-md">
          <DescriptionList divided>
            <DescriptionListItem>
              <DescriptionListTerm>{t(($) => $.about.version)}</DescriptionListTerm>
              <DescriptionListDetails>{info?.version ?? "…"}</DescriptionListDetails>
            </DescriptionListItem>
            <DescriptionListItem>
              <DescriptionListTerm>{t(($) => $.about.api)}</DescriptionListTerm>
              <DescriptionListDetails>
                {t(($) => $.about.apiLine, { api: api.API, version: api.API_VERSION, protocol: api.PROTOCOL })}
                <div>
                  <Code>{api.SCHEMA_HASH}</Code>
                </div>
              </DescriptionListDetails>
            </DescriptionListItem>
            <DescriptionListItem>
              <DescriptionListTerm>{t(($) => $.about.server)}</DescriptionListTerm>
              <DescriptionListDetails>
                {info ? t(($) => $.about.listening, { origin: info.publicOrigin, listen: info.listen, os: info.os }) : "…"}
                {info ? (
                  <div>
                    <Trans t={t} i18nKey={($) => $.about.certificate} values={{ fingerprint: info.certificateFingerprint }} components={{ code: <Code /> }} />
                  </div>
                ) : null}
              </DescriptionListDetails>
            </DescriptionListItem>
            <DescriptionListItem>
              <DescriptionListTerm>{t(($) => $.about.tools)}</DescriptionListTerm>
              <DescriptionListDetails>{info ? info.tools.map((tool) => `${tool.id} ${tool.version}`).join(", ") : "…"}</DescriptionListDetails>
            </DescriptionListItem>
            <DescriptionListItem>
              <DescriptionListTerm>{t(($) => $.about.licence)}</DescriptionListTerm>
              <DescriptionListDetails>
                <Trans t={t} i18nKey={($) => $.about.licenceLine} components={{ code: <Code /> }} />
              </DescriptionListDetails>
            </DescriptionListItem>
          </DescriptionList>
          <div>
            <h3 className="text-body-1-strong text-fg">{t(($) => $.about.diagnostics)}</h3>
            <p className="text-caption-1 text-fg-muted">
              {t(($) => $.about.diagnosticsLead)}{" "}
              <InfoHint label={t(($) => $.about.diagnosticsAboutLabel)}>{t(($) => $.about.diagnosticsAbout)}</InfoHint>
            </p>
            <CodeBlock code={diagnostics.length ? diagnostics.join("\n") : t(($) => $.about.noErrors)} language="text" aria-label={t(($) => $.about.diagnostics)} className="max-h-panel-sm" />
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button appearance="primary" />}>{t(($) => $.action.close, { ns: "common" })}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Keys({ binding }: { binding: string }) {
  return (
    <KbdGroup>
      {displayKeys(binding).map((k, i) => (
        <span key={i} className="contents">
          {i > 0 ? "+" : null}
          <Kbd>{k}</Kbd>
        </span>
      ))}
    </KbdGroup>
  );
}

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation("shell");
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="lg">
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(($) => $.action.shortcuts)}</DialogTitle>
          <DialogDescription>
            {t(($) => $.shortcuts.lead)} <InfoHint label={t(($) => $.shortcuts.hintLabel)}>{t(($) => $.shortcuts.hint)}</InfoHint>
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Table aria-label={t(($) => $.shortcuts.table)}>
            <TableHeader>
              <TableRow>
                <TableHead>{t(($) => $.shortcuts.action)}</TableHead>
                <TableHead>{t(($) => $.shortcuts.keys)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ACTIONS.filter((a) => a.keys.length > 0).map((a) => (
                <TableRow key={a.id}>
                  <TableCell wrap>{a.label}</TableCell>
                  <TableCell>
                    <span className="flex flex-wrap gap-inline-sm">
                      {a.keys.map((b) => (
                        <Keys key={b} binding={b} />
                      ))}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
              {LOCAL_KEYS.map((e) => (
                <TableRow key={e.id}>
                  <TableCell wrap>{e.label}</TableCell>
                  <TableCell>
                    <span className="flex flex-wrap gap-inline-sm">
                      {e.keys.map((b) => (
                        <Keys key={b} binding={b} />
                      ))}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button appearance="primary" />}>{t(($) => $.action.close, { ns: "common" })}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
