/**
 * The export buttons of one recipe: "Mealie JSON" and "CSV" (file downloads) and
 * "Send to Mealie" (push to the user's Mealie server).
 *
 * Used by the list cards and by the detail view, so both offer the same actions
 * with the same feedback. The component owns its own state (which export runs,
 * the feedback line); the parent only decides *whether* to show it and passes
 * the session helpers. A 401 ends the session like everywhere else: it calls
 * `onExpired` and the parent shows the login screen.
 */
import type { SyncedItem } from "@project-pocket/shared/api";
import { useState } from "react";
import { saveBlob } from "./download";
import {
  AuthExpiredError,
  downloadMealieExport,
  downloadRecipeCsv,
  sendRecipeToMealie,
} from "./pocketApi";

/** Which export action is running, so its button can show a busy label. */
type ExportAction = "json" | "csv" | "push";

/** One line of feedback below the buttons. */
interface Notice {
  message: string;
  isError: boolean;
}

/** Default message if something other than an Error was thrown. */
const UNKNOWN_EXPORT_ERROR = "The export failed.";

/**
 * True if the item has a recipe the server can export ("ok" = extracted, "done" =
 * edited by the user). The backend answers 409 for every other status, so callers
 * hide the buttons instead.
 */
export function canExportItem(item: SyncedItem): boolean {
  return item.extractionStatus === "ok" || item.extractionStatus === "done";
}

interface ExportActionsProps {
  /** The item whose recipe is exported (only its `id` is used). */
  item: SyncedItem;
  /** Returns a valid token (renewing it if needed); throws AuthExpiredError. */
  getToken: () => Promise<string>;
  /** Called when the login is no longer valid; the parent shows the login. */
  onExpired: (message: string) => void;
}

/** Three export buttons plus one feedback line. */
export default function ExportActions({ item, getToken, onExpired }: ExportActionsProps) {
  // The running export, if any. All buttons are disabled meanwhile, so a double
  // click cannot send the same recipe to Mealie twice.
  const [running, setRunning] = useState<ExportAction | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  /**
   * Run one export action and report the result.
   *
   * Downloads save a file; the push shows the slug Mealie assigned.
   */
  async function runExport(action: ExportAction) {
    setRunning(action);
    setNotice(null);
    try {
      const token = await getToken();
      if (action === "json") {
        const file = await downloadMealieExport(token, item.id);
        saveBlob(file.blob, file.filename);
        setNotice({ message: "Mealie JSON downloaded.", isError: false });
      } else if (action === "csv") {
        const file = await downloadRecipeCsv(token, item.id);
        saveBlob(file.blob, file.filename);
        setNotice({ message: "CSV downloaded.", isError: false });
      } else {
        const result = await sendRecipeToMealie(token, item.id);
        setNotice({ message: `Saved to Mealie as "${result.slug}".`, isError: false });
      }
    } catch (error) {
      if (error instanceof AuthExpiredError) {
        onExpired(error.message);
        return;
      }
      setNotice({
        message: error instanceof Error ? error.message : UNKNOWN_EXPORT_ERROR,
        isError: true,
      });
    } finally {
      setRunning(null);
    }
  }

  const busy = running !== null;
  return (
    <div className="export-actions">
      <div className="actions">
        {/* Sending changes data in the user's Mealie, so it is the primary action. */}
        <button
          type="button"
          className="btn-primary"
          disabled={busy}
          onClick={() => void runExport("push")}
        >
          {running === "push" ? "Sending…" : "Send to Mealie"}
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy}
          onClick={() => void runExport("json")}
        >
          {running === "json" ? "Downloading…" : "Mealie JSON"}
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy}
          onClick={() => void runExport("csv")}
        >
          {running === "csv" ? "Downloading…" : "CSV"}
        </button>
      </div>
      {notice && (
        <p
          className={notice.isError ? "error" : "muted"}
          role={notice.isError ? "alert" : "status"}
        >
          {notice.message}
        </p>
      )}
    </div>
  );
}
