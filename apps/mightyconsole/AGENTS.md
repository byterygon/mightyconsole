# Mightyconsole

Rules for work in `apps/mightyconsole`, beside the root `AGENTS.md`.

## Screens stay current

Every screen that shows data which can change on the far system keeps it current, in one of two
ways (Uy Son, 2026-12-08):

- **Live**, where the system can push (a watch, an event or follow stream): say that it is live.
- **Auto refresh** otherwise: `useAutoRefresh` and `<AutoRefreshControl>` in
  `ui/src/app/auto-refresh.tsx`: an interval (Off, 5 s, 10 s, 30 s, 1 min; remembered in the browser
  per kind of screen), Pause and the time of the last update. A screen that polled before keeps its
  interval as the default; a new one is Off.

A refresh keeps the page, scroll position and selection, shows no loading skeleton, never runs
twice at once, stops while the tab is hidden (`useActiveInterval`, `ui/src/app/while-active.ts`),
and on an error keeps the old data and says so. Forms and editors do not refresh.

To add it to a screen: give its `load` a `quiet` mode (no `setLoading`, no `setError(null)`, the data
stays, the error is thrown, and it does not bump the generation counter a manual load uses), pass
`run: () => load(true)` and the screen's data to `useAutoRefresh`, and put the control in the header.
`useTokenPages` (`refreshQuiet`) and the Temporal screens are the examples.

A new screen is built this way from the start; its task says which of the two it uses.
