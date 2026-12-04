// @ts-check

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
