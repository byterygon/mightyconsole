// The chart's Worker: the loaded columns in, what to draw out (DOC-19 §4.1).
import { type ChartInput, computeChart } from "./chart-data";

const scope = globalThis as unknown as { onmessage: (e: { data: ChartInput }) => void; postMessage(message: unknown): void };
scope.onmessage = (e) => {
  try {
    scope.postMessage({ result: computeChart(e.data) });
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
