// The result panels' Worker: the loaded columns in, what a chart, a column profile, a pivot or the
// map shows out (DOC-19 §4.1, §4.2, §5.2).
import { analyze, type AnalysisInput } from "./analytics-data";
import { buffersOf } from "./shapes";

const scope = globalThis as unknown as { onmessage: (e: { data: AnalysisInput }) => void; postMessage(message: unknown, transfer?: Transferable[]): void };
scope.onmessage = (e) => {
  try {
    const result = analyze(e.data);
    scope.postMessage({ result }, "coords" in result ? buffersOf(result) : []);
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
