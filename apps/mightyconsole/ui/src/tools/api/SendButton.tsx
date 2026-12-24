// Send, the request's one primary button, with its rarer ways in a menu (TSK-397; mockup api-request
// r-send): after a delay, again on an interval, and with the response saved to a file. While one
// waits or repeats, its count and Stop stand in the place of Send.
import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { HintLabel } from "@/app/form-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { NumberInput } from "@/components/ui/number-input";
import { SplitButton } from "@/components/ui/split-button";
import { ArrowReset, Clock, Save, Send, Stop } from "@/lib/icons";

const MAX_SECONDS = 3600;

export type Plan = { kind: "delay"; seconds: number } | { kind: "repeat"; seconds: number };

/**
 * Runs `plan`: one send after its seconds, or a send now and again its seconds after each answer,
 * never two at once. `send` answers whether it got a response; a repeat stops at the first that did not.
 */
export function usePlan(send: RefObject<() => Promise<boolean>>) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!plan) return;
    let over = false;
    let timer: ReturnType<typeof setTimeout>;
    const wait = (then: () => void) => {
      timer = setTimeout(then, plan.seconds * 1000);
    };
    const again = async () => {
      const ok = await send.current();
      if (over) return;
      if (!ok) return setPlan(null);
      setCount((n) => n + 1);
      wait(() => void again());
    };
    setCount(0);
    if (plan.kind === "repeat") void again();
    else
      wait(() => {
        setPlan(null);
        void send.current();
      });
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [plan, send]);
  return { plan, setPlan, count };
}

/** The seconds left of a delay that starts as this is first shown. */
function Left({ seconds }: { seconds: number }) {
  const { t } = useTranslation("api");
  const [until] = useState(() => Date.now() + seconds * 1000);
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const timer = setInterval(() => setLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000))), 250);
    return () => clearInterval(timer);
  }, [until]);
  return t(($) => $.send.sendingIn, { count: left });
}

export function SendButton({ off, name, title, plan, count, onPlan, onSend, onSendToFile, noRepeat }: {
  off: boolean;
  name: string | undefined;
  title: string;
  plan: Plan | null;
  count: number;
  onPlan: (plan: Plan | null) => void;
  onSend: () => void;
  onSendToFile: () => void;
  /** Why this request cannot repeat; null when it can. */
  noRepeat: string | null;
}) {
  const { t } = useTranslation("api");
  const [asking, setAsking] = useState<Plan["kind"] | null>(null);
  const [seconds, setSeconds] = useState<number | null>(5);
  const kind = useRef<Plan["kind"]>("delay");
  if (asking) kind.current = asking;
  if (plan)
    return (
      <span className="flex shrink-0 items-center gap-inline-md" data-testid="send-plan">
        <span className="text-body-1 text-fg-muted tabular-nums" role="status" aria-live="off">
          {plan.kind === "delay" ? <Left seconds={plan.seconds} /> : t(($) => $.send.sent, { count })}
        </span>
        <Button appearance="secondary" onClick={() => onPlan(null)}>
          <Icon icon={Stop} /> {t(($) => $.send.stop)}
        </Button>
      </span>
    );
  return (
    <>
      <SplitButton
        disabled={off}
        aria-label={name ? t(($) => $.send.toProtected, { name }) : undefined}
        title={title}
        onClick={onSend}
        menuLabel={t(($) => $.send.more)}
        menu={
          <>
            <DropdownMenuItem onClick={() => setAsking("delay")}>
              <Icon icon={Clock} /> {t(($) => $.send.delay)}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={noRepeat !== null} title={noRepeat ?? undefined} onClick={() => setAsking("repeat")}>
              <Icon icon={ArrowReset} /> {t(($) => $.send.repeat)}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onSendToFile}>
              <Icon icon={Save} /> {t(($) => $.send.toFile)}
            </DropdownMenuItem>
          </>
        }
      >
        <Icon icon={Send} /> {t(($) => $.send.send)}
      </SplitButton>
      <Dialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <DialogContent>
          <form
            className="contents"
            onSubmit={(e) => {
              e.preventDefault();
              if (seconds === null) return;
              setAsking(null);
              onPlan({ kind: kind.current, seconds });
            }}
          >
            <DialogHeader>
              <DialogTitle>{kind.current === "delay" ? t(($) => $.send.delayTitle) : t(($) => $.send.repeatTitle)}</DialogTitle>
              <DialogDescription>{kind.current === "delay" ? t(($) => $.send.delayLine) : t(($) => $.send.repeatLine)}</DialogDescription>
            </DialogHeader>
            <DialogBody>
              <Field>
                {kind.current === "delay" ? <FieldLabel>{t(($) => $.send.seconds)}</FieldLabel> : <HintLabel hint={t(($) => $.send.repeatStops)}>{t(($) => $.send.seconds)}</HintLabel>}
                <NumberInput className="w-field" min={1} max={MAX_SECONDS} step={1} value={seconds} onValueChange={setSeconds} />
              </Field>
            </DialogBody>
            <DialogFooter>
              <DialogClose render={<Button appearance="secondary" />}>{t(($) => $.auth.cancel)}</DialogClose>
              <Button type="submit" appearance="primary" disabled={seconds === null}>
                {t(($) => $.send.start)}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
