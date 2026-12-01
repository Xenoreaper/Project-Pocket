/**
 * React entrypoint for the extension's settings page (server connection).
 *
 * Same pattern as the popup's `main.tsx`: find #root, render the app inside
 * StrictMode, fail loudly if the HTML is broken.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import OptionsApp from "./OptionsApp";
// The popup's dark theme and form styles, plus a few layout rules for a full tab.
import "../popup/style.css";
import "./style.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("Options HTML is missing the #root element.");
}

createRoot(container).render(
  <StrictMode>
    <OptionsApp />
  </StrictMode>,
);
