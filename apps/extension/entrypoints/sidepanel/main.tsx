/**
 * React entrypoint for the side panel / sidebar.
 *
 * It renders the very same `App` as the popup (shared, not copied); only the
 * `layout` prop differs: the panel fills the available width instead of using
 * the popup's fixed size, and hides the "open in side panel" button.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../popup/App";
import "../popup/style.css";

/** Mounts the shared popup UI in the wide side panel layout. */
export function SidePanelApp() {
  return <App layout="sidepanel" />;
}

const container = document.getElementById("root");
if (!container) {
  throw new Error("Side panel HTML is missing the #root element.");
}

createRoot(container).render(
  <StrictMode>
    <SidePanelApp />
  </StrictMode>,
);
