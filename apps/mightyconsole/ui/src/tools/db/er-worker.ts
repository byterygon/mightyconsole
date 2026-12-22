// The ER diagram's Worker: cards and keys in, places out (DOC-19 §3.1).
import { type LayoutInput, layoutEr } from "./er-layout";

const scope = globalThis as unknown as { onmessage: (e: { data: LayoutInput }) => void; postMessage(message: unknown): void };
scope.onmessage = (e) => {
  try {
    scope.postMessage({ result: layoutEr(e.data) });
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
