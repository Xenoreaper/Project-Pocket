// url.test.ts — tests for the tracking-parameter removal in url.ts.
import { describe, expect, it } from "vitest";
import { stripTrackingParams } from "./url";

/** Helper: run the stripper on a string and return the resulting string. */
function strip(raw: string): string {
  return stripTrackingParams(new URL(raw)).toString();
}

describe("stripTrackingParams", () => {
  it("removes si from a YouTube watch link but keeps v and t", () => {
    expect(strip("https://www.youtube.com/watch?v=abc123&t=42s&si=XyZ")).toBe(
      "https://www.youtube.com/watch?v=abc123&t=42s",
    );
  });

  it("removes si from youtu.be and shorts links", () => {
    expect(strip("https://youtu.be/abc123?si=XyZ&t=5")).toBe("https://youtu.be/abc123?t=5");
    expect(strip("https://www.youtube.com/shorts/abc123?si=XyZ")).toBe(
      "https://www.youtube.com/shorts/abc123",
    );
  });

  it("keeps si on other sites, where it may select content", () => {
    expect(strip("https://example.com/list?si=3")).toBe("https://example.com/list?si=3");
  });

  it("removes igshid from Instagram links", () => {
    expect(strip("https://www.instagram.com/p/Cabc/?igshid=MzRl")).toBe(
      "https://www.instagram.com/p/Cabc/",
    );
  });

  it("removes utm_* from newsletter links and keeps the content id", () => {
    expect(
      strip(
        "https://blog.example.com/post?id=7&utm_source=nl&utm_medium=email&UTM_Campaign=x&mc_cid=1&mc_eid=2",
      ),
    ).toBe("https://blog.example.com/post?id=7");
  });

  it("removes click ids from ad platforms", () => {
    expect(
      strip("https://shop.example.com/p?fbclid=1&gclid=2&dclid=3&msclkid=4&yclid=5&_ga=6"),
    ).toBe("https://shop.example.com/p");
    expect(strip("https://x.com/u/status/1?ref_src=twsrc")).toBe("https://x.com/u/status/1");
  });

  it("keeps Amazon-like ref parameters", () => {
    const url = "https://www.amazon.example/dp/B00X?ref=sr_1_1&th=1";
    expect(strip(url)).toBe(url);
  });

  it("keeps content-selecting parameters distinct (id, page, search)", () => {
    for (const url of [
      "https://example.com/item?id=1",
      "https://example.com/list?page=2",
      "https://example.com/search?q=soup&sort=new",
    ]) {
      expect(strip(url)).toBe(url);
    }
  });

  it("keeps the encoding of kept parameters", () => {
    expect(strip("https://example.com/s?q=a%20b&utm_source=x")).toBe(
      "https://example.com/s?q=a%20b",
    );
  });

  it("leaves URLs without a query untouched and drops an emptied query", () => {
    expect(strip("https://example.com/a")).toBe("https://example.com/a");
    expect(strip("https://example.com/a?utm_source=x")).toBe("https://example.com/a");
  });

  it("is idempotent", () => {
    const once = strip("https://www.youtube.com/watch?v=a&si=b&utm_x=1");
    expect(strip(once)).toBe(once);
  });
});
