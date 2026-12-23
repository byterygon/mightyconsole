// MapLibre's worker (its CSP build: a file of its own, so `worker-src 'self'` holds) with one
// protocol more: the result's shapes reach it as flat arrays and become GeoJSON here, so 200,000
// of them never cross the page's thread as objects.
import MapLibreWorker from "maplibre-gl/dist/maplibre-gl-worker.mjs";
import { type Shapes, toFeatures } from "./shapes";

interface Reply<T> {
  data: T;
}
const scope = globalThis as unknown as {
  worker?: unknown;
  addProtocol(name: string, load: (request: { url: string }, abort: AbortController) => Promise<Reply<unknown>>): void;
  makeRequest(request: { url: string; type: "arrayBuffer" }, abort: AbortController): Promise<Reply<Shapes>>;
};
// The module starts itself. Its package says it has no side effects, so a bundler drops an import
// whose value is not used.
scope.worker ??= new MapLibreWorker(scope);

scope.addProtocol("mc-shapes", async ({ url }, abort) => {
  // No protocol of this name here, so the request goes to the page (map-view.ts).
  const { data } = await scope.makeRequest({ url: url.replace("mc-shapes:", "mc-rows:"), type: "arrayBuffer" }, abort);
  // MapLibre sends the data it loaded back to the page: `features` not enumerable stays here.
  return { data: Object.defineProperty({ type: "FeatureCollection" }, "features", { value: toFeatures(data) }) };
});
