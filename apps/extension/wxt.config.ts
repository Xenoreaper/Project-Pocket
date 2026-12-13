// WXT configuration for the Project Pocket browser extension.
//
// WXT compiles the files in `entrypoints/` into a real extension for Chrome
// and Firefox, generating the right manifest for each browser. We never edit
// manifest.json by hand.
import { defineConfig } from "wxt";

/** Public key that fixes the Chrome extension ID (see `key` below). */
const CHROME_PUBLIC_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEApE9MCyB6mw5HBotaeXoe6CEN7rBg71m+glWXHtFONEAAcw+es/PcjL2gwrdprHCnnRSzzfkgXqw3WzijWZqMfbZK4yRpfy0gvdeaLxvcONFBvzbi7FreRhkkKf3DMTCnCQ2D5M1pATrBrjLLYkmSSjoLcea31RWrP/LCQUAtv0etMosOS5EgRFLx1GadDPc7VVDlSjsM9QOn1c+xOJMKURbwrF8ezZCaexabpzauBvVx0gu2Kt1RWnmzBrkEA6Cj0IFvsFgcNaUSRdpOukqyPj8y0SzyJ7nneFwUoHSz63FY56JsW+7TrZVcvZdMUCsWlQevlzENzqds5bI8K7qf9wIDAQAB";

export default defineConfig({
  // The React module teaches WXT how to compile .tsx files and inject React.
  modules: ["@wxt-dev/module-react"],

  // Force Manifest V3 for both browsers. WXT would use MV2 for Firefox by
  // default; AGENTS.md requires MV3 on Chrome AND Firefox, so we pin it here.
  manifestVersion: 3,

  manifest: ({ browser }) => ({
    name: "Project Pocket",
    description: "Everything important from any page, in one pocket.",
    version: "0.1.0",
    // M1 permissions, deliberately minimal:
    // - storage: keep the pocket in browser.storage.local
    // - contextMenus: build "Save to Pocket ▸ category"
    // - activeTab + scripting: inject the capture function only after the
    //   user clicks our menu item. We do NOT request <all_urls> or "tabs".
    // M2 adds:
    // - identity: opens Keycloak's login page in a separate browser window
    //   (identity.launchWebAuthFlow) and catches the redirect back.
    // Automatic sync adds:
    // - alarms: a repeating timer (every 15 minutes) that retries pending
    //   pages; available in Chrome and Firefox MV3, no extra install warning.
    // Side panel: for Chrome, WXT adds the permission "sidePanel" itself (and
    // the `side_panel` key) because `entrypoints/sidepanel` exists; Firefox
    // gets `sidebar_action` and needs no permission. See ADR 0015.
    permissions: ["storage", "contextMenus", "activeTab", "scripting", "identity", "alarms"],

    // Quick save: a keyboard shortcut that saves the current tab into the
    // "Quick-save category" (options page). The same `commands` key works in
    // Chrome and Firefox. Pressing a command shortcut counts as a user gesture
    // that grants `activeTab` for that tab, so the capture can run without
    // extra host permissions:
    // - Chrome: developer.chrome.com/docs/extensions/develop/concepts/activeTab
    //   lists "Executing a keyboard shortcut from the commands API".
    // - Firefox (63+): developer.mozilla.org/docs/Mozilla/Add-ons/WebExtensions/activeTab_permission
    //   lists "activating a keyboard shortcut defined by the extension with
    //   the commands API".
    // Alt+Shift+S: Chrome requires Ctrl or Alt (Ctrl+Alt is forbidden). We
    // know of no Chrome or Firefox built-in shortcut on this combination, but
    // that was not checked on every OS and keyboard layout. It is only a
    // suggestion: users change it at chrome://extensions/shortcuts or in
    // Firefox under "Manage Extension Shortcuts" (about:addons gear menu), and
    // the browser leaves the key unassigned if it is already taken.
    commands: {
      "quick-save": {
        suggested_key: { default: "Alt+Shift+S" },
        description: "Save the current page to Pocket (Quick-save category)",
      },
    },

    // Access to the Pocket server (and Keycloak) is optional: the browser asks
    // the user when they connect, and only for that one address. The patterns
    // below are the upper limit of what may be requested, not what is granted.
    optional_host_permissions: ["http://*/*", "https://*/*"],

    // Chrome derives an unpacked extension's ID from its folder path, so every
    // machine would get another ID and another Keycloak redirect address. A
    // fixed public key fixes the ID to loefomnnakopgagmmkoejlmcaekccedf. It is
    // public by design and no secret; the matching private key was discarded,
    // because only store packaging would need it. Firefox uses the gecko id.
    ...(browser === "firefox" ? {} : { key: CHROME_PUBLIC_KEY }),

    // Firefox-specific metadata. WXT injects this key only into the Firefox
    // manifest; Chrome would otherwise warn about an unknown key.
    // - a stable add-on id is required for Manifest V3,
    // - "none" declares that this extension collects no user data (Firefox
    //   requires this declaration for new extensions since late 2025).
    ...(browser === "firefox"
      ? {
          browser_specific_settings: {
            gecko: {
              id: "project-pocket@hs-esslingen.example",
              data_collection_permissions: {
                required: ["none"],
              },
            },
          },
        }
      : {}),
  }),
});
