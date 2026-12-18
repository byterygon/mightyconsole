import { useRef } from "react";
import { Button } from "@/components/button/button";
import { FirstUseHint } from "@/components/first-use-hint/first-use-hint";

/** The smallest useful FirstUseHint: one sentence pointing at a button. */
export function FirstUseHintMinimal() {
  const target = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex min-h-panel-xs items-start">
      <Button ref={target} appearance="secondary">
        Reset consumer…
      </Button>
      <FirstUseHint id="example.minimal.reset-moved" anchor={target}>
        Reset moved here from the consumer's menu.
      </FirstUseHint>
    </div>
  );
}

/** A changed behaviour with a title, then the stress content. */
export function FirstUseHintRealistic() {
  const refresh = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex min-h-panel-md flex-col items-start gap-stack-xl">
      <Button ref={refresh} appearance="secondary">
        Refresh
      </Button>
      <FirstUseHint id="example.realistic.auto-refresh" anchor={refresh} title="Refresh now runs every 10 s">
        Lists refresh by themselves while this tab is open. Choose another interval, or Off, in the button's menu.
      </FirstUseHint>
      <FirstUseHintStress />
    </div>
  );
}

/** Stress content (guidelines §6): Vietnamese, an 80-character word with no spaces, a body longer than 5 lines (cut). */
export function FirstUseHintStress() {
  const vi = useRef<HTMLButtonElement>(null);
  const long = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex flex-wrap items-start gap-inline-xl">
      <Button ref={vi} appearance="secondary">
        Đặt lại…
      </Button>
      <FirstUseHint id="example.stress.vi" anchor={vi} title="Đặt lại đã chuyển sang đây" side="top">
        Đặt lại vị trí của bộ tiêu thụ giờ nằm cạnh tên của nó, không còn trong trình đơn.
      </FirstUseHint>
      <Button ref={long} appearance="secondary">
        Connect
      </Button>
      <FirstUseHint id="example.stress.long" anchor={long} side="right">
        <span className="wrap-break-word">orders-eu-west-1-production-replica-reader-pool-primary-connection-string-value</span> now connects through the route of its connection. The route is
        chosen once, when the connection is added, and every later connection to the same server uses it. Change it in the connection's settings, under Network, where
        the routes of every connection are listed with the hosts they reach.
      </FirstUseHint>
    </div>
  );
}
