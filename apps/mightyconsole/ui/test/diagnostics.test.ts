// About's diagnostics hold the time, the code, the correlation id and the server's message only
// (TSK-141): never the error's details, which carry what a target answered.
import { RpcError } from "@byterygon/ambidex";
import { describe, expect, it } from "vitest";
import { describeError, diagnosticLine, noter } from "@/app/messages";

describe("diagnostics", () => {
  it("keep the message and the correlation id, never the details", () => {
    const error = new RpcError("Unauthenticated", "the target rejected the credentials", {
      correlation_id: "c-123",
      details: { kind: "Auth", message: "rejected", remote: { code: "401", name: "details-only-SEED" }, system: "nats", retryable: false },
    });
    const line = diagnosticLine(describeError(error), new Date("2026-11-25T00:00:00Z"));
    expect(line).toBe("2026-11-25T00:00:00.000Z Unauthenticated c-123 the target rejected the credentials");
    expect(line).not.toContain("SEED");
  });

  it("leave out an error the server log cannot match", () => {
    expect(diagnosticLine(describeError(new Error("local")), new Date())).toBeNull();
  });
});

it("an error is recorded once however often a screen draws it, so recording it cannot draw for ever", () => {
  const lines: string[] = [];
  const note = noter((line) => lines.push(line));
  const refused = () => new RpcError("NotFound", "gone", { correlation_id: "c-1", details: { kind: "NotFound", message: "gone", system: "server", retryable: false } });
  const error = refused();
  expect(note(error).title).toBe(note(error).title);
  expect(lines).toHaveLength(1);
  note(refused());
  expect(lines).toHaveLength(2);
});
