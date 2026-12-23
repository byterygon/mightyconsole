// MapLibre ships no types for its worker file.
declare module "maplibre-gl/dist/maplibre-gl-worker.mjs" {
  const MapLibreWorker: new (scope: unknown) => unknown;
  export default MapLibreWorker;
}
