// Open in (DOC-33 §7, §8, mockup a-openin): the person's BI tool links as ordinary links in a new
// browser tab. Nothing is sent by the server. The statement goes into a link only when the server
// classified it Read, so a statement that writes (or carries a password) never reaches a URL.
import { useTranslation } from "react-i18next";
import { type BiValues, fillBiUrl, useBiTools } from "@/app/bi-tools";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { ToolbarButton } from "@/components/ui/toolbar";
import { ChevronDown, Open, Settings } from "@/lib/icons";

export function OpenInMenu({ values, disabled, onSettings }: { values: BiValues; disabled?: boolean; onSettings?: (() => void) | undefined }) {
  const { t } = useTranslation("db");
  const tools = useBiTools();
  const settings = onSettings ? (
    <DropdownMenuItem onClick={onSettings}>
      <Icon icon={Settings} /> {t(($) => $.openIn.settings)}
    </DropdownMenuItem>
  ) : null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<ToolbarButton render={<Button appearance="subtle" />} disabled={disabled ?? false} />}>
        <Icon icon={Open} /> {t(($) => $.openIn.button)} <Icon icon={ChevronDown} size="xs" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {/* The warning names the group the links are in, so a screen reader says it with them. */}
        <DropdownMenuGroup>
          <DropdownMenuLabel>{tools.length === 0 ? t(($) => $.openIn.none) : t(($) => $.openIn.note)}</DropdownMenuLabel>
          {tools.map((tool, i) => {
            const filled = fillBiUrl(tool.url, values);
            if (filled && "href" in filled) {
              return (
                <DropdownMenuItem key={i} render={<a href={filled.href} target="_blank" rel="noopener noreferrer" />} nativeButton={false}>
                  <Icon icon={Open} /> {tool.name}
                  <span className="ms-auto ps-inline-lg text-fg-muted">{new URL(filled.href).host}</span>
                </DropdownMenuItem>
              );
            }
            const why = !filled ? t(($) => $.openIn.badUrl) : "dots" in filled ? t(($) => $.openIn.dots) : filled.missing === "sql" ? t(($) => $.openIn.noSql) : filled.missing === "database" ? t(($) => $.openIn.noDatabase) : t(($) => $.openIn.noTable);
            return (
              <DropdownMenuItem key={i} disabled>
                <Icon icon={Open} /> {tool.name}
                <span className="ms-auto ps-inline-lg text-fg-muted">{why}</span>
              </DropdownMenuItem>
            );
          })}
          {tools.length === 0 ? settings : null}
        </DropdownMenuGroup>
        {tools.length > 0 && settings ? (
          <>
            <DropdownMenuSeparator />
            {settings}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
