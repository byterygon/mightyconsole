import type { Derived } from "../engine.ts";
import type { EditInfo, Moment, Session } from "../state/session.ts";
import type { ThemeDoc } from "../state/theme-edit.ts";

/** What every panel that edits the theme gets. */
export interface EditProps {
  readonly session: Session;
  readonly derived: Derived;
  /** Makes one step: the theme (and the typed colour), what to call it, and a key when steps may merge. */
  readonly onEdit: (theme: ThemeDoc, what: string, options?: Pick<EditInfo, "key"> & Partial<Pick<Moment, "typed">>) => void;
  readonly onReset: () => void;
}
