// The page header every tool shares: a cut title or subtitle is whole in its tooltip (TSK-366).
import { expect, test } from "vitest";
import { PageHeader } from "@/app/page";
import { render } from "./support/render";

test("a text title and subtitle are whole in their tooltips; elements bring their own", () => {
  const text = render(<PageHeader title="orders-eu-west-1-production" subtitle="lab · 1 replica" />).container;
  expect(text.querySelector("h2 > span")!.getAttribute("title")).toBe("orders-eu-west-1-production");
  expect(text.querySelector("p")!.getAttribute("title")).toBe("lab · 1 replica");
  const elements = render(<PageHeader title={<b>ORDERS</b>} subtitle={<i>lab</i>} />).container;
  expect(elements.querySelector("h2 > span")!.hasAttribute("title")).toBe(false);
  expect(elements.querySelector("p")!.hasAttribute("title")).toBe(false);
});
