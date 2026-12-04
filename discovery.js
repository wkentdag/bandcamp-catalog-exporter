// @ts-check

import { fetchBandcampText, parseArtist, parseRelease } from "./bandcamp-data.js";
import { loadMetadataCache, saveMetadataCache } from "./browser.js";
import { needsReleaseDetails, withMetadata } from "./metadata.js";
import { logDebug, logDebugError } from "./debug.js";
import { readReleaseJson } from "./metadata-api.js";

/** @typedef {import('./bandcamp-data.js').Artist} Artist */
/** @typedef {import('./bandcamp-data.js').Release} Release */

/** @param {string} html @param {string} origin @returns {Map<string, string>} */
function catalogLinks(html, origin) {
  const page = new DOMParser().parseFromString(html, "text/html");
  const links = new Map();
  for (const item of page.querySelectorAll(".music-grid-item[data-item-id]")) {
    const match = item.getAttribute("data-item-id")?.match(/^(album|track)-(\d+)$/);
    const href = item.querySelector("a[href]")?.getAttribute("href");
    if (!match || !href) continue;
    const url = new URL(href, origin);
    if (url.origin !== origin || !/^\/(album|track)\//.test(url.pathname)) continue;
    url.search = "";
    url.hash = "";
    links.set(`${match[1] === "album" ? "a" : "t"}${match[2]}`, url.href);
  }
  return links;
}

/**
 * Enrich only releases supplied by Tools. Public reads establish safe defaults;
 * authenticated reads can expose private release details to their owner.
 * @param {Artist} owner
 * @param {Release[]} allReleases
 * @param {(completed: number, total: number) => void} onProgress
 * @param {() => boolean} [isCurrent]
 * @param {boolean} [force]
 * @returns {Promise<Release[]>}
 */
export async function discoverReleases(owner, allReleases, onProgress, isCurrent = () => true, force = false) {
  const cache = await loadMetadataCache(owner.origin, owner.id) || { artist: owner, releases: {} };
  let releases = allReleases.filter((release) => force || needsReleaseDetails(withMetadata(release, cache.releases[release.id])));
  const total = releases.length;
  logDebug(`Release details: ${allReleases.length} releases on ${owner.origin}; ${total} need a read${force ? " (retry)" : ""}. Source: direct JSON, with HTML fallback.`);
  for (const release of allReleases) {
    if (cache.releases[release.id]) logDebug(`Saved metadata available for ${release.title} (${release.id})${needsReleaseDetails(withMetadata(release, cache.releases[release.id])) ? "; extra details needed" : "; no request needed"}.`);
  }
  if (!releases.length) {
    onProgress(allReleases.length, allReleases.length);
    return allReleases.map((release) => withMetadata(release, cache.releases[release.id]));
  }
  /** @type {Release[]} */
  const result = [];
  /** @type {Release[]} */
  const fallback = [];
  // Read IDs directly before attempting HTML catalog discovery.
  // Keep reads bounded for large catalogs without adding a request scheduler.
  for (let index = 0; index < releases.length; index += 4) {
    if (!isCurrent()) return allReleases;
    await Promise.all(releases.slice(index, index + 4).map(async (release) => {
      try {
        const metadata = await readReleaseJson(owner, release.id);
        if (!isCurrent()) return;
        cache.releases[release.id] = metadata;
        result.push(withMetadata(release, metadata));
        logDebug(`JSON metadata read for ${release.title} (${release.id}): visibility ${metadata.visibility}, date ${metadata.releaseDate || "unavailable"}, ${metadata.tracklist?.length || 0} tracks.`);
      } catch (error) {
        logDebugError(`JSON metadata failed for ${release.title} (${release.id}); HTML fallback is needed.`, error);
        fallback.push(release);
      }
    }));
    if (!isCurrent()) return allReleases;
    await saveMetadataCache(cache);
    onProgress(result.length, total);
  }
  releases = fallback;
  if (!releases.length) {
    const checked = new Map(result.map((release) => [release.id, release]));
    return allReleases.map((release) => checked.get(release.id) || withMetadata(release, cache.releases[release.id]));
  }
  logDebug(`Trying HTML fallback for ${releases.length} releases.`, "warn");
  const links = new Map(releases.filter((release) => release.url).map((release) => [release.id, release.url]));
  let timedOut = false;
  if (releases.some((release) => !links.has(release.id))) try {
    const html = await fetchBandcampText(`${owner.origin}/music`, { anonymous: true });
    for (const [id, url] of catalogLinks(html, owner.origin)) links.set(id, url);
    logDebug(`Public catalog: ${links.size} release URLs available.`);
  } catch (error) {
    logDebugError("Public catalog discovery failed.", error);
    timedOut = error instanceof Error && error.name === "TimeoutError";
  }
  if (!isCurrent()) return allReleases;
  // Only request the owner view if public entries do not cover the Tools list.
  if (!timedOut && releases.some((release) => !links.has(release.id))) {
    try {
      const html = await fetchBandcampText(`${owner.origin}/music`);
      for (const [id, url] of catalogLinks(html, owner.origin)) links.set(id, url);
    } catch (error) {
      logDebugError("Signed-in catalog discovery failed.", error);
      // Missing entries remain visible as unverified, with no default selection.
    }
  }
  for (let index = 0; index < releases.length; index += 4) {
    if (!isCurrent()) return allReleases;
    onProgress(result.length, total);
    const group = await Promise.all(releases.slice(index, index + 4).map(async (release) => {
      const url = links.get(release.id);
      if (!url) {
        logDebug(`No URL found for ${release.title} (${release.id}). Its release page cannot be read.`, "warn");
        return { ...release, visibility: /** @type {const} */ ("unknown"),
          issue: timedOut ? "Release details timed out. Select to include." : "Release page not found. Details are unverified." };
      }
      try {
        /** @param {boolean} anonymous */
        async function readMetadata(anonymous) {
          const html = await fetchBandcampText(url, { anonymous });
          if (parseArtist(html, owner.origin).id !== owner.id) throw new Error("Release belongs to another account.");
          return parseRelease(html, release.id, owner.origin, anonymous);
        }
        let metadata;
        try {
          metadata = await readMetadata(true);
        } catch (error) {
          if (error instanceof Error && error.name === "TimeoutError") throw error;
          logDebugError(`Public metadata failed for ${release.title} (${release.id}); trying the signed-in page.`, error);
          metadata = await readMetadata(false);
        }
        cache.releases[release.id] = metadata;
        logDebug(`Metadata read for ${release.title} (${release.id}): visibility ${metadata.visibility}, date ${metadata.releaseDate || "unavailable"}, ${metadata.tracklist?.length || 0} tracks.`);
        return withMetadata(release, metadata);
      } catch (error) {
        logDebugError(`Release details failed for ${release.title} (${release.id}).`, error);
        // A failed refresh must not discard details that were already verified.
        return { ...withMetadata(release, cache.releases[release.id]), url,
          issue: error instanceof Error ? error.message : "Release details are unavailable." };
      }
    }));
    result.push(...group);
    if (isCurrent()) await saveMetadataCache(cache);
  }
  onProgress(allReleases.length, allReleases.length);
  const checked = new Map(result.map((release) => [release.id, release]));
  return allReleases.map((release) => checked.get(release.id) || withMetadata(release, cache.releases[release.id]));
}
