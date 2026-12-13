/**
 * Tests for lib/storage-health.ts, run against WXT's fake browser storage.
 * No test touches the real browser quota.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { CONNECTION_KEY } from "./connection";
import { savePage } from "./storage";
import { invalidRecordsJson, repairStorage, scanStorage } from "./storage-health";

beforeEach(() => {
  fakeBrowser.reset();
  vi.restoreAllMocks();
});

/** Save one real page through the normal save path and return its id. */
async function saveOne(url: string): Promise<string> {
  const result = await savePage({
    url,
    title: "T",
    category: "recipes",
    snapshot: { jsonLd: [], text: "x", capturedAt: "2026-12-13T10:00:00.000Z", truncated: false },
  });
  return result.page.id;
}

/** Give the fake storage (or remove) a `getBytesInUse` method. */
function setGetBytesInUse(fn: (() => Promise<number>) | undefined): void {
  (fakeBrowser.storage.local as unknown as Record<string, unknown>).getBytesInUse = fn;
}

describe("scanStorage", () => {
  it("estimates usage from the JSON size when getBytesInUse is missing (Firefox)", async () => {
    await saveOne("https://example.org/a");
    setGetBytesInUse(undefined);
    const report = await scanStorage();
    expect(report.exact).toBe(false);
    expect(report.usedBytes).toBeGreaterThan(0);
    expect(report.pageCount).toBe(1);
    expect(report.largestPages).toHaveLength(1);
  });

  it("uses getBytesInUse when the browser has it (Chrome)", async () => {
    await saveOne("https://example.org/a");
    setGetBytesInUse(() => Promise.resolve(1234));
    const report = await scanStorage();
    expect(report).toMatchObject({ exact: true, usedBytes: 1234 });
  });

  it("flags each kind of invalid record and keeps valid ones", async () => {
    const id = await saveOne("https://example.org/a");
    await fakeBrowser.storage.local.set({
      "pocket:v1:page:bad": "not an object",
      "pocket:v1:category:bad": { id: "x" },
      "pocket:v1:deleted:bad": { id: "bad" },
      // a tombstone for a page that still exists
      [`pocket:v1:deleted:${id}`]: {
        id,
        serverId: "s",
        url: "u",
        deletedAt: "2026-12-13T10:00:00.000Z",
      },
    });
    const report = await scanStorage();
    const reasons = Object.fromEntries(report.invalid.map((r) => [r.key, r.reason]));
    expect(reasons).toEqual({
      "pocket:v1:page:bad": "wrong-shape",
      "pocket:v1:category:bad": "wrong-shape",
      "pocket:v1:deleted:bad": "wrong-shape",
      [`pocket:v1:deleted:${id}`]: "orphaned-tombstone",
    });
    expect(report.pageCount).toBe(1);
  });

  it("flags a page stored under a key that does not match its id", async () => {
    const id = await saveOne("https://example.org/a");
    const stored = await fakeBrowser.storage.local.get(`pocket:v1:page:${id}`);
    await fakeBrowser.storage.local.set({ "pocket:v1:page:other": stored[`pocket:v1:page:${id}`] });
    const report = await scanStorage();
    expect(report.invalid.map((r) => r.reason)).toEqual(["id-mismatch"]);
  });
});

describe("repairStorage", () => {
  it("removes only the flagged records and never the connection", async () => {
    const id = await saveOne("https://example.org/a");
    await fakeBrowser.storage.local.set({
      "pocket:v1:page:bad": 5,
      [CONNECTION_KEY]: "keep me",
      "pocket:v1:settings:autoSync": false,
    });
    const report = await scanStorage();
    expect(await repairStorage(report.invalid)).toBe(1);
    const left = Object.keys(await fakeBrowser.storage.local.get(null));
    expect(left.sort()).toEqual(
      [`pocket:v1:page:${id}`, CONNECTION_KEY, "pocket:v1:settings:autoSync"].sort(),
    );
  });

  it("refuses keys outside the record prefixes", async () => {
    await fakeBrowser.storage.local.set({ [CONNECTION_KEY]: "keep me" });
    const removed = await repairStorage([{ key: CONNECTION_KEY, reason: "wrong-shape", value: 1 }]);
    expect(removed).toBe(0);
    expect((await fakeBrowser.storage.local.get(CONNECTION_KEY))[CONNECTION_KEY]).toBe("keep me");
  });
});

describe("invalidRecordsJson", () => {
  it("keeps the raw value so nothing is lost", () => {
    const text = invalidRecordsJson([{ key: "k", reason: "wrong-shape", value: { a: 1 } }]);
    expect((JSON.parse(text) as { value: unknown }[])[0]!.value).toEqual({ a: 1 });
  });
});
