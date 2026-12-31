// What a request's page asks of its GraphQL document: which operation a send runs, where it goes and
// whether this person may send it (DOC-41 §5.2). The document is read in the page, so until its reader is
// there nothing is sent; when it cannot be loaded every send counts as a write.
import { useMemo } from "react";
import type { ApiItemDraft } from "@/gen/api";
import type { Operation } from "./graphql";
import { type NeedsWrite, addressOf, chosen, needsWrite } from "./graphql-operation";
import { useGraphql } from "./graphql-schema";
import type { Environment } from "./profile";

type Sent = Pick<ApiItemDraft, "body" | "method">;

export interface GraphqlRequest {
  /** The draft is a GraphQL request. */
  on: boolean;
  /** Its reader is still loading. */
  waits: boolean;
  /** The operation a send of the draft runs, when that is clear. */
  operation: Operation | null;
  /** The address its editors set for it; undefined when it is the request's own path. */
  address: string | undefined;
  /** A subscription goes over a WebSocket, unless its own address is one of server-sent events. */
  socket: boolean;
  /** Why the draft needs the right to write, or null. */
  needs: NeedsWrite | null;
  /** The same of any other request; undefined when that is not GraphQL. */
  needsOf(what: Sent): NeedsWrite | null | undefined;
}

export function useGraphqlRequest(draft: Sent | null, env: Environment | undefined): GraphqlRequest {
  const given = draft?.body?.graphql;
  const on = given != null;
  const { module, failed } = useGraphql(on);
  const query = given?.query;
  const read = useMemo(() => (module && query !== undefined ? module.read(query) : null), [module, query]);
  const needsOf = (what: Sent) => {
    const of = what.body?.graphql;
    if (!of) return undefined;
    const its = of.query === query ? read : module?.read(of.query);
    return its ? needsWrite(its, of, env, what.method ?? "POST") : "unread";
  };
  const operation = read && given ? chosen(read, given.operationName) : null;
  return { on, waits: on && !module && !failed, operation, address: on ? addressOf(env, operation) : undefined, socket: operation?.kind === "subscription" && !/^http/i.test(env?.subscriptionUrl ?? ""), needs: draft ? (needsOf(draft) ?? null) : null, needsOf };
}
