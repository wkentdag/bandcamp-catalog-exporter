// @ts-check

import { loadMetadataCache, saveMetadataCache } from "./browser.js";
import { isBandcampUrl } from "./bandcamp-data.js";

/** @typedef {import('./bandcamp-data.js').Release} Release */
/** @typedef {import('./bandcamp-data.js').ReleaseMetadata} ReleaseMetadata */

/** @param {Release} release @param {ReleaseMetadata | undefined} metadata @returns {Release} */
export function withMetadata(release, metadata) {
  if (!metadata) return { ...release, visibility: "unknown", issue: "Details not loaded. Select to include." };
  return { ...release, title: metadata.releaseName, url: metadata.releaseUrl,
    artistName: metadata.artistName, releaseDate: metadata.releaseDate, tracklist: metadata.tracklist,
    visibility: metadata.visibility,
    issue: metadata.visibility === "unknown" ? "Visibility is unverified. Select to include." : undefined };
}

/** @param {Release} release @returns {boolean} */
export function needsReleaseDetails(release) {
  return !release.artistName || !release.url || release.releaseDate === undefined ||
    !Array.isArray(release.tracklist) || !release.visibility || release.visibility === "unknown";
}

/**
 * Reuse verified metadata from saved runs, without copying their download codes.
 * @param {import('./catalog.js').CatalogRun | null} run
 * @returns {Promise<void>}
 */
export async function cacheRunMetadata(run) {
  if (!run?.artist?.id || !Array.isArray(run.releases)) return;
  const origin = new URL(run.artist.origin);
  if (!isBandcampUrl(origin) || origin.origin !== run.artist.origin) return;
  const cache = await loadMetadataCache(run.artist.origin, run.artist.id) || { artist: run.artist, releases: {} };
  for (const item of run.releases) {
    if (cache.releases[item.release.id]) continue;
    const data = item.metadata || (item.row ? { ...item.row, visibility: item.release.visibility || "unknown" } : null);
    if (!data || !/^[at]\d+$/.test(item.release.id) || new URL(data.releaseUrl).origin !== run.artist.origin) continue;
    cache.releases[item.release.id] = {
      artistName: data.artistName, releaseName: data.releaseName, releaseUrl: data.releaseUrl,
      releaseDate: item.metadata?.releaseDate, tracklist: item.metadata?.tracklist,
      visibility: data.visibility === "unknown" ? item.release.visibility || "unknown" : data.visibility,
    };
  }
  if (Object.keys(cache.releases).length) await saveMetadataCache(cache);
}
