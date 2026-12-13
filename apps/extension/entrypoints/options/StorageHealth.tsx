/**
 * Settings-page section "Storage": how full the pocket is and a repair tool
 * for invalid records. All logic lives in `lib/storage-health.ts`; this
 * component only shows the report and asks for confirmation.
 *
 * Repair flow: list invalid records -> (optional) download them as JSON ->
 * "Repair" asks "Really remove?" inside the page (no `confirm()` dialog) ->
 * remove -> scan again.
 */
import { useCallback, useEffect, useState } from "react";
import {
  invalidRecordsJson,
  repairStorage,
  scanStorage,
  type InvalidReason,
  type StorageReport,
} from "../../lib/storage-health";

/** Readable text for each reason. */
const REASONS: Record<InvalidReason, string> = {
  "wrong-shape": "unreadable or wrong format",
  "id-mismatch": "stored under the wrong key",
  "orphaned-tombstone": "pending deletion of a page that still exists",
};

/** "1.5 MB" style size. */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Offer text as a file download: a Blob gets a temporary URL and a hidden
 * `<a download>` is clicked. Works the same in Chrome and Firefox.
 */
function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  // Revoke later: Firefox starts the download asynchronously.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** The "Storage" section of the settings page. */
export default function StorageHealth() {
  const [report, setReport] = useState<StorageReport | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  /** Scan again; errors only show a message because this section is optional. */
  const refresh = useCallback(async (): Promise<void> => {
    try {
      setReport(await scanStorage());
    } catch {
      setMessage("Could not read the storage.");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async storage loader
    void refresh();
  }, [refresh]);

  /** Remove the flagged records after the in-page confirmation. */
  async function handleRepair(): Promise<void> {
    if (!report) return;
    setConfirming(false);
    try {
      const removed = await repairStorage(report.invalid);
      setMessage(`Removed ${removed} invalid record(s).`);
    } catch {
      setMessage("Could not remove the records.");
    }
    await refresh();
  }

  if (!report) {
    return (
      <section aria-labelledby="storage-title">
        <h2 id="storage-title">Storage</h2>
        <p className="muted">{message ?? "Loading…"}</p>
      </section>
    );
  }

  const percent = Math.min(100, Math.round((report.usedBytes / report.quotaBytes) * 100));

  return (
    <section aria-labelledby="storage-title">
      <h2 id="storage-title">Storage</h2>
      <p>
        {report.exact ? "" : "About "}
        <strong>{formatBytes(report.usedBytes)}</strong> of {formatBytes(report.quotaBytes)} used by
        pocket records ({percent}%), {report.pageCount} saved page(s).
      </p>
      {percent >= 90 && (
        <p className="warning" role="note">
          The pocket is almost full. Delete large pages in the popup or sync and remove old ones.
        </p>
      )}
      {report.largestPages.length > 0 && (
        <>
          <p className="form-hint">Largest pages:</p>
          <ul>
            {report.largestPages.map((page) => (
              <li key={page.key}>
                {page.title} ({formatBytes(page.bytes)})
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="form-hint">
        The quota is the usual 10 MB of Chrome. Firefox does not report usage, so there the size is
        estimated from the stored data.
      </p>

      {message !== null && <p role="status">{message}</p>}

      {report.invalid.length > 0 && (
        <>
          <p className="warning" role="note">
            {report.invalid.length} invalid record(s) found:
          </p>
          <ul>
            {report.invalid.map((record) => (
              <li key={record.key}>
                <code>{record.key}</code>: {REASONS[record.reason]}
              </li>
            ))}
          </ul>
          <div className="form-actions">
            <button
              type="button"
              onClick={() =>
                downloadText("pocket-invalid-records.json", invalidRecordsJson(report.invalid))
              }
            >
              Download invalid records
            </button>
            {!confirming && (
              <button type="button" onClick={() => setConfirming(true)}>
                Repair
              </button>
            )}
          </div>
          {confirming && (
            <div role="alert">
              <p>Remove these records for good? Download them first if you may need them.</p>
              <button type="button" onClick={() => void handleRepair()}>
                Yes, remove
              </button>{" "}
              <button type="button" onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
