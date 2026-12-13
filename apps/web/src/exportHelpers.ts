/**
 * Plain helper functions for the export buttons.
 *
 * They live outside `ExportActions.tsx` on purpose: the React "fast refresh" feature
 * (ESLint rule `react-refresh/only-export-components`) wants a component file to
 * export components only. Pure functions are also easier to test on their own.
 */
import type { SyncedItem } from "@project-pocket/shared/api";

/**
 * True if the item has a recipe the server can export ("ok" = extracted, "done" =
 * edited by the user). The backend answers 409 for every other status, so callers
 * hide the buttons instead.
 */
export function canExportItem(item: SyncedItem): boolean {
  return item.extractionStatus === "ok" || item.extractionStatus === "done";
}
