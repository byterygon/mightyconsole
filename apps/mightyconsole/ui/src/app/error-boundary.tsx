// A render error inside shows its message and Try again in place of what failed, instead of
// unmounting the whole app to a white screen (TSK-205, feedback 14): around the app, and around
// Settings → Network so a crash there leaves the rest of the app working. The message is what the next
// person to see it reports, so it is shown as thrown.
import { Component, type ReactNode } from "react";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { i18n } from "@/i18n/i18n";

export interface ErrorBoundaryProps {
  /** What failed, for the title: "The network map". */
  what: string;
  children: ReactNode;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <Alert intent="danger" className="m-inset-md">
        <AlertTitle>{i18n.t(($) => $.crashed.title, { ns: "common", what: this.props.what })}</AlertTitle>
        <AlertDescription>
          <code lang="en" className="block font-mono wrap-break-word">{error.message || error.name}</code>
          <span>{i18n.t(($) => $.crashed.advice, { ns: "common" })}</span>
        </AlertDescription>
        <AlertActions>
          <Button appearance="primary" size="small" onClick={() => this.setState({ error: null })}>
            {i18n.t(($) => $.action.retry, { ns: "common" })}
          </Button>
        </AlertActions>
      </Alert>
    );
  }
}
