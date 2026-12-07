// @ts-check

import { logDebug, logDebugError } from "./debug.js";
import { requireHostAccess } from "./browser.js";

/** @typedef {"public" | "private" | "preorder" | "unknown"} Visibility */
/** @typedef {{ id: string, title: string, type: "album" | "track", url?: string, artistName?: string, releaseDate?: string | null, tracklist?: string[], visibility?: Visibility, issue?: string }} Release */
/** @typedef {{ name: string, releaseUrl: string, rowIndex: number, total: number, redeemed: number, remaining: number, redeemedUrl?: string | null }} BatchSummary */
/** @typedef {{ origin: string, balance: number | null, releases: Release[], excludedTracks: number, unsupported: string[], batchCount: number, batches?: BatchSummary[], driverVersion?: number }} ToolsSnapshot */
/** @typedef {{ id: string, name: string, origin: string, profileUrl?: string }} Artist */
/** @typedef {{ name: string, releaseUrl: string, exportUrl: string, bandId: string, batchId: string, redeemedUrl?: string | null }} Batch */
/** @typedef {{ origin: string, releaseId: string, groupName: string, runId: string, allowUnknownBalance?: boolean }} GenerationRequest */
/** @typedef {{ artistName: string, releaseName: string, releaseUrl: string, releaseDate?: string | null, tracklist?: string[], visibility: Visibility }} ReleaseMetadata */
/** @typedef {{ artist: Artist, releases: Record<string, ReleaseMetadata> }} MetadataCache */

/**
 * Count only selected releases and validate supplied codes without redeeming them.
 * @param {Release[]} releases
 * @param {Record<string, string>} codes
 * @returns {{ supplied: number, required: number, invalidIds: string[], duplicateIds: string[], error: string | null }}
 */
export function summarizeCodes(releases, codes) {
  let supplied = 0;
  const invalidIds = [];
  const duplicates = new Set();
  const seen = new Map();
  for (const release of releases) {
    const code = (codes[release.id] || "").trim();
    if (!code) continue;
    supplied++;
    if (!/^[a-z0-9]{4}-[a-z0-9]{4}$/i.test(code)) invalidIds.push(release.id);
    const key = code.toLowerCase();
    if (seen.has(key)) {
      duplicates.add(seen.get(key));
      duplicates.add(release.id);
    } else seen.set(key, release.id);
  }
  return { supplied, required: (releases.length - supplied) * 100,
    invalidIds, duplicateIds: [...duplicates],
    error: invalidIds.length ? "Enter supplied codes in xxxx-xxxx format."
      : duplicates.size ? "Two selected releases have the same supplied code." : null };
}

/** @param {string} value @returns {string} */
export function decodeText(value) {
  const text = document.createElement("textarea");
  // Escape literal markup while letting the browser decode character references.
  text.innerHTML = value.replaceAll("<", "&lt;");
  return text.value;
}

/** @param {Batch} batch @param {Artist} owner @returns {void} */
export function checkBatchOwner(batch, owner) {
  if (batch.bandId !== owner.id) throw new Error("This code group belongs to a different Bandcamp account.");
  if (new URL(batch.releaseUrl).origin !== owner.origin) {
    throw new Error("This code group's release link uses a different domain from the Tools page.");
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
  return { id, name: decodeText(band.name), origin };
}

/**
 * Read the native single-column export after its metadata preamble.
 * Keep codes in memory for the user's CSV; do not redeem them.
 * @param {string} text
 * @param {boolean} [allowEmpty]
 * @returns {{ codes: string[], redemptionUrl: string, batchName: string }}
 */
export function parseCodeExport(text, allowEmpty = false) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trim());
  const unquote = (/** @type {string} */ line) => line.replace(/^"(.*)"$/, "$1");
  const header = lines.findIndex((line) => unquote(line) === "code");
  if (header < 0) throw new Error("The download did not contain the expected code column. Check your Bandcamp login.");
  const nameLine = lines.slice(0, header).map(unquote).find((line) => line.startsWith("name of code set:"));
  const batchName = nameLine?.slice("name of code set:".length).trim() || "";

  const codes = [];
  for (const line of lines.slice(header + 1)) {
    if (!line) continue;
    if (!/^[a-z0-9]{4}-[a-z0-9]{4}$/i.test(unquote(line))) {
      throw new Error("The code export has an unexpected format.");
    }
    codes.push(unquote(line));
  }
  if (!codes.length && !allowEmpty) throw new Error("The batch export contains no codes.");

  const redemptionUrl = lines.slice(0, header).find((line) => /^https:\/\//.test(line));
  if (!redemptionUrl) throw new Error("The batch export has no redemption URL.");
  const url = new URL(redemptionUrl);
  if (!isBandcampUrl(url) || url.pathname !== "/yum" || url.search || url.hash) {
    throw new Error("The batch export has an unexpected redemption URL.");
  }
  return { codes, redemptionUrl: url.href, batchName };
}

