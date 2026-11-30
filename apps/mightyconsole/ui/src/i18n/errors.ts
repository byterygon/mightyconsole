// An error's headline in the UI's language (DOC-26 §3.7, OQ 4): from the ToolError kind when there
// is one, else from the Ambidex code. The server's own message stays English, under the headline.
// A kind or code this build does not know reads as the generic headline (§3.10), so a raw key is
// never shown; the keys are literal, so the extractor sees every one of them.
import type { TFunction } from "i18next";

export function errorHeadline(t: TFunction<"errors">, error: { code?: string | undefined; kind?: string | undefined }): string {
  switch (error.kind) {
    case "Connect":
      return t(($) => $.kind.connect);
    case "Auth":
      return t(($) => $.kind.auth);
    case "Tls":
      return t(($) => $.kind.tls);
    case "HostKey":
      return t(($) => $.kind.hostKey);
    case "Forbidden":
      return t(($) => $.kind.forbidden);
    case "NotFound":
      return t(($) => $.kind.notFound);
    case "Conflict":
      return t(($) => $.kind.conflict);
    case "Invalid":
      return t(($) => $.kind.invalid);
    case "Remote":
      return t(($) => $.kind.remote);
  }
  switch (error.code) {
    case "Cancelled":
      return t(($) => $.code.cancelled);
    case "DeadlineExceeded":
      return t(($) => $.code.deadlineExceeded);
    case "Unauthenticated":
      return t(($) => $.code.unauthenticated);
    case "PermissionDenied":
      return t(($) => $.code.permissionDenied);
    case "ApprovalRequired":
      return t(($) => $.code.approvalRequired);
    case "InvalidArgument":
      return t(($) => $.code.invalidArgument);
    case "NotFound":
      return t(($) => $.code.notFound);
    case "FailedPrecondition":
      return t(($) => $.code.failedPrecondition);
    case "ResourceExhausted":
      return t(($) => $.code.resourceExhausted);
    case "Unavailable":
      return t(($) => $.code.unavailable);
    case "Unimplemented":
      return t(($) => $.code.unimplemented);
    case "VersionMismatch":
      return t(($) => $.code.versionMismatch);
    case "Internal":
      return t(($) => $.code.internal);
  }
  return t(($) => $.kind.other);
}
