import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./i18n";
import { App } from "./App";
import { watchViewErrors } from "./features/diag/diag";
import { applyAppearance } from "./features/settings/appearance";

applyAppearance();

watchViewErrors();

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
