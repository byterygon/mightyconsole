// The pane's New button for a tool that makes things inside a connection (mockup t-new): a request,
// a folder, a connection, an import, in one menu. The things go into the connection the menu names.
import { Fragment } from "react";
import { type Refusal, deniedItem } from "@/app/access-ui";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Add } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import type { ToolModule } from "@/tools/types";
import { toolIcon } from "@/tools/registry";
import { useTranslation } from "react-i18next";
import { bindingOf } from "../shortcuts";
import type { ConnectionListProps } from "./ConnectionList";
import { useResourceActions } from "./ResourceActionDialog";

export function NewMenu({ tool, target, onAdd, addRefusal, ...props }: { tool: ToolModule; /** The connected profile the things go into; without one only a connection can be added. */ target: { profile: ProfileRecord; connId: string } | null; onAdd: () => void; addRefusal: Refusal | null } & Pick<ConnectionListProps, "onUpdateProfile" | "onOpenResource">) {
  const { t } = useTranslation("shell");
  const { pick, asked } = useResourceActions(props);
  const items = target ? (tool.newMenu?.items(target) ?? []) : [];
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<IconButton aria-label={t(($) => $.sidebar.new)} />}>
          <Icon icon={Add} />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" aria-label={t(($) => $.sidebar.new)}>
          {target && items.length > 0 ? (
            <>
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t(($) => $.sidebar.newIn, { name: target.profile.name })}</DropdownMenuLabel>
                {items.map((item) => (
                  <Fragment key={item.label}>
                    {item.separator ? <DropdownMenuSeparator /> : null}
                    <DropdownMenuItem onClick={() => pick(target.profile.id, item)}>
                      {item.icon ? <Icon icon={item.icon} /> : null} {item.label}
                    </DropdownMenuItem>
                  </Fragment>
                ))}
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
            </>
          ) : null}
          <DropdownMenuItem onClick={onAdd} {...deniedItem(addRefusal)}>
            <Icon icon={toolIcon(tool)} /> {tool.newMenu?.connection} <DropdownMenuShortcut>{bindingOf("addConnection")}</DropdownMenuShortcut>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {asked}
    </>
  );
}
