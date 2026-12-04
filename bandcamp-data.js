// @ts-check

/** @typedef {{ id: string, title: string, type: "album" | "track" }} Release */
/** @typedef {{ origin: string, balance: number | null, releases: Release[], excludedTracks: number, unsupported: string[], batchCount: number }} ToolsSnapshot */
/** @typedef {{ id: string, name: string, origin: string }} Artist */
/** @typedef {{ name: string, releaseUrl: string, exportUrl: string, bandId: string, batchId: string }} Batch */
/** @typedef {{ origin: string, releaseId: string, groupName: string }} GenerationRequest */

/** @param {Batch} batch @param {Artist} owner @returns {void} */
export function checkBatchOwner(batch, owner) {
  if (batch.bandId !== owner.id || new URL(batch.releaseUrl).origin !== owner.origin) {
    throw new Error("This batch does not match the artist account. Label accounts are not verified yet.");
  }
  const url = new URL(batch.exportUrl);
  if (url.origin !== "https://bandcamp.com" || url.pathname !== "/download_codes.csv" ||
      url.searchParams.get("band_id") !== owner.id || url.searchParams.get("id") !== batch.batchId) {
    throw new Error("The batch export URL does not match the account and batch.");
  }
}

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
 * Read the native single-column export after its metadata preamble.
 * Keep codes in memory for the user's CSV; do not redeem them.
 * @param {string} text
 * @returns {{ codes: string[], redemptionUrl: string }}
 */
export function parseCodeExport(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trim());
  const unquote = (/** @type {string} */ line) => line.replace(/^"(.*)"$/, "$1");
  const header = lines.findIndex((line) => unquote(line) === "code");
  if (header < 0) throw new Error("The download did not contain the expected code column. Check your Bandcamp login.");

  const codes = [];
  for (const line of lines.slice(header + 1)) {
    if (!line) continue;
    if (!/^[a-z0-9]{4}-[a-z0-9]{4}$/i.test(unquote(line))) {
      throw new Error("The code export has an unexpected format.");
    }
    codes.push(unquote(line));
  }
  if (!codes.length) throw new Error("The batch export contains no codes.");

  const redemptionUrl = lines.slice(0, header).find((line) => /^https:\/\//.test(line));
  if (!redemptionUrl) throw new Error("The batch export has no redemption URL.");
  const url = new URL(redemptionUrl);
  if (!isBandcampUrl(url) || url.pathname !== "/yum" || url.search || url.hash) {
    throw new Error("The batch export has an unexpected redemption URL.");
  }
  return { codes, redemptionUrl: url.href };
}

/**
 * Match public release metadata to the selected Tools option.
 * @param {string} html
 * @param {string} releaseId
 * @param {string} origin
 * @returns {{ artistName: string, releaseName: string, releaseUrl: string }}
 */
export function parseRelease(html, releaseId, origin) {
  const page = new DOMParser().parseFromString(html, "text/html");
  const raw = page.querySelector("[data-tralbum]")?.getAttribute("data-tralbum");
  if (!raw) throw new Error("Release metadata was not found.");
  const release = JSON.parse(raw);
  const type = release.current?.type;
  const id = type === "album" ? `a${release.id}` : type === "track" ? `t${release.id}` : "";
  if (id !== releaseId) throw new Error("The generated batch does not match the selected release.");
  if (typeof release.artist !== "string" || !release.artist.trim() ||
      typeof release.current.title !== "string" || !release.current.title.trim() ||
      typeof release.url !== "string") {
    throw new Error("The release metadata is incomplete.");
  }
  const url = new URL(release.url, origin);
  if (!isBandcampUrl(url) || url.origin !== origin || !/^\/(album|track)\//.test(url.pathname)) {
    throw new Error("The release URL does not match the artist account.");
  }
  return { artistName: release.artist, releaseName: release.current.title, releaseUrl: url.href };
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
    throw new Error("Sign in to Bandcamp, reload Tools, then click Scan catalog.");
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
