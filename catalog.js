// @ts-check

import { readTools, generateBatch, saveExportRun, loadMetadataCache, requireHostAccess } from "./browser.js";
import { checkBatchOwner, parseArtist, parseRelease, parseCodeExport, fetchBandcampText, summarizeCodes } from "./bandcamp-data.js";
import { discoverReleases } from "./discovery.js";
import { readReleaseJson } from "./metadata-api.js";
import { logDebugError } from "./debug.js";

/** @typedef {import('./bandcamp-data.js').Artist} Artist */
/** @typedef {import('./bandcamp-data.js').Release} Release */
/** @typedef {import('./bandcamp-data.js').Batch} Batch */
/** @typedef {import('./csv.js').ExportRow} ExportRow */
/** @typedef {{ tabId: number, artist: Artist, snapshot: import('./bandcamp-data.js').ToolsSnapshot, allowUnknownBalance?: boolean, suppliedCodes?: Record<string, string> }} ExportContext */
/** @typedef {{ release: Release, groupName: string, suppliedCode?: string | null, status: "pending" | "generating" | "reading" | "complete" | "error", batch: Batch | null, metadata?: import('./bandcamp-data.js').ReleaseMetadata | null, row: ExportRow | null, error: string | null }} ReleaseProgress */
/** @typedef {{ id: string, artist: Artist, tabId: number, startedAt: string, updatedAt: string, status: "running" | "complete" | "failed", balance: number | null, allowUnknownBalance: boolean, releases: ReleaseProgress[], error: string | null }} CatalogRun */

/**
 * Read a batch that already exists. This path never generates codes.
 * @param {ReleaseProgress} item
 * @param {Artist} owner
 * @returns {Promise<ExportRow>}
 */
async function readGeneratedRow(item, owner) {
  if (!item.batch) throw new Error("The saved batch identity is missing.");
  const batch = item.batch;
  checkBatchOwner(batch, owner);
  if (batch.name !== item.groupName) throw new Error("The saved batch name does not match the export.");
  if (!item.metadata) {
    try {
      item.metadata = await readReleaseJson(owner, item.release.id);
    } catch (error) {
      logDebugError(`JSON metadata failed while reading saved batch for ${item.release.id}; trying HTML.`, error);
      const html = await fetchBandcampText(batch.releaseUrl);
      if (parseArtist(html, owner.origin).id !== owner.id) throw new Error("Release belongs to another account.");
      item.metadata = parseRelease(html, item.release.id, owner.origin);
    }
  }
  const metadata = item.metadata;
  if (new URL(metadata.releaseUrl).origin !== owner.origin ||
      new URL(metadata.releaseUrl).pathname !== new URL(batch.releaseUrl).pathname) {
    throw new Error("The batch URL does not match the selected release.");
  }
  // CSV reads can be slower than public pages; allow a minute for the existing file.
  const codes = parseCodeExport(await fetchBandcampText(batch.exportUrl, { timeoutMs: 60000 }));
  if (codes.batchName && codes.batchName !== item.groupName) throw new Error("The downloaded CSV does not match the saved batch.");
  if (new URL(codes.redemptionUrl).origin !== owner.origin) {
    throw new Error("The redemption URL does not match the artist account.");
  }
  return { artistName: metadata.artistName, releaseName: metadata.releaseName,
    releaseUrl: metadata.releaseUrl, code: codes.codes[0], redemptionUrl: codes.redemptionUrl };
}

/** @param {CatalogRun} run @returns {ReleaseProgress | null} */
export function retryableDownload(run) {
  if (run.status !== "failed" || !Array.isArray(run.releases)) return null;
  return run.releases.find((item) => item.batch && !item.row) || null;
}

/**
 * Recover only a known batch's download. Leave unprocessed releases untouched.
 * @param {CatalogRun} run
 * @param {(run: CatalogRun) => void} onProgress
 * @returns {Promise<void>}
 */
export async function retryBatchDownload(run, onProgress) {
  const item = retryableDownload(run);
  if (!item) throw new Error("No saved batch is available to retry.");
  item.status = "reading";
  item.error = null;
  run.error = null;
  run.updatedAt = new Date().toISOString();
  await saveExportRun(run);
  onProgress(run);
  try {
    item.row = await readGeneratedRow(item, run.artist);
    item.status = "complete";
    run.status = run.releases.every((release) => release.status === "complete") ? "complete" : "failed";
    run.error = run.status === "complete" ? null : "Download recovered. Other releases remain unprocessed.";
  } catch (error) {
    item.status = "error";
    item.error = error instanceof Error ? error.message : "Could not read the saved batch.";
    run.error = `${item.release.title}: ${item.error}`;
  }
  run.updatedAt = new Date().toISOString();
  await saveExportRun(run);
  onProgress(run);
}

/**
 * Export a fixed catalog snapshot in order. Never retry generation here.
 * Save each operation before it can consume codes and each confirmed result.
 * @param {ExportContext} context
 * @param {(run: CatalogRun) => void} onProgress
 * @returns {Promise<CatalogRun>}
 */
