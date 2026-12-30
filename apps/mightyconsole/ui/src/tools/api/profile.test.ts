import { expect, test } from "vitest";
import { environmentsOf, extraSchemesOf, withExtraSchemes, withTls } from "./profile";

test("what the form does not show is kept when it saves", () => {
  const logins = { own: { path: "/login" } };
  const more = { graphqlUrl: "https://a.example/graphql", subscriptionUrl: "wss://a.example/live", grpcUrl: "https://g.example" };
  const fields = {
    environments: [{ id: "dev", name: "dev", baseUrl: "https://a.example", base: "live", logins, ...more }],
    extraSchemes: [
      { type: "oauth2AuthorizationCode", name: "web" },
      { type: "digest", name: "d" },
    ],
  };
  expect(environmentsOf(fields)[0]).toEqual({ id: "dev", name: "dev", baseUrl: "https://a.example", base: "live", logins, ...more });
  const shown = extraSchemesOf(fields).map((x) => ({ ...x, name: "renamed" }));
  expect(withExtraSchemes(fields, shown)).toEqual([
    { type: "digest", name: "renamed" },
    { type: "oauth2AuthorizationCode", name: "web" },
  ]);
  expect(withExtraSchemes(fields, [])).toHaveLength(1);
  expect(withExtraSchemes({}, [])).toBeNull();
});

test("the hosts with TLS settings of their own outlive a change of the general ones", () => {
  const hosts = [{ host: "a.example", caPem: "x" }];
  expect(withTls({ hosts, caPem: "y" }, { caPem: "" })).toEqual({ hosts });
  expect(withTls({ hosts: [], caPem: "y" }, { caPem: "" })).toBeNull();
});
