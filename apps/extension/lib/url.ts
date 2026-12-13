// url.ts — pure helpers that remove tracking parameters from a page URL.
//
// Used by `normalizeUrl` in storage.ts, which decides whether two saved URLs are
// "the same page". No browser APIs here, so it is trivial to unit-test.
//
// Policy: remove only parameters on an explicit deny list (below). Everything
// else (`v`, `t`, `id`, `page`, `q`, a bare `ref`, ...) stays, because it can
// select different content. When in doubt a parameter is kept: a missed
// duplicate is harmless, a wrongly merged page loses content.

/** Parameter names that are always tracking noise, on every site (lower case). */
const TRACKING_PARAMS: ReadonlySet<string> = new Set([
  "fbclid", // Facebook
  "gclid", // Google Ads
  "gclsrc",
  "dclid", // Google Display
  "msclkid", // Microsoft Ads
  "yclid", // Yandex
  "twclid", // X / Twitter
  "ttclid", // TikTok
  "li_fat_id", // LinkedIn
  "mc_cid", // Mailchimp campaign
  "mc_eid", // Mailchimp recipient
  "igshid", // Instagram share
  "igsh", // Instagram share (newer name)
  "ref_src", // X / Twitter referrer
  "ref_url",
  "_ga", // Google Analytics
  "_gl",
  "_hsenc", // HubSpot
  "_hsmi",
  "mkt_tok", // Marketo
  "oly_enc_id", // Omeda newsletters
  "vero_id",
]);

/** Prefixes that mark a whole family of tracking parameters (lower case). */
const TRACKING_PREFIXES: readonly string[] = ["utm_"];

/** Hosts where the share parameter `si` is tracking (YouTube share links). */
const SI_HOSTS: ReadonlySet<string> = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);

/**
 * Decide whether one query parameter is tracking noise.
 *
 * @param name parameter name as it appears in the URL
 * @param host lower-case host name of the URL (`si` is only removed on YouTube)
 * @returns true when the parameter may be removed
 */
export function isTrackingParam(name: string, host: string): boolean {
  // Names are not percent-decoded: an encoded name is kept, which is the safe side.
  const key = name.toLowerCase();
  if (TRACKING_PARAMS.has(key)) return true;
  if (TRACKING_PREFIXES.some((prefix) => key.startsWith(prefix))) return true;
  return key === "si" && SI_HOSTS.has(host.toLowerCase());
}

/**
 * Remove tracking parameters from a URL's query string. Idempotent.
 *
 * We filter the raw query text instead of using `URLSearchParams`, because
 * re-serialising would re-encode the parameters we keep (e.g. `%20` -> `+`).
 *
 * @param url parsed URL; modified in place
 * @returns the same URL object, for chaining
 */
export function stripTrackingParams(url: URL): URL {
  if (!url.search) return url;
  const kept = url.search
    .slice(1) // drop the leading "?"
    .split("&")
    .filter((pair) => pair !== "" && !isTrackingParam(pair.split("=")[0] ?? "", url.hostname));
  // Assigning "" removes the "?" completely, so no dangling question mark remains.
  url.search = kept.join("&");
  return url;
}
