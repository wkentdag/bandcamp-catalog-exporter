// @ts-check

/** @typedef {{ id: string, title: string, type: "album" | "track" }} Release */
/** @typedef {{ origin: string, balance: number | null, releases: Release[], excludedTracks: number, unsupported: string[], batchCount: number }} ToolsSnapshot */
/** @typedef {{ id: string, name: string, origin: string }} Artist */
/** @typedef {{ name: string, releaseUrl: string, exportUrl: string, bandId: string, batchId: string }} Batch */

/**
 * Read the artist identity from a public page, not the Tools page.
 * @param {string} html
 * @param {string} origin
 * @returns {Artist}
 */
export function parseArtist(html, origin) {
  const page = new DOMParser().parseFromString(html, "text/html");
  const raw = page.querySelector("[data-band]")?.getAttribute("data-band");
  if (!raw) throw new Error("Artist metadata was not found. Label accounts are not verified yet.");

  const band = JSON.parse(raw);
  const id = String(band.id ?? "");
  if (!/^\d+$/.test(id) || typeof band.name !== "string" || !band.name.trim()) {
    throw new Error("Bandcamp returned incomplete artist metadata.");
  }
  return { id, name: band.name, origin };
}

/**
 * Inspect the native single-column export after its metadata preamble.
 * Return counts and metadata; do not retain or display actual codes.
 * @param {string} text
 * @returns {{ count: number, redemptionUrl: string }}
 */
export function inspectCodeExport(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trim());
  const unquote = (/** @type {string} */ line) => line.replace(/^"(.*)"$/, "$1");
  const header = lines.findIndex((line) => unquote(line) === "code");
  if (header < 0) throw new Error("The download did not contain the expected code column. Check your Bandcamp login.");

  let count = 0;
  for (const line of lines.slice(header + 1)) {
    if (!line) continue;
    if (!/^[a-z0-9]{4}-[a-z0-9]{4}$/i.test(unquote(line))) {
      throw new Error("The code export has an unexpected format.");
    }
    count++;
  }
  if (!count) throw new Error("The batch export contains no codes.");

  const redemptionUrl = lines.slice(0, header).find((line) => /^https:\/\//.test(line));
  if (!redemptionUrl) throw new Error("The batch export has no redemption URL.");
  const url = new URL(redemptionUrl);
  if (!isBandcampUrl(url) || url.pathname !== "/yum" || url.search || url.hash) {
    throw new Error("The batch export has an unexpected redemption URL.");
  }
  return { count, redemptionUrl: url.href };
}

/** @param {URL} url @returns {boolean} */
export function isBandcampUrl(url) {
  return url.protocol === "https:" && !url.username && !url.password &&
    (url.hostname === "bandcamp.com" || url.hostname.endsWith(".bandcamp.com"));
}

/**
 * Fetch only Bandcamp resources and detect login redirects.
 * @param {string} address
 * @returns {Promise<string>}
 */
export async function fetchBandcampText(address) {
  const url = new URL(address);
  if (!isBandcampUrl(url)) throw new Error("Expected an HTTPS Bandcamp URL.");
  const response = await fetch(url.href, {
    credentials: "include",
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  const finalUrl = new URL(response.url);
  if (!isBandcampUrl(finalUrl) || finalUrl.pathname.startsWith("/login")) {
    throw new Error("Sign in to Bandcamp, reload the Tools page, and read the account again.");
  }
  if (!response.ok) throw new Error(`Bandcamp returned HTTP ${response.status}.`);
  // An artist homepage can redirect to its featured release.
  const featuredRelease = url.pathname === "/" &&
    /^\/(album|track)\/[^/]+\/?$/.test(finalUrl.pathname);
  if (finalUrl.origin !== url.origin || (finalUrl.pathname !== url.pathname && !featuredRelease)) {
    throw new Error(`Bandcamp redirected to an unexpected page: ${finalUrl.origin}${finalUrl.pathname}`);
  }
  return response.text();
}
