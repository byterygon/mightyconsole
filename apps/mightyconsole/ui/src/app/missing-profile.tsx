// The missing-profile page (DOC-21 §3.7, TSK-105): a link names a profile this browser lacks.
// Profiles live in each browser, so the page says so and offers the three ways on: create the
// profile with that name, import profiles, or open the place with another profile of the tool.
// Nothing connects until the person chooses.
import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import { Gated, type Refusal } from "@/app/access-ui";
import { Button } from "@/components/ui/button";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState, EmptyStateActions, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Add, ArrowImport, PlugDisconnected, Server } from "@/lib/icons";

export interface MissingProfilePageProps {
  /** The tool's label: "Temporal". */
  toolLabel: string;
  profileName: string;
  /** The place below the profile: "orders › Workflows › order-77120 › History". */
  where: string;
  /** The tool's profiles in this browser, to open the place with one of them. */
  others: readonly { id: string; name: string }[];
  onCreate: () => void;
  onImport: () => void;
  /** Why the person cannot create or import a profile (TSK-173): the buttons stay, off, and say why. */
  createRefusal?: Refusal | null;
  importRefusal?: Refusal | null;
  onOpenWith: (profileId: string) => void;
  /** The navigation row above the page. */
  nav: ReactNode;
}

export function MissingProfilePage({ toolLabel, profileName, where, others, onCreate, onImport, createRefusal = null, importRefusal = null, onOpenWith, nav }: MissingProfilePageProps) {
  const { t } = useTranslation("shell");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {nav}
      <EmptyState className="m-auto max-w-panel-xl">
        <EmptyStateIcon className="size-auto bg-transparent text-fg-subtle [&_svg]:size-inset-xl!">
          <Icon icon={PlugDisconnected} />
        </EmptyStateIcon>
        <EmptyStateTitle render={<h2 />} className="text-subtitle-1">
          {/^[AEIOU]/.test(toolLabel) ? t(($) => $.missing.titleAn, { tool: toolLabel, profile: profileName }) : t(($) => $.missing.title, { tool: toolLabel, profile: profileName })}
        </EmptyStateTitle>
        <EmptyStateDescription className="max-w-panel-lg">{t(($) => $.missing.detail)}</EmptyStateDescription>
        <EmptyStateActions>
          <Gated refusal={createRefusal}>
            <Button appearance="primary" onClick={onCreate}>
              <Icon icon={Add} /> {t(($) => $.missing.create, { profile: profileName })}
            </Button>
          </Gated>
          <Gated refusal={importRefusal}>
            <Button appearance="secondary" onClick={onImport}>
              <Icon icon={ArrowImport} /> {t(($) => $.missing.import)}
            </Button>
          </Gated>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button appearance="subtle" disabled={others.length === 0} />}>{t(($) => $.missing.openWith)}</DropdownMenuTrigger>
            <DropdownMenuContent aria-label={t(($) => $.missing.profiles, { tool: toolLabel })}>
              {others.map((p) => (
                <DropdownMenuItem key={p.id} onClick={() => onOpenWith(p.id)}>
                  <Icon icon={Server} />
                  <span className="truncate">{p.name}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </EmptyStateActions>
        <DescriptionList layout="aligned" className="mt-stack-lg text-start">
          <DescriptionListItem>
            <DescriptionListTerm>{t(($) => $.confirm.tool)}</DescriptionListTerm>
            <DescriptionListDetails>{toolLabel}</DescriptionListDetails>
          </DescriptionListItem>
          <DescriptionListItem>
            <DescriptionListTerm>{t(($) => $.confirm.profile)}</DescriptionListTerm>
            <DescriptionListDetails className="font-mono">{profileName}</DescriptionListDetails>
          </DescriptionListItem>
          {where ? (
            <DescriptionListItem>
              <DescriptionListTerm>{t(($) => $.myAccess.where)}</DescriptionListTerm>
              <DescriptionListDetails className="font-mono">{where}</DescriptionListDetails>
            </DescriptionListItem>
          ) : null}
        </DescriptionList>
      </EmptyState>
    </div>
  );
}