export async function exportCatalog(context, onProgress) {
  if (!context.snapshot.releases.length) throw new Error("No releases are available to export.");
  const summary = summarizeCodes(context.snapshot.releases, context.suppliedCodes || {});
  if (summary.error) throw new Error(summary.error);
  const id = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  /** @type {CatalogRun} */
  const run = {
    id, artist: context.artist, tabId: context.tabId,
    startedAt: now, updatedAt: now, status: "running",
    balance: context.snapshot.balance, error: null,
    allowUnknownBalance: context.allowUnknownBalance === true,
    releases: context.snapshot.releases.map((release) => ({
      release: { ...release }, groupName: `catalog-export-${id}-${release.id}`,
      suppliedCode: (context.suppliedCodes?.[release.id] || "").trim() || null,
      status: "pending", batch: null, metadata: null, row: null, error: null,
    })),
  };

  async function persist() {
    run.updatedAt = new Date().toISOString();
    await saveExportRun(run);
    onProgress(run);
  }

  await persist();
  for (const item of run.releases) {
    try {
      const before = await readTools(context.tabId);
      if (before.origin !== run.artist.origin) throw new Error("The Bandcamp account changed.");
      if (!item.suppliedCode && ((before.balance === null && !run.allowUnknownBalance) || (before.balance !== null && before.balance < 100))) {
        throw new Error("Fewer than 100 codes remain, or the allowance could not be read.");
      }
      if (!before.releases.some((release) => release.id === item.release.id)) {
        throw new Error("The release is no longer available in the catalog.");
      }
      const cached = await loadMetadataCache(run.artist.origin, run.artist.id);
      let metadata = cached?.releases[item.release.id] || null;
      let owner = cached?.artist || run.artist;
      // Reuse verified metadata bound to this account and release ID.
      // Resolve uncached metadata before consuming a new batch's allowance.
      if (!metadata) {
        try {
          metadata = await readReleaseJson(run.artist, item.release.id);
        } catch (error) {
          logDebugError(`JSON metadata failed before export for ${item.release.id}; trying HTML.`, error);
          const identityPage = item.release.url || run.artist.profileUrl || `${run.artist.origin}/`;
          const identityHtml = await fetchBandcampText(identityPage);
          owner = parseArtist(identityHtml, run.artist.origin);
          if (owner.id !== run.artist.id) throw new Error("The artist identity changed.");
          if (item.release.url) metadata = parseRelease(identityHtml, item.release.id, run.artist.origin);
        }
      }
      run.artist.name = owner.name;
      if (metadata) {
        if (new URL(metadata.releaseUrl).origin !== run.artist.origin) throw new Error("Cached metadata belongs to another account.");
        if (item.release.visibility === "public" && (metadata.visibility === "private" || metadata.visibility === "preorder")) {
          throw new Error("Release visibility changed. Scan again and review the selection.");
        }
      }
      if (item.suppliedCode && !metadata) {
        // A supplied code must never cause generation merely to discover a URL.
        const [details] = await discoverReleases(owner, [item.release], () => {});
        if (!details?.url) throw new Error("Release URL is unavailable. Scan again after its details load.");
        metadata = (await loadMetadataCache(run.artist.origin, run.artist.id))?.releases[item.release.id] || null;
        if (!metadata) {
          const html = await fetchBandcampText(details.url);
          if (parseArtist(html, run.artist.origin).id !== run.artist.id) throw new Error("Release belongs to another account.");
          metadata = parseRelease(html, item.release.id, run.artist.origin);
        }
      }
      item.metadata = metadata;
      run.balance = before.balance;
      if (item.suppliedCode) {
        if (!metadata) throw new Error("Release metadata is unavailable for the supplied code.");
        item.status = "reading";
        await persist();
        item.row = { artistName: metadata.artistName, releaseName: metadata.releaseName,
          releaseUrl: metadata.releaseUrl, code: item.suppliedCode,
          redemptionUrl: new URL("/yum", run.artist.origin).href };
        item.status = "complete";
        await persist();
        continue;
      }
      // Check CSV access before spending the allowance on a new batch.
      await requireHostAccess("https://bandcamp.com");
      item.status = "generating";
      await persist();

      const result = await generateBatch(context.tabId, {
        origin: run.artist.origin, releaseId: item.release.id, groupName: item.groupName,
        allowUnknownBalance: run.allowUnknownBalance,
      });
      item.batch = result.batch;
      run.balance = result.balance;
      item.status = "reading";
      await persist();
      item.row = await readGeneratedRow(item, run.artist);
      item.status = "complete";
      await persist();
    } catch (error) {
      const stage = item.status;
      item.status = "error";
      item.error = error instanceof Error ? error.message : "Could not export this release.";
      run.status = "failed";
      run.error = `${item.release.title}: ${item.error}`;
      if (!item.suppliedCode && (stage === "generating" || stage === "reading")) {
        run.error += ` Check Bandcamp for batch “${item.groupName}” before trying again.`;
      }
      try {
        await persist();
      } catch {
        run.error += " The latest progress could not be saved.";
        onProgress(run);
      }
      return run;
    }
  }
  run.status = "complete";
  await persist();
  return run;
}
