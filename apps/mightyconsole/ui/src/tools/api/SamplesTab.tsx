// The samples of an endpoint (DOC-30 §3.6; mockup sm-list, sm-copied, sm-empty): what people
// published for everyone who sees the API, with the author and date. Copy to my requests makes a
// request of my own ("<name> (copy)"); Copy link gives the sample's link; Delete is for the author
// or an editor. Picking one shows it read-only on the right.
import { Fragment, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Gated, useGateFor } from "@/app/access-ui";
import { Page, PageHeader, PageRegion } from "@/app/page";
import { usePlaceLinks } from "@/app/place-link";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { ApiSampleDetail, ApiSampleSummary } from "@/gen/api";
import { Copy, Delete, Link } from "@/lib/icons";
import type { TabProps } from "../types";
import { PartBar } from "./page-parts";
import { SampleView } from "./SampleView";
import { reloadItems, reloadSamples, useApiState } from "./state";
import { Method } from "./tree";

export function SamplesTab({ profile, connId, client, tab, note, openTab }: TabProps) {
  const { t, i18n } = useTranslation("api");
  const state = useApiState(connId);
  const links = usePlaceLinks();
  const endpoint = typeof tab.params["endpoint"] === "string" ? tab.params["endpoint"] : null;
  const [picked, setPicked] = useState<string | null>(null);
  const [detail, setDetail] = useState<ApiSampleDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [deleting, setDeleting] = useState<ApiSampleSummary | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const writeGate = useGateFor("api.samples.delete", t(($) => $.sample.deleteNeeds), profile);
  const all = state.samples.filter((s) => endpoint === null || s.endpoint === endpoint);
  const shown = picked !== null ? (all.find((s) => s.id === picked) ?? all[0]) : all[0];
  const when = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" });
  const ep = endpoint ? state.index?.endpoints.find((e) => e.key === endpoint) : undefined;

  useEffect(() => {
    if (connId === null || !shown) return setDetail(null);
    let gone = false;
    client.api.samples
      .get({ connId, id: shown.id })
      .then((d) => !gone && setDetail(d))
      .catch((e: unknown) => !gone && setError(e));
    return () => {
      gone = true;
    };
  }, [client, connId, shown?.id]);

  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  const copy = async (s: ApiSampleSummary) => {
    try {
      const item = await client.api.samples.copy({ connId, id: s.id });
      await reloadItems(client, connId);
      setCopied(item.name);
    } catch (e) {
      setError(e);
    }
  };
  const remove = async (s: ApiSampleSummary) => {
    try {
      await client.api.samples.delete({ connId, id: s.id });
      await reloadSamples(client, connId);
    } catch (e) {
      setError(e);
    }
    setDeleting(null);
  };
  const place = (s: ApiSampleSummary) => ({ kind: "api.sample", params: { sample: s.id, name: s.name }, title: s.name });

  // An endpoint's samples are a page; all of them are a part of the API's page.
  const Frame = endpoint === null ? Fragment : Page;

  return (
    <Frame>
      {endpoint === null ? (
        <PartBar line={t(($) => $.sample.subtitle, { name: profile.name })} />
      ) : (
        <PageHeader
          title={
            <span className="flex items-center gap-inline-sm">
              {t(($) => $.sample.title)} {ep ? <Method method={ep.method} /> : null} {ep ? <span className="font-mono text-body-1">{ep.path}</span> : null}
            </span>
          }
          subtitle={t(($) => $.sample.subtitle, { name: profile.name })}
        />
      )}
      <PageRegion className="flex-row overflow-hidden">
        <div className="flex w-1/2 min-w-0 flex-col gap-stack-sm overflow-auto p-inset-lg">
          {error ? <ErrorState error={note(error)} /> : null}
          {state.loading && state.samples.length === 0 ? <LoadingRows label={t(($) => $.overview.loading)} /> : null}
          {copied ? (
            <p role="status" className="text-body-1 text-success-fg" data-testid="copied">
              {t(($) => $.sample.copied, { name: copied })}
            </p>
          ) : null}
          {!state.loading && all.length === 0 ? (
            <div data-testid="no-samples" className="flex flex-col gap-stack-xs">
              <p className="text-body-1-strong">{t(($) => $.sample.empty)}</p>
              <p className="text-body-1 text-fg-muted">{t(($) => $.sample.emptyLine)}</p>
            </div>
          ) : null}
          <ul className="flex flex-col gap-stack-sm">
            {all.map((s) => (
              <li key={s.id}>
                <div
                  data-testid="sample"
                  aria-current={s.id === shown?.id ? "true" : undefined}
                  className="flex flex-col gap-stack-xs rounded-md border border-border-subtle p-inset-sm aria-[current=true]:border-accent-compound"
                >
                  <button type="button" className="flex items-baseline gap-inline-md text-start" onClick={() => setPicked(s.id)}>
                    <span className="flex-1 text-body-1-strong">{s.name}</span>
                    <span className="text-caption-1 text-fg-muted">
                      {s.authorName || s.author} · {when.format(s.publishedAt)}
                    </span>
                  </button>
                  {s.description ? <p className="text-caption-1 text-fg-muted">{s.description}</p> : null}
                  <div className="flex flex-wrap gap-inline-sm">
                    <Button size="small" appearance="subtle" onClick={() => void copy(s)}>
                      <Icon icon={Copy} /> {t(($) => $.sample.copy)}
                    </Button>
                    {links ? (
                      <Button size="small" appearance="subtle" onClick={() => links.copy(place(s))}>
                        <Icon icon={Link} /> {t(($) => $.sample.copyLink)}
                      </Button>
                    ) : null}
                    <Gated refusal={writeGate}>
                      <Button size="small" appearance="subtle" onClick={() => setDeleting(s)}>
                        <Icon icon={Delete} /> {t(($) => $.sample.delete)}
                      </Button>
                    </Gated>
                    <Button size="small" appearance="subtle" onClick={() => openTab(place(s))}>
                      {t(($) => $.sample.open)}
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex w-1/2 min-w-0 flex-col gap-stack-md overflow-auto border-s border-border-subtle p-inset-lg">
          {detail && shown ? (
            <>
              <h3 className="flex items-baseline text-body-1-strong">
                <span className="flex-1">{detail.sample.name}</span>
                <span className="text-caption-1 font-normal text-fg-muted">{t(($) => $.sample.readOnly)}</span>
              </h3>
              <SampleView request={detail.sample.request} fit={detail.fit} version={state.versions?.current} />
            </>
          ) : null}
        </div>
      </PageRegion>
      <AlertDialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t(($) => $.sample.deleteTitle, { name: deleting?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t(($) => $.sample.deleteLine)}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t(($) => $.auth.cancel)}</AlertDialogCancel>
            <AlertDialogAction appearance="danger" onClick={() => deleting && void remove(deleting)}>
              {t(($) => $.sample.delete)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Frame>
  );
}
