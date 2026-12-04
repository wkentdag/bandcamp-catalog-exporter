// @ts-check

import { decodeText, fetchBandcampText, isBandcampUrl } from "./bandcamp-data.js";
import { logDebug } from "./debug.js";

/** @typedef {import('./bandcamp-data.js').Artist} Artist */
/** @typedef {import('./bandcamp-data.js').ReleaseMetadata} ReleaseMetadata */

/** @param {string} bandId @param {string} origin @returns {Promise<Artist>} */
export async function readArtistJson(bandId, origin) {
  if (!/^\d+$/.test(bandId)) throw new Error("A Bandcamp account ID is required for JSON metadata.");
  const url = new URL("https://bandcamp.com/api/mobile/25/band_details");
  url.searchParams.set("band_id", bandId);
  const band = JSON.parse(await fetchBandcampText(url.href, { anonymous: true, timeoutMs: 60000 }));
  if (String(band?.id) !== bandId || typeof band.name !== "string" || !band.name.trim() ||
      typeof band.bandcamp_url !== "string" || new URL(band.bandcamp_url).origin !== origin) {
    throw new Error("JSON account metadata does not match the Tools account.");
  }
  return { id: bandId, name: decodeText(band.name), origin };
}

/**
 * Read by the account and release IDs from Tools. No release URL is needed.
 * Keep the public request anonymous so private status is not inferred from owner access.
 * @param {Artist} owner
 * @param {string} releaseId
 * @returns {Promise<ReleaseMetadata>}
 */
export async function readReleaseJson(owner, releaseId) {
  if (!/^\d+$/.test(owner.id) || !/^[at]\d+$/.test(releaseId)) {
    throw new Error("Valid account and release IDs are required for JSON metadata.");
  }
  logDebug(`JSON metadata request for ${releaseId} on account ${owner.id}.`);
  const url = new URL("https://bandcamp.com/api/mobile/25/tralbum_details");
  url.searchParams.set("band_id", owner.id);
  url.searchParams.set("tralbum_id", releaseId.slice(1));
  url.searchParams.set("tralbum_type", releaseId[0]);
  const data = JSON.parse(await fetchBandcampText(url.href, { anonymous: true, timeoutMs: 60000 }));
  if (!data || `${data.type}${data.id}` !== releaseId || String(data.band?.band_id) !== owner.id) {
    throw new Error("JSON metadata does not match the account and selected release.");
  }
  const artistName = data.tralbum_artist || data.band.name;
  if (typeof artistName !== "string" || !artistName.trim() || typeof data.title !== "string" ||
      !data.title.trim() || typeof data.bandcamp_url !== "string" || !Array.isArray(data.tracks) ||
      data.tracks.some((track) => !track || typeof track.title !== "string")) {
    throw new Error("JSON release metadata is incomplete.");
  }
  const releaseUrl = new URL(data.bandcamp_url);
  const path = releaseId[0] === "a" ? "/album/" : "/track/";
  if (!isBandcampUrl(releaseUrl) || releaseUrl.origin !== owner.origin || !releaseUrl.pathname.startsWith(path)) {
    throw new Error("The JSON release URL does not match the artist account.");
  }
  /** @type {import('./bandcamp-data.js').Visibility} */
  let visibility = "unknown";
  if (data.is_private === true || data.is_private === 1 || data.private === true || data.private === 1) visibility = "private";
  else if (data.is_preorder === true) visibility = "preorder";
  else if (data.is_preorder === false) visibility = "public";
  const date = typeof data.release_date === "number" && data.release_date > 0
    ? new Date(data.release_date * 1000) : null;
  return { artistName: decodeText(artistName), releaseName: decodeText(data.title), releaseUrl: releaseUrl.href,
    releaseDate: date && Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null,
    tracklist: data.tracks.map((track) => decodeText(track.title)), visibility };
}
