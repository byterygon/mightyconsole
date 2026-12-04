// A render error inside shows its message and Try again in place of what failed, instead of
// unmounting the whole app to a white screen (TSK-205, feedback 14). The message is what the next
// person to see it reports, so it is shown as thrown.
import { Component, type ReactNode } from "react";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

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
      <Alert intent="danger">
        <AlertTitle>{this.props.what} stopped with an error</AlertTitle>
        <AlertDescription>
          <code className="block font-mono wrap-break-word">{error.message || error.name}</code>
          <span>The rest of Mightyconsole keeps working. Try again, or report this message.</span>
        </AlertDescription>
        <AlertActions>
          <Button appearance="primary" size="small" onClick={() => this.setState({ error: null })}>
            Try again
          </Button>
        </AlertActions>
      </Alert>
    );
  }
}
