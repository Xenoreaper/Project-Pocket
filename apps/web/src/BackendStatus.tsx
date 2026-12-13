/**
 * Small card that shows whether the backend answers (`GET /api/health`).
 *
 * It was the whole start page of the scaffold; now it sits below the login
 * form so a user can tell "wrong password" from "server down".
 */
import { useEffect, useState } from "react";
import { fetchHealth, type HealthResponse } from "./api";

/** UI state: while loading / after success / after a failure. */
type HealthState =
  | { status: "loading" }
  | { status: "ok"; data: HealthResponse }
  | { status: "error"; message: string };

/** Reads the backend health endpoint once and shows the result, with a retry button. */
export default function BackendStatus() {
  const [health, setHealth] = useState<HealthState>({ status: "loading" });
  // Incrementing this value re-runs the effect, i.e. the Retry button.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // Abort the request if the component unmounts so we never call setState
    // on a component that is no longer mounted.
    const controller = new AbortController();

    fetchHealth(controller.signal)
      .then((data) => setHealth({ status: "ok", data }))
      .catch((error: unknown) => {
        // Aborts are expected on unmount and must not be shown as errors.
        if (controller.signal.aborted) return;
        setHealth({
          status: "error",
          message: error instanceof Error ? error.message : "Unknown error",
        });
      });

    return () => controller.abort();
  }, [attempt]);

  /** Start a fresh request and show the loading state immediately. */
  function retry() {
    setHealth({ status: "loading" });
    setAttempt((value) => value + 1);
  }

  return (
    <section className="card" aria-live="polite">
      <h2>Backend connection</h2>
      {health.status === "loading" && <p className="muted">Checking backend…</p>}

      {health.status === "ok" && (
        <p className="ok">
          Backend is healthy — version <strong>{health.data.version}</strong>.
        </p>
      )}

      {health.status === "error" && (
        <>
          <p className="error" role="alert">
            Could not reach the backend: {health.message}
          </p>
          <button type="button" className="btn-secondary" onClick={retry}>
            Retry
          </button>
        </>
      )}
    </section>
  );
}
