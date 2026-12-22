// The result panels' Worker: the loaded columns in, what a chart, a column profile or a pivot
// shows out (DOC-19 §4.1, §4.2).
import { analyze, type AnalysisInput } from "./analytics-data";

const scope = globalThis as unknown as { onmessage: (e: { data: AnalysisInput }) => void; postMessage(message: unknown): void };
scope.onmessage = (e) => {
  try {
    scope.postMessage({ result: analyze(e.data) });
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
