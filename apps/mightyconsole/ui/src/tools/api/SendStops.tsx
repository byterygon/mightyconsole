// What stops a send or a run before anything leaves (DOC-40 §4.2, §4.5, §5; mockup api-auth v-ask,
// k-first, v-circle, v-shared-secret, k-nologin, k-sealed). The server refuses and says what it
// needs: the answers of the questions, or a yes to read a value that someone else's text names. Both
// are asked here once and the call goes again; an answer is kept nowhere. Any other refusal is shown
// with the way out of it.
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { Alert, AlertActions, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DescriptionList, DescriptionListDetails, DescriptionListItem, DescriptionListTerm } from "@/components/ui/description-list";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import type { ApiAnswer, ApiRequestProtocol } from "@/gen/api";
import { useFormat } from "@/i18n/format";
import { ArrowClockwise, Key, LockClosed, Person, Send, Shield } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import type { DescribedError } from "../types";
import { type Environment, environmentsOf, sharedOf } from "./profile";
import { running } from "./scripts";
import { useApiState } from "./state";
import { referenceOf, referencesIn, useVaultWords, VaultLoginDialog, vaultWhy } from "./VaultDialogs";
import { type Given, isSecretName, variablesOf } from "./variables";

/** What the person said, for the next try. */
export interface Said {
  answers?: Record<string, ApiAnswer>;
  acceptedReferences?: string[];
}

/**
 * The hosts a request of `protocol` may go to in `env`, as the person knows them; the server asks for
 * the same ones (`send/vaults.rs`). A GraphQL document may be a subscription, which has an address of
 * its own, and a script (`scripted`) may send a request below the base URL or make GraphQL of it.
 */
export const hostsOf = (env: Environment | undefined, protocol?: ApiRequestProtocol | null, scripted = false): string[] => {
  const { baseUrl, graphqlUrl, subscriptionUrl, grpcUrl } = env ?? {};
  const urls = protocol === "grpc" ? [grpcUrl] : scripted ? [baseUrl, graphqlUrl, subscriptionUrl] : protocol === "graphql" ? [graphqlUrl || baseUrl, subscriptionUrl] : [baseUrl];
  return [...new Set(urls.flatMap((url) => (url ? [URL.canParse(url) ? new URL(url).host : url] : [])))];
};

/** The variable whose value holds a reference, for the words about it. */
const holderOf = (variables: readonly Given[], reference: string) => variables.find((g) => referencesIn(g.value ?? "").includes(reference))?.name;

