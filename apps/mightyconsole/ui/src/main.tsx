// Entry: a signed-out page shows the sign-in; a session that must change its password, set up
// two-step sign-in or has no role yet sees that instead of the app; then the account's browser storage
// (IndexedDB, or memory with a warning), the persisted tabs, layout and settings, the router's mode
// and base path from the page (DOC-21 §3.7), one client over the WebSocket under that base path,
// the store, the shell. The language comes first (DOC-26 §3.6): this browser's choice, else the
// browser's own, with Vietnamese's chunk loaded before the first render so no page flashes English.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./app/App";
import { Gate, gateApi, gateDecision } from "./app/account-gate";
import { ownKey, setBrowserOwner } from "./app/browser-data";
import { ServicesContext, createServices } from "./app/client";
import { ConfirmationHost } from "./app/confirmations";
import { ErrorBoundary } from "./app/error-boundary";
import { DEFAULT_APPEARANCE, applyAppearance } from "./app/presets";
import { createAppHistory, readRouterConfig } from "./app/router";
import { signOut } from "./app/session";
import { RETURN_CHANNEL, RETURN_PARAM, signInState } from "./app/sign-in";
import { SignInPage, SignedInTab } from "./app/sign-in-page";
import { StoreProvider, loadPersisted } from "./app/store";
import { openStorage } from "./profiles/storage";
import { TOOLS, orderedTools } from "./tools/registry";
import { i18n } from "./i18n/i18n";
import { applyAccountLanguage } from "./i18n/account";
import { followOtherTabs, startLanguage } from "./i18n/language";
import { I18nRoot } from "./i18n/provider";
import { announceSets, claimWindow, newWindowId } from "./app/window-sets";
import { enableBrowserTabs } from "./app/open-intent";
import type { WorkspaceKey } from "./profiles/storage";

/** The sign-in tab of a running app is done: it tells the app's tab, then closes. */
function tellOpener(): void {
  if (typeof BroadcastChannel === "function") {
    const channel = new BroadcastChannel(RETURN_CHANNEL);
    channel.postMessage("signed-in");
    channel.close();
  }
  window.close();
}

async function boot(): Promise<void> {
  const root = createRoot(document.getElementById("root")!);
  // The pages before the app follow the system scheme; the person's own settings load with the app.
  applyAppearance(DEFAULT_APPEARANCE);
  // A chunk that cannot load leaves English, which is always there.
  await startLanguage(i18n).catch(() => undefined);
  followOtherTabs(i18n);
  // Signed out (DOC-25 §3.2.5): the sign-in page, which waits for a click; the app needs a session.
  const signIn = signInState();
  if (signIn.kind === "page") {
    root.render(
      <StrictMode>
        <I18nRoot>
          <SignInPage state={signIn} />
        </I18nRoot>
      </StrictMode>,
    );
    return;
  }
  // The tab a running app opened to sign in again: it has done its job.
  if (new URLSearchParams(window.location.search).get(RETURN_PARAM) === "1") {
    root.render(
      <I18nRoot>
        <SignedInTab onClose={tellOpener} />
      </I18nRoot>,
    );
    return;
  }
  const routerConfig = readRouterConfig();
  const calls = createServices(routerConfig);
  window.addEventListener("beforeunload", () => calls.close?.());
  // Who is signed in comes before anything this browser keeps: each account has its own (DOC-25 §3.4.1).
  const api = gateApi(calls.client);
  const me = await api.me().catch(() => null);
  const owner = me?.user ?? null;
  setBrowserOwner(owner);
  const storage = await openStorage(owner);
  const services = { ...calls, storage };
  // Each browser window keeps its own tab set (Open question 68 (h) to (k)) where IndexedDB and Web
  // Locks are there to keep them apart; elsewhere the one shared set, and no new browser tabs.
  let tabsKey: WorkspaceKey = "tabs";
  if (owner !== null && storage.kind === "indexeddb" && routerConfig.mode === "browser" && typeof navigator !== "undefined" && navigator.locks) {
    const claimed = await claimWindow({
      storage,
      locks: navigator.locks,
      session: {
        getItem: (name) => window.sessionStorage.getItem(ownKey(owner, name)),
        setItem: (name, value) => window.sessionStorage.setItem(ownKey(owner, name), value),
      },
      path: window.location.pathname.slice(routerConfig.basePath.length) || "/",
      name: { get: () => window.name, clear: () => void (window.name = "") },
      now: () => Date.now(),
      newId: newWindowId,
    }).catch(() => null);
    if (claimed) {
      tabsKey = claimed.key;
      enableBrowserTabs();
      // A window going leaves its set for the next window at / (and the New tab pages to list).
      window.addEventListener("pagehide", announceSets);
    }
  }
  const persisted = await loadPersisted(
    storage,
    // The first tool of the navigation is the default selection (DOC-21 §3.1).
    orderedTools(TOOLS).map((t) => t.id),
    tabsKey,
  );
  applyAppearance(persisted.settings);
  const history = createAppHistory(routerConfig);
  // A session that must change its password, set up TOTP or has no role does that first (DOC-25 §3.2.6).
  // The account's language wins after sign-in, and is mirrored to this browser (DOC-26 §3.6).
  if (me) await applyAccountLanguage(i18n, me.locale).catch(() => undefined);
  if (me !== null && gateDecision(me) !== "ready") {
    root.render(
      <StrictMode>
        <I18nRoot>
          <Gate api={api} me={me} done={() => window.location.reload()} signOut={() => void signOut(routerConfig.basePath)} />
        </I18nRoot>
      </StrictMode>,
    );
    return;
  }
  root.render(
    <StrictMode>
      <I18nRoot>
        <ServicesContext.Provider value={services}>
          <StoreProvider persisted={persisted} storage={storage}>
            <ErrorBoundary what="Mightyconsole">
              <App history={history} routerConfig={routerConfig} />
            </ErrorBoundary>
            {services.confirmations ? <ConfirmationHost gate={services.confirmations} client={services.client} onSignInAgain={() => void signOut(routerConfig.basePath)} /> : null}
          </StoreProvider>
        </ServicesContext.Provider>
      </I18nRoot>
    </StrictMode>,
  );
}

void boot();
