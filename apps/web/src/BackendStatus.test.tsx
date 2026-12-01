/**
 * Tests of the backend status card.
 *
 * We replace the global `fetch` with a fake so the tests never touch the
 * network (AGENTS.md: no network in unit tests). Each test checks a state the
 * user can actually see.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import BackendStatus from "./BackendStatus";

/** Build a minimal fake Response-like object for fetchHealth. */
function mockFetch(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  // Undo vi.stubGlobal so tests cannot leak the fake fetch into each other.
  vi.unstubAllGlobals();
});

describe("BackendStatus", () => {
  it("shows the backend health result", async () => {
    const fetchMock = mockFetch(200, { status: "ok", version: "0.1.0" });

    render(<BackendStatus />);

    expect(await screen.findByText(/backend is healthy/i)).toBeInTheDocument();
    expect(screen.getByText("0.1.0")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/health", expect.any(Object));
  });

  it("shows an error and a retry button when the backend is unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("connection refused")));

    render(<BackendStatus />);

    expect(await screen.findByText(/could not reach the backend/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("names the HTTP status when the backend answers with an error", async () => {
    mockFetch(502, { detail: "Bad gateway" });

    render(<BackendStatus />);

    expect(await screen.findByText(/HTTP 502/)).toBeInTheDocument();
  });

  it("asks again after a click on retry", async () => {
    // First call fails, the second succeeds: the retry must load the result.
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("connection refused"))
      .mockResolvedValue({ ok: true, status: 200, json: async () => ({ version: "0.1.0" }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<BackendStatus />);

    fireEvent.click(await screen.findByRole("button", { name: /retry/i }));

    expect(await screen.findByText(/backend is healthy/i)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
