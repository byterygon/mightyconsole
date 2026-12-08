import { describe, expect, it } from "vitest";
import { toolLabel } from "./tool-label";

const t = ((f: (s: unknown) => string) => f({ kind: { sshHost: "SSH host", proxy: "Proxy" } })) as never;

describe("toolLabel", () => {
  it("names every tool by its registry label, not its id", () => {
    expect(toolLabel(t, "nats")).toBe("NATS");
    expect(toolLabel(t, "k8s")).toBe("Kubernetes");
    expect(toolLabel(t, "docker")).toBe("Docker");
  });
  it("keeps the id of an unknown tool", () => expect(toolLabel(t, "future")).toBe("future"));
});
