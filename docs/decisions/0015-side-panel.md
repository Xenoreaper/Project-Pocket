# ADR 0015 — Side panel (Chrome) and sidebar (Firefox)

- **Status:** accepted
- **Date:** 2026-12-13
- **Deciders:** Project Pocket team (2 people)

## Context

A popup closes when the user clicks the page (issue #25). A persistent panel next to the page
makes browsing and sorting easier. The browsers use different APIs.

## Decision

- WXT entrypoint `entrypoints/sidepanel/`. WXT writes the right manifest key per browser:
  Chrome `side_panel.default_path` plus the **new permission `sidePanel`**; Firefox
  `sidebar_action.default_panel` (no permission).
- The panel renders the popup's `App` component with `layout="sidepanel"` (wider, no height
  limit). No UI code is copied.
- `lib/side-panel.ts` (`openSidePanel`) opens it from the popup button "Open in side panel":
  Firefox `sidebarAction.open()`, Chrome `sidePanel.open({ windowId })`. It checks at run time
  which API exists. Both need a user gesture, so nothing is awaited before `open()`: the popup
  fetches its window id on mount and the button stays disabled until it is known.

## Consequences

- Chrome's install dialog is unchanged by `sidePanel` (no warning text), but it is a manifest
  permission change and is named in the pull request.
- Chrome needs 114+ for `sidePanel.open`; elsewhere the button shows "This browser has no side
  panel."
- In Chrome the toolbar icon still opens the popup; the panel is opened from the popup button
  (or Chrome's side panel menu). Firefox also lists it under View > Sidebars.
