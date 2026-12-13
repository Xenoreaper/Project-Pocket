# ADR 0014 — JSON backup of the local pocket

- **Status:** accepted
- **Date:** 2026-12-13
- **Deciders:** Project Pocket team (2 people)

## Context

The pocket lives only in the browser profile (issue #23). A lost profile loses everything, and
moving to another browser is impossible without a server. A backup file needs no account.

## Decision

The settings page has "Export pocket (JSON)" and "Import pocket". The logic is in
`apps/extension/lib/backup.ts`; `storage.ts` is unchanged.

**File format (version 1)**

```json
{
  "format": "project-pocket-backup",
  "version": 1,
  "exportedAt": "2026-12-13T10:00:00.000Z",
  "pages": [/* SavedPage records */],
  "categories": [/* custom categories only */],
  "settings": { "autoSync": true, "quickSaveCategory": "other" }
}
```

- Never exported: the connection record (tokens, server address). Each page's `sync` state is
  reset to `local`, because a `serverId` belongs to one server account.
- A different `format`, or a `version` other than 1, rejects the whole file (nothing is guessed).

**Import rules**

1. Every record is checked with the shared guards (`isSavedPage`, `isCategoryDefinition`) plus a
   parsable URL and the 200 kB page limit. Bad records are skipped and counted; invalid JSON or a
   foreign file changes nothing and shows an error.
2. A preview (pages, new categories, duplicates, updates, skipped) is shown first; only the
   "Import" button writes, in one `storage.local.set`.
3. Pages are the same when their normalised URLs match (fragment removed, as `savePage`). The
   newest `updatedAt` wins, the local page stays on a tie (same rule as sync). A replaced page keeps
   its local `id`, `savedAt` and `serverId` (state `pending`). Repeats inside the file: newest wins.
4. Nothing is ever deleted. New pages start as `local`, so automatic sync uploads them.
5. Custom categories: same id is reused; same label (case-insensitive) with another id maps to the
   local one; otherwise created. A page whose category is unknown falls back to `other`.
6. Settings are exported for reference but not applied on import: an import should not silently
   change behaviour.

**Download technique:** `Blob` + `URL.createObjectURL` + a temporary `<a download>` click. It
works in extension pages in Chrome and Firefox and needs no `downloads` permission (which would add
a manifest permission and a prompt).

## Consequences

- Backups can contain private page text: the user must store the file carefully (README says so).
- Version 2 will need a migration branch in `parseBackup`.
- The plan is computed at preview time and applied on "Import" without re-reading storage; a change
  made in between (very unlikely) can be overwritten. The total size of the write is not checked
  beforehand: a quota failure shows an error and nothing is written.
- A page deleted locally whose server delete is still pending can be imported again as a new page;
  it is then uploaded as new (tombstones are not consulted).
- `normalizeUrl` is used as is; issue #22 may change it, which then changes the matching here too.
