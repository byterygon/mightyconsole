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
