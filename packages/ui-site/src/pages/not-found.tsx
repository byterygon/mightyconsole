import { Button } from "@/components/button/button";
import { Icon } from "@/components/icon/icon";
import { QuestionCircle } from "@/lib/icons";
import type { ReactNode } from "react";
import { Page } from "../parts.tsx";
import { useSite } from "../site.ts";

export function NotFoundPage({ path, side, title = `No page at ${path.slice(1)}`, help = "The name may have changed. Search finds it by what it does.", back = ["/components", "All components"] }: { path: string; side?: ReactNode; title?: string; help?: string; back?: readonly [string, string] }) {
  const { openSearch } = useSite();
  return (
    <Page side={side} wide>
      <div className="s-none">
        <Icon icon={QuestionCircle} size="xl" tone="subtle" />
        <h1 className="s-h2">{title}</h1>
        <span className="s-mute">{help}</span>
        <div className="flex gap-inline-md">
          <Button appearance="secondary" onClick={openSearch}>
            Search
          </Button>
          <Button appearance="subtle" nativeButton={false} render={<a href={`#${back[0]}`}>{back[1]}</a>} />
        </div>
      </div>
    </Page>
  );
}
