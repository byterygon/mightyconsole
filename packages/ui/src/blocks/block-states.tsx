import { BlockFrame, BlockHeading, BlockShell, LONG_NAME, type BlockProps } from "@/blocks/block-shell";
import { Alert, AlertDescription } from "@/components/alert/alert";
import { Button } from "@/components/button/button";
import { Code } from "@/components/code/code";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/collapsible/collapsible";
import { EmptyState, EmptyStateActions, EmptyStateDescription, EmptyStateIcon, EmptyStateTitle } from "@/components/empty-state/empty-state";
import { Icon } from "@/components/icon/icon";
import { Database, PlugDisconnected } from "@/lib/icons";

export interface BlockStatesProps extends BlockProps {
  /** The server that did not answer. */
  server?: string | undefined;
  /** The system's own message, shown behind Details. */
  message?: string | undefined;
  onAdd?: (() => void) | undefined;
  onImport?: (() => void) | undefined;
  onRetry?: (() => void) | undefined;
}

/** What a region shows instead of its content (guidelines 4.10), two of them side by side: nothing added yet, and failed. */
export function BlockStates({ long = false, contained, className, server = long ? LONG_NAME : "db.shop.example", message = "connect ETIMEDOUT 10.0.0.5:5432", onAdd, onImport, onRetry }: BlockStatesProps) {
  return (
    <BlockFrame name="Empty and failed" contained={contained} className={className}>
      <BlockShell page="databases" tabs={["Databases", "Orders"]}>
        <BlockHeading className="sr-only">Databases</BlockHeading>
        <div className="grid min-h-0 flex-1 grid-cols-2 overflow-y-auto">
          <div className="flex min-w-0 items-center justify-center border-e border-border-subtle">
            <EmptyState>
              <div data-part="empty" className="flex flex-col items-center gap-stack-sm">
                <EmptyStateIcon>
                  <Icon icon={Database} />
                </EmptyStateIcon>
                <EmptyStateTitle>No databases added</EmptyStateTitle>
              </div>
              <EmptyStateActions>
                <Button appearance="primary" data-part="next-step" onClick={onAdd}>
                  Add database
                </Button>
                <Button appearance="secondary" data-part="next-step" onClick={onImport}>
                  Import list…
                </Button>
              </EmptyStateActions>
            </EmptyState>
          </div>
          <div className="flex min-w-0 items-center justify-center">
            <EmptyState>
              <EmptyStateIcon>
                <Icon icon={PlugDisconnected} />
              </EmptyStateIcon>
              <div data-part="failed" className="flex min-w-0 max-w-full flex-col items-center gap-stack-xs">
                <EmptyStateTitle className="max-w-full wrap-anywhere">Unable to reach {server}</EmptyStateTitle>
                <EmptyStateDescription>Check that the server is running.</EmptyStateDescription>
              </div>
              <EmptyStateActions>
                <Button appearance="secondary" onClick={onRetry}>
                  Try again
                </Button>
              </EmptyStateActions>
              <Collapsible defaultOpen className="w-full max-w-panel-sm">
                <CollapsibleTrigger>Details</CollapsibleTrigger>
                <CollapsiblePanel>
                  <Alert intent="danger" data-part="system-message" className="text-start">
                    <AlertDescription>
                      <Code variant="plain" className="wrap-anywhere">
                        {message}
                      </Code>
                    </AlertDescription>
                  </Alert>
                </CollapsiblePanel>
              </Collapsible>
            </EmptyState>
          </div>
        </div>
      </BlockShell>
    </BlockFrame>
  );
}
