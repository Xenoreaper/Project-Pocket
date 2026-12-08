/**
 * Save a downloaded blob as a file.
 *
 * The browser has no API to "save these bytes under this name" directly. The
 * usual trick is a temporary object URL plus a hidden link with the `download`
 * attribute; a programmatic click then opens the browser's save dialog (or
 * saves straight to the download folder).
 *
 * Kept separate from `pocketApi.ts` so the network functions stay testable
 * without touching the DOM.
 */

/**
 * Offer a blob to the user as a file download.
 *
 * @param blob the file's bytes (already fetched from the backend)
 * @param filename the name the browser should suggest
 */
export function saveBlob(blob: Blob, filename: string): void {
  // `createObjectURL` makes the browser-readable address for the in-memory blob.
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    // The link must be in the document for the click to count in all browsers.
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    // Revoke on the next tick: Firefox may still be reading the blob while
    // `click()` returns, and revoking immediately can cancel the download.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
