// The payments API's GraphQL schema of the tests (the mockup's: api-protocols, section B).
export const SDL = `
type Query {
  "One account by its id"
  account(id: ID!): Account
  payments(first: Int, after: String): PaymentConnection!
  search(text: String!): [Found!]!
}
type Mutation { refund(payment: ID!, input: RefundInput): Payment! }
type Subscription { paymentChanged(account: ID!): Payment! }
"A customer's account."
type Account implements Node {
  id: ID!
  name: String!
  iban: String @deprecated(reason: "Use bankAccount.")
  payments(first: Int, after: String): PaymentConnection!
}
type PaymentConnection { nodes: [Payment!]! pageInfo: PageInfo! }
type PageInfo { hasNextPage: Boolean! endCursor: String }
type Payment implements Node {
  id: ID!
  status: PaymentStatus!
  "What was paid, with its currency"
  amount: Money!
  amountRefunded: Money
  account: Account!
}
interface Node { id: ID! }
union Found = Account | Payment
"An amount, such as 10.00 EUR"
scalar Money
enum PaymentStatus { PENDING AUTHORISED CAPTURED }
input RefundInput { amount: Money! reason: String = "asked" }
`;

/** A server's `api.schema.*` for the tests: `copies` in order, the last one current. */
export function schemaServer(copies: string[], { environment = "staging" as string | null, at = Date.now(), failed = undefined as string | undefined, partBytes = Infinity, misfits = [] as unknown[] } = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const state = { copies, environment, failed, at };
  const versions = () => ({
    ...(state.copies.length > 0 ? { current: state.copies.length } : {}),
    ...(state.copies.length > 0 && state.environment ? { environment: state.environment } : {}),
    versions: state.copies.map((_, n) => ({ version: n + 1, fetchedAt: at - 60_000, fetchedBy: "alice", source: state.environment ? "introspection" : "upload", methods: 12 })),
    ...(state.at ? { lastAttempt: { at: state.at, by: "alice", outcome: state.failed ? "failed" : "new", ...(state.failed ? { error: state.failed } : {}) } } : {}),
  });
  const on = <T>(name: string, answer: (input: Record<string, unknown>) => T) => async (input: Record<string, unknown>) => (calls.push([name, input]), answer(input));
  return {
    calls,
    state,
    schema: {
      versions: on("versions", versions),
      misfits: on("misfits", () => ({ version: state.copies.length, requests: misfits, more: false })),
      sync: on("sync", () => ({ outcome: state.failed ? "failed" : "unchanged", at: state.at, undescribed: [] })),
      upload: on("upload", () => ({ missing: [], sync: { outcome: "new", at: state.at } })),
      changes: on("changes", () => ({ changes: [], added: 0, removed: 0, changed: 0, breaking: 0, more: false })),
      get: on("get", ({ version, offset }) => {
        const sdl = state.copies[Number(version) - 1]!;
        const from = Number(offset ?? 0);
        const next = from + partBytes;
        return { version, services: [], types: [], more: false, sdl: sdl.slice(from, next), ...(next < sdl.length ? { next } : {}) };
      }),
    },
  };
}
