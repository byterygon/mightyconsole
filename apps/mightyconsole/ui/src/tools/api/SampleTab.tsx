// One sample, opened from its link or from the list (DOC-30 §3.6, §3.17.5; mockup sm-linked):
// read-only, and "Copy to my requests" makes a request of my own that opens in its own tab.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Page, PageHeader, PageRegion } from "@/app/page";
import { DisconnectedState, ErrorState, LoadingRows } from "@/app/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { ApiSampleDetail } from "@/gen/api";
import { Copy } from "@/lib/icons";
import type { TabProps } from "../types";
import { SampleView } from "./SampleView";
import { reloadItems, useApiState } from "./state";
import { openRequest } from "./tree";

export function SampleTab({ profile, connId, client, tab, note, openTab }: TabProps) {
  const { t } = useTranslation("api");
  const state = useApiState(connId);
  const id = typeof tab.params["sample"] === "string" ? tab.params["sample"] : "";
  const [detail, setDetail] = useState<ApiSampleDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (connId === null) return;
    let gone = false;
    setError(null);
    client.api.samples
      .get({ connId, id })
      .then((d) => !gone && setDetail(d))
      .catch((e: unknown) => !gone && setError(e));
    return () => {
      gone = true;
    };
  }, [client, connId, id]);
  if (connId === null) return <DisconnectedState name={profile.name} onConnect={() => undefined} />;
  if (error) return <ErrorState error={note(error)} />;
  if (!detail) return <LoadingRows label={t(($) => $.overview.loading)} />;
  const { sample } = detail;
  const copy = async () => {
    setBusy(true);
    try {
      const item = await client.api.samples.copy({ connId, id });
      await reloadItems(client, connId);
      openTab(openRequest({ ...item, fit: detail.fit, updatedAt: item.updatedAt }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page>
      <div className="px-inset-lg pt-inset-lg">
        <Alert intent="info" data-testid="sample-banner">
          <AlertTitle>{t(($) => $.sample.bannerTitle, { who: sample.authorName || sample.author })}</AlertTitle>
          <AlertDescription>{t(($) => $.sample.bannerLine)}</AlertDescription>
        </Alert>
      </div>
      <PageHeader
        title={sample.name}
        subtitle={sample.description || undefined}
        actions={
          <Button appearance="primary" loading={busy} onClick={() => void copy()}>
            <Icon icon={Copy} /> {t(($) => $.sample.copy)}
          </Button>
        }
      />
      <PageRegion className="overflow-auto p-inset-lg">
        <SampleView request={sample.request} fit={detail.fit} version={state.versions?.current} />
      </PageRegion>
    </Page>
  );
}
