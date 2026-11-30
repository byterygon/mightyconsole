// A connection's state in words (the status bar, the sidebar's screen-reader text).
import type { TFunction } from "i18next";
import type { ConnState } from "./store";

/** A connection's state, as the status bar names it. */
export function connStatusText(t: TFunction<"shell">, status: ConnState["status"]): string {
  switch (status) {
    case "connected":
      return t(($) => $.status.conn.connected);
    case "connecting":
      return t(($) => $.status.conn.connecting);
    case "reconnecting":
      return t(($) => $.status.conn.reconnecting);
    case "failed":
      return t(($) => $.status.conn.failed);
    case "disconnected":
      return t(($) => $.status.conn.disconnected);
  }
}
