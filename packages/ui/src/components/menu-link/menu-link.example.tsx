import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/dropdown-menu/dropdown-menu";
import { MenuLink } from "@/components/menu-link/menu-link";

/** The smallest useful MenuLink: a link that opens two actions. */
export function MenuLinkMinimal() {
  return (
    <MenuLink label="Import or export">
      <DropdownMenuItem>Import profiles…</DropdownMenuItem>
      <DropdownMenuItem>Export profiles…</DropdownMenuItem>
    </MenuLink>
  );
}

/** Under a list of connections, beside the count: the rare actions behind a link, then the stress content. */
export function MenuLinkRealistic() {
  return (
    <div className="flex w-full max-w-reading flex-col gap-stack-lg">
      <div className="flex items-center justify-between gap-inline-md text-body-1 text-fg-muted">
        <span>12 connections</span>
        <MenuLink label="Import or export" align="end">
          <DropdownMenuItem>Import profiles…</DropdownMenuItem>
          <DropdownMenuItem>Export profiles…</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem>Copy as JSON</DropdownMenuItem>
        </MenuLink>
      </div>
      <MenuLinkStress />
    </div>
  );
}

/** Stress content (guidelines §6): an 80-character label with no spaces in a narrow place, Vietnamese, disabled. */
export function MenuLinkStress() {
  return (
    <div className="flex flex-col items-start gap-stack-sm">
      <div className="flex w-panel-xs min-w-0">
        <MenuLink label="orders-eu-west-1-production-replica-reader-pool-primary-connection-actions-menu">
          <DropdownMenuItem>Open</DropdownMenuItem>
        </MenuLink>
      </div>
      <MenuLink label="Nhập hoặc xuất hồ sơ kết nối">
        <DropdownMenuItem>Nhập hồ sơ…</DropdownMenuItem>
        <DropdownMenuItem>Xuất hồ sơ…</DropdownMenuItem>
      </MenuLink>
      <MenuLink label="Import or export" disabled>
        <DropdownMenuItem>Import profiles…</DropdownMenuItem>
      </MenuLink>
    </div>
  );
}
