// Entry point. No top-level await: the build is a classic script (file:// cannot load ES modules).
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./site.css";
import { App, storedTheme } from "./app.tsx";

void storedTheme().then((initial) => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App initial={initial} />
    </StrictMode>,
  );
});