function AskDialog({ questions, run, onAnswer }: { questions: readonly string[]; run: boolean; onAnswer(answers: Record<string, ApiAnswer> | null): void }) {
  const { t } = useTranslation("api");
  const [answers, setAnswers] = useState<Record<string, ApiAnswer>>(() => Object.fromEntries(questions.map((q) => [q, { value: "", hide: isSecretName(q) }])));
  const set = (q: string, patch: Partial<ApiAnswer>) => setAnswers((now) => ({ ...now, [q]: { ...now[q]!, ...patch } }));
  const submit = (e: FormEvent) => {
    e.stopPropagation();
    e.preventDefault();
    onAnswer(answers);
  };
  return (
    <Dialog open size="sm" onOpenChange={(open) => !open && onAnswer(null)}>
      <DialogContent>
        <form className="contents" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{run ? t(($) => $.ask.runTitle) : t(($) => $.ask.title)}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            {questions.map((q) => {
              const { value, hide } = answers[q]!;
              return (
                <div key={q} className="flex flex-col gap-stack-xs" data-question={q}>
                  <Field>
                    <FieldLabel className="wrap-break-word">{q}</FieldLabel>
                    {hide ? <PasswordInput autoComplete="off" value={value} onValueChange={(v) => set(q, { value: v })} /> : <Input className="font-mono" autoComplete="off" spellCheck={false} value={value} onValueChange={(v) => set(q, { value: v })} />}
                  </Field>
                  <label className="flex items-center gap-inline-sm self-start text-body-1">
                    <Checkbox checked={hide} aria-label={t(($) => $.ask.hideOf, { question: q })} onCheckedChange={(on) => set(q, { hide: on === true })} />
                    {t(($) => $.ask.hide)}
                  </label>
                </div>
              );
            })}
          </DialogBody>
          <DialogFooter>
            <Button appearance="secondary" onClick={() => onAnswer(null)}>
              {t(($) => $.auth.cancel)}
            </Button>
            <Button type="submit" appearance="primary">
              <Icon icon={Send} /> {run ? t(($) => $.ask.start) : t(($) => $.ask.send)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ReferencesDialog({ references, variables, host, run, onAnswer }: { references: readonly string[]; variables: readonly Given[]; host: string; run: boolean; onAnswer(yes: boolean): void }) {
  const { t } = useTranslation("api");
  return (
    <Dialog open size="md" onOpenChange={(open) => !open && onAnswer(false)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{run ? t(($) => $.ask.readRun, { count: references.length }) : t(($) => $.ask.read, { count: references.length })}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {references.map((reference) => {
            const at = referenceOf(reference);
            const name = holderOf(variables, reference);
            return (
              <div key={reference} className="flex flex-col gap-stack-sm" data-reference={reference}>
                <p className="text-body-1 wrap-break-word">{name ? t(($) => $.ask.readVariable, { name, host }) : t(($) => $.ask.readRequest, { host })}</p>
                <DescriptionList>
                  <DescriptionListItem>
                    <DescriptionListTerm>{t(($) => $.vaults.vault)}</DescriptionListTerm>
                    <DescriptionListDetails>{at?.vault}</DescriptionListDetails>
                  </DescriptionListItem>
                  <DescriptionListItem>
                    <DescriptionListTerm>{t(($) => $.vaults.path)}</DescriptionListTerm>
                    <DescriptionListDetails className="font-mono wrap-anywhere">{at?.path ?? reference}</DescriptionListDetails>
                  </DescriptionListItem>
                  <DescriptionListItem>
                    <DescriptionListTerm>{t(($) => $.vaults.key)}</DescriptionListTerm>
                    <DescriptionListDetails className="font-mono wrap-anywhere">{at?.key}</DescriptionListDetails>
                  </DescriptionListItem>
                </DescriptionList>
              </div>
            );
          })}
        </DialogBody>
        <DialogFooter>
          <Button appearance="secondary" onClick={() => onAnswer(false)}>
            {t(($) => $.auth.cancel)}
          </Button>
          <Button appearance="primary" onClick={() => onAnswer(true)}>
            {run ? t(($) => $.ask.readAndRun) : t(($) => $.ask.readAndSend)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Open = { kind: "answers" | "references"; names: string[]; host: string; done(said: Said | null): void };

/**
 * `through(call, host)` calls, asks what a refusal needs and calls again; null when the person cancels,
 * and any other refusal is thrown. `host`: where the call sends to, for the question. `waiting` is told while a dialog is open, and with false nothing is
 * asked. `told`: what was said before, which is not asked again. `cancel` ends an open question unanswered. Put `dialog` on the screen.
 */
export function useSendStops({ variables, run = false }: { variables: readonly Given[]; run?: boolean }): { through<T>(call: (said: Said) => Promise<T>, host: string, waiting?: (open: boolean) => boolean, told?: Said): Promise<T | null>; cancel(): void; dialog: ReactNode } {
  const [open, setOpen] = useState<Open | null>(null);
  const asking = useRef(0);
  const through = async <T,>(call: (said: Said) => Promise<T>, host: string, waiting?: (open: boolean) => boolean, told: Said = {}): Promise<T | null> => {
    const said: Said = { ...told };
    for (;;) {
      try {
        return await call(said);
      } catch (e) {
        const { field, names = [] } = describeError(e);
        const kind = field === "answers" ? "answers" : field === "acceptedReferences" ? "references" : null;
        const known = kind === "answers" ? Object.keys(said.answers ?? {}) : (said.acceptedReferences ?? []);
        // Asked already and still refused: asking again would not end.
        if (kind === null || names.length === 0 || names.every((n) => known.includes(n))) throw e;
        if (waiting?.(true) === false) return null;
        asking.current++;
        const more = await new Promise<Said | null>((done) => setOpen({ kind, names, host, done }));
        setOpen(null);
        if (more === null) return null;
        waiting?.(false);
        if (more.answers) said.answers = { ...said.answers, ...more.answers };
        if (more.acceptedReferences) said.acceptedReferences = [...(said.acceptedReferences ?? []), ...more.acceptedReferences];
      }
    }
  };
  const dialog =
    open === null ? null : open.kind === "answers" ? (
      <AskDialog key={asking.current} questions={open.names} run={run} onAnswer={(answers) => open.done(answers && { answers })} />
    ) : (
      <ReferencesDialog key={asking.current} references={open.names} variables={variables} host={open.host} run={run} onAnswer={(yes) => open.done(yes ? { acceptedReferences: open.names } : null)} />
    );
  return { through, cancel: () => open?.done(null), dialog };
}

/** A refusal in words, with what gets out of it. */
export function NotSent({ error, client, variables, onShow, onMakeMine, onAgain }: {
  error: DescribedError;
  client: MightyClient;
  variables: readonly Given[];
  /** Shows a variable's row. */
  onShow?: ((name: string) => void) | undefined;
  /** Keeps a shared value as mine. */
  onMakeMine?: ((name: string) => void) | undefined;
  onAgain?: (() => void) | undefined;
}) {
  const { t } = useTranslation("api");
  const say = useVaultWords();
  const [login, setLogin] = useState<string | null>(null);
  const [set, setSet] = useState(false);
  const { field, names = [] } = error;
  const why = vaultWhy(field);
  const alert = (title: string, line: string | undefined, icon: typeof Key | null, actions: ReactNode) => (
    <Alert intent="danger" {...(icon ? { icon: <Icon icon={icon} /> } : {})}>
      <AlertTitle>{title}</AlertTitle>
      {line ? <AlertDescription className="wrap-break-word">{line}</AlertDescription> : null}
      {actions ? <AlertActions>{actions}</AlertActions> : null}
    </Alert>
  );
  if (field === "variables.circle" && names.length > 1) {
    const first = names[0]!;
    const count = new Set(names).size;
    return alert(
      count === 1 ? t(($) => $.stop.itself, { name: first }) : t(($) => $.stop.circle, { count }),
      names.join(" → "),
      null,
      onShow ? (
        <Button size="small" appearance="secondary" onClick={() => onShow(first)}>
          {t(($) => $.stop.show, { name: first })}
        </Button>
      ) : null,
    );
  }
  if (field === "variables.shared" && names.length === 2) {
    const [shared, secret] = names as [string, string];
    return alert(
      t(($) => $.stop.sharedSecret),
      t(($) => $.stop.sharedSecretLine, { name: shared, secret }),
      Shield,
      onMakeMine ? (
        <Button size="small" appearance="secondary" onClick={() => onMakeMine(shared)}>
          <Icon icon={Person} /> {t(($) => $.stop.makeMine, { name: shared })}
        </Button>
      ) : null,
    );
  }
  if (why) {
    const [vault = "", path = "", key = ""] = names;
    const words = say(why, { vault, path, key });
    const name = path ? holderOf(variables, `vault:${vault}/${path}#${key}`) : undefined;
    const needsLogin = (why === "noLogin" || why === "login") && !set;
    const title = {
      unreachable: t(($) => $.stop.unreachable, { vault }),
      sealed: t(($) => $.stop.sealed, { vault }),
      login: t(($) => $.stop.login, { vault }),
      refused: t(($) => $.stop.refused),
      noPath: t(($) => $.stop.noPath),
      noKey: t(($) => $.stop.noKey, { key }),
      noLogin: t(($) => $.stop.noLogin, { vault }),
      apiLogin: t(($) => $.stop.apiLogin, { vault }),
      noApiLogin: t(($) => $.stop.noApiLogin, { vault }),
      unexpected: t(($) => $.stop.unexpected, { vault }),
    }[why];
    return (
      <>
        {alert(
          title,
          [name ? t(($) => $.stop.isAt, { name, path }) : null, words.line].filter(Boolean).join(" "),
          why === "sealed" ? LockClosed : Key,
          needsLogin ? (
            <Button size="small" appearance="secondary" onClick={() => setLogin(vault)}>
              {t(($) => $.vaults.setLogin)}
            </Button>
          ) : onAgain ? (
            <Button size="small" appearance="secondary" onClick={onAgain}>
              <Icon icon={ArrowClockwise} /> {t(($) => $.stop.again)}
            </Button>
          ) : null,
        )}
        {login ? <VaultLoginDialog client={client} vault={login} onClose={() => setLogin(null)} onSaved={() => setSet(true)} /> : null}
      </>
    );
  }
  return alert(error.title, error.description, null, null);
}

/**
 * The stops of a run of this API in `envId`, with the variables its values are named by.
 * `hostsOf(requests)`: where my requests with these ids go; without any, a contract run.
 */
export function useRunStops(connId: string | null, profile: ProfileRecord, envId: string | undefined) {
  const fmt = useFormat();
  const { prefs, allApis, items } = useApiState(connId);
  const envs = environmentsOf(profile.fields);
  const variables = variablesOf({ envs, env: envId, mine: prefs?.variables ?? {}, api: sharedOf(profile.fields), allApis, mineSecrets: [], storedSecrets: [] });
  const env = envs.find((e) => e.id === envId);
  const runHosts = (requests: readonly string[] = []) => {
    const hosts = requests.flatMap((id) => {
      const item = items.find((i) => i.id === id);
      const scripted = item !== undefined && (item.scripts === true || running({ parent: item.parent ?? null, scripts: null }, items, profile.fields).above);
      return hostsOf(env, item?.protocol, scripted);
    });
    return fmt.list([...new Set(requests.length > 0 ? hosts : hostsOf(env))]);
  };
  return { ...useSendStops({ variables, run: true }), variables, hostsOf: runHosts };
}