/** @param {string} text @returns {Set<string>} */
export function parseRedeemedCodes(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trim());
  const firstColumn = (/** @type {string} */ line) => line.split(",")[0].replace(/^"(.*)"$/, "$1").trim();
  const header = lines.findIndex((line) => /^"?code"?,\s*"?redemption date"?$/i.test(line));
  if (header < 0) throw new Error("The redeemed-code export has an unexpected header.");
  const result = new Set();
  for (const line of lines.slice(header + 1)) {
    if (!line) continue;
    const code = firstColumn(line);
    if (!/^[a-z0-9]{4}-[a-z0-9]{4}$/i.test(code)) throw new Error("The redeemed-code export has an unexpected code format.");
    result.add(code.toLowerCase());
  }
  return result;
}

/**
 * Match public release metadata to the selected Tools option.
 * @param {string} html
 * @param {string} releaseId
 * @param {string} origin
 * @param {boolean} [publicPage]
 * @returns {ReleaseMetadata}
 */
export function parseRelease(html, releaseId, origin, publicPage = false) {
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
  /** @type {Visibility} */
  let visibility = "unknown";
  if (release.current.private === true || release.current.private === 1) visibility = "private";
  else if (release.is_preorder === true || release.album_is_preorder === true) visibility = "preorder";
  else if (publicPage && release.is_preorder === false && release.album_is_preorder === false) visibility = "public";
  const date = new Date(release.current.release_date || release.album_release_date || "");
  const releaseDate = Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null;
  const tracklist = Array.isArray(release.trackinfo) ? release.trackinfo
    .filter((track) => typeof track.title === "string")
    .map((track) => decodeText(track.title)) : [];
  return { artistName: decodeText(release.artist), releaseName: decodeText(release.current.title),
    releaseUrl: url.href, releaseDate, tracklist, visibility };
}

/** @param {URL} url @returns {boolean} */
export function isBandcampUrl(url) {
  return url.protocol === "https:" && !url.username && !url.password &&
    (url.hostname === "bandcamp.com" || url.hostname.endsWith(".bandcamp.com"));
}

/**
 * Fetch only Bandcamp resources and detect login redirects.
 * @param {string} address
 * @param {{ anonymous?: boolean, timeoutMs?: number }} [options]
 * @returns {Promise<string>}
 */
export async function fetchBandcampText(address, { anonymous = false, timeoutMs = 15000 } = {}) {
  const url = new URL(address);
  if (!isBandcampUrl(url)) throw new Error("Expected an HTTPS Bandcamp URL.");
  // Query parameters and response bodies can contain private data.
  const target = `${url.origin}${url.pathname}`;
  const started = performance.now();
  let status = "no response";
  logDebug(`GET ${target} (${anonymous ? "anonymous" : "signed-in"}; timeout ${timeoutMs} ms).`);
  try {
    await requireHostAccess(url.origin);
    const response = await fetch(url.href, {
      credentials: anonymous ? "omit" : "include",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = `HTTP ${response.status}`;
    const text = await response.text();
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
    logDebug(`GET ${target} completed: ${status}, ${Math.round(performance.now() - started)} ms, ${text.length} characters.`);
    return text;
  } catch (error) {
    let failure = error;
    if (error && typeof error === "object" && "name" in error &&
        (error.name === "TimeoutError" || error.name === "AbortError")) {
      const timeout = new Error(`Bandcamp took too long to load ${url.pathname === "/" ? "the artist page" : url.pathname}.`);
      timeout.name = "TimeoutError";
      failure = timeout;
    }
    logDebugError(`GET ${target} failed: ${status}, ${Math.round(performance.now() - started)} ms.`, failure);
    throw failure;
  }
}
