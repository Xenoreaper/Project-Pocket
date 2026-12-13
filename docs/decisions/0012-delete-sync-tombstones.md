# ADR 0012 — Deleting a synced page: server endpoint and tombstones

- **Status:** accepted
- **Date:** 2026-12-13
- **Deciders:** Project Pocket team (2 people)

## Context

ADR 0006 left deletions out of the sync: a page deleted in the extension stayed on the server
(backlog issue #19). Users expect "delete" to mean delete. The extension is local first, so a
deletion can happen offline and must still reach the server later. After the local page is gone, the
extension no longer knows that the server has a copy, unless it keeps a note.

## Decision

1. **Server: `DELETE /api/items/{id}`.** Owner only, built on `_owned_item`: 404 for an unknown ID
   and for another user's item (the same answer, so nobody can probe for IDs). 204 without a body on
   success. Deleting twice gives 404 the second time.
2. **The delete always wins.** If the item was changed on the server meanwhile (tags or note edited,
   recipe confirmed with status "done" in the web app), the delete still removes it. The user deleted
   the page on purpose, and the server copy has no other protection to offer. The only guard is
   the confirmation dialog in the popup.
3. **Extension: tombstones.** `deletePage` of a page that has a server copy writes a small record
   `pocket:v1:deleted:<localId>` (`id`, `serverId`, `url`, `deletedAt`) FIRST and removes the page
   second. A page without a server copy (never synced, or only `error`) is just removed. If the
   browser stops between the two writes, the page is still there and can be deleted again.
4. **`pending` keeps the server ID.** A synced page that is edited becomes `pending`; this state
   now carries the optional `serverId` of its copy (additive change of `SyncState`, old records stay
   valid). Otherwise "edit, then delete before the sync" would lose track of the server copy.
5. **Sync order: deletions first, then uploads.** Reason: the server merges uploads by URL. If the
   user deletes a page and saves the same URL again, the new page is a new local page. Uploading it
   before the delete would merge it into the old server item, and the delete would then remove the
   fresh copy. Deleting first gives the new page a new server item.
6. **Answers of the server:** 204 and 404 remove the tombstone (404 means "already gone", for
   example deleted in the web app). Network failure or 5xx keeps it and stops the run (retried at
   the next sync, manual, automatic or timer). 401 clears the connection like the upload path (see
   below). Any other 4xx (for example a proxy that forbids DELETE) keeps the tombstone, counts as
   `failed` and does not block the uploads.
7. **Automatic sync** treats a new tombstone like an unsynced page: the storage listener schedules
   a run, and `autoSyncNow` runs while tombstones wait. Removing a tombstone does not trigger
   anything.
8. **Logout clears tombstones.** `clearConnection` calls `resetSyncStates`, which now also deletes
   all tombstones. Same reasoning as for sync states: the next login may be another server or account,
   where the stored server ID means nothing. The same happens after a 401, so a deletion made while
   the login was expired is lost; the page it belonged to is already gone locally.
9. **Popup:** the confirmation says "It will also be deleted on the server at the next sync." for
   pages with a server copy, and says nothing about the server otherwise.

## Consequences

- A deletion in the extension reaches the server within seconds when online, later when offline.
- Known limits:
  - Deleting in the web app does not delete in the extension. If the extension still has the page,
    its next newer edit uploads it again, and the item reappears on the server. (A web app "Delete"
    button is a follow-up, see PROGRESS.md.)
  - A synced page that was edited and then refused by the server (state `error`) loses its server
    ID, so deleting it later does not remove the old server copy.
  - A deletion made while the connection is lost or after logout is not remembered (point 8).
    An expired login (401) behaves like the upload path: the connection is cleared and the sync
    states reset, so pending deletions are dropped too. Accepted for consistency.
  - A sync that uploads a page in the very moment the user deletes it (after the tombstone check,
    before the upload's answer) can leave a server copy without a tombstone. The window is a few
    hundred milliseconds; the user can delete the item in the web app once that exists.
  - A refused DELETE (a 4xx other than 401/404) keeps its tombstone and is retried and counted as
    "failed" on every sync; there is no cap yet.
- Tombstones are tiny and removed after the answer, so storage use is negligible.

## Alternatives considered

- **Soft delete on the server** (a `deleted_at` column, sync via the list): needs a schema change,
  list filters and a clean-up job; more than this project needs.
- **Ask the server which items it has** and delete the missing ones: a failed or partial list
  would delete the wrong things. A tombstone names exactly what the user deleted.
- **Keep deleted pages locally with a flag:** would show up in lists, search and exports unless every
  reader remembers the flag.
- **Delete by URL** (`DELETE /api/items?url=…`): the server ID is exact, and the URL may have
  changed spelling since the upload.
