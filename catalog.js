// @ts-check

import { readTools, readBatchInventory, readCodeBatch, generateBatch, saveExportRun, loadExportRun, loadMetadataCache, requireHostAccess } from "./browser.js";
import { checkBatchOwner, parseArtist, parseRelease, parseCodeExport, fetchBandcampText, summarizeCodes } from "./bandcamp-data.js";
import { discoverReleases } from "./discovery.js";
import { readReleaseJson } from "./metadata-api.js";
import { logDebug, logDebugError } from "./debug.js";
import { withRunLock } from "./run-lock.js";
import { checkExistingCode } from "./existing-codes.js";

/** @typedef {import('./bandcamp-data.js').Artist} Artist */
/** @typedef {import('./bandcamp-data.js').Release} Release */
/** @typedef {import('./bandcamp-data.js').Batch} Batch */
/** @typedef {import('./csv.js').ExportRow} ExportRow */
/** @typedef {{ tabId: number, artist: Artist, snapshot: import('./bandcamp-data.js').ToolsSnapshot, allowUnknownBalance?: boolean, suppliedCodes?: Record<string, string> }} ExportContext */
/** @typedef {{ release: Release, groupName: string, suppliedCode?: string | null, generationAttempted?: boolean, generationDispatched?: boolean, status: "pending" | "generating" | "reading" | "complete" | "error", batch: Batch | null, metadata?: import('./bandcamp-data.js').ReleaseMetadata | null, row: ExportRow | null, error: string | null }} ReleaseProgress */
/** @typedef {{ id: string, revision?: number, artist: Artist, tabId: number, startedAt: string, updatedAt: string, status: "running" | "paused" | "complete" | "failed", balance: number | null, allowUnknownBalance: boolean, releases: ReleaseProgress[], error: string | null }} CatalogRun */
/** @typedef {{ shouldStop?: () => boolean }} RunControl */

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
  if (run.status === "complete" || !Array.isArray(run.releases)) return null;
  return run.releases.find((item) => item.batch && !item.row) || null;
}

/**
 * Recover only a known batch's download. Leave unprocessed releases untouched.
 * @param {CatalogRun} saved
 * @param {(run: CatalogRun) => void} onProgress
 * @returns {Promise<CatalogRun>}
 */
export function retryBatchDownload(saved, onProgress) {
  return withRunLock(async () => {
    const run = await loadExportRun();
    if (!run || run.id !== saved.id) throw new Error("The saved export changed. Reload the exporter.");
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
      run.status = run.releases.every((release) => release.row) ? "complete" : "paused";
      run.error = run.status === "complete" ? null : "Download recovered. Other releases remain unprocessed.";
    } catch (error) {
      item.status = "error";
      item.error = error instanceof Error ? error.message : "Could not read the saved batch.";
      run.status = "failed";
      run.error = `${item.release.title}: ${item.error}`;
    }
    run.updatedAt = new Date().toISOString();
    await saveExportRun(run);
    onProgress(run);
    return run;
  });
}

/**
 * Export a fixed catalog snapshot in order. Reconcile before any retry.
 * Save each operation before it can consume codes and each confirmed result.
 * @param {ExportContext} context
 * @param {(run: CatalogRun) => void} onProgress
 * @param {RunControl} [control]
 * @returns {Promise<CatalogRun>}
 */
export function exportCatalog(context, onProgress, control = {}) {
  return withRunLock(async () => {
    if (!context.snapshot.releases.length) throw new Error("No releases are available to export.");
    const summary = summarizeCodes(context.snapshot.releases, context.suppliedCodes || {});
    if (summary.error) throw new Error(summary.error);
    const timestamp = Date.now();
    const suffix = crypto.randomUUID().slice(0, 8);
    const id = `${timestamp}-${suffix}`;
    const now = new Date(timestamp).toISOString();
    /** @type {CatalogRun} */
    const run = {
      id, artist: context.artist, tabId: context.tabId,
      startedAt: now, updatedAt: now, status: "running",
      balance: context.snapshot.balance, error: null,
      allowUnknownBalance: context.allowUnknownBalance === true,
      releases: context.snapshot.releases.map((release, index) => {
        // The group name has second precision, so give each release its own second.
        const [date, time] = new Date(timestamp + index * 1000).toISOString().slice(0, 19).split("T");
        return {
          release: { ...release },
          groupName: `catalog-export-${date}-${time.replaceAll(":", "")}-${suffix}`,
          suppliedCode: (context.suppliedCodes?.[release.id] || "").trim() || null,
          generationAttempted: false, generationDispatched: false,
          status: "pending", batch: null, metadata: null, row: null, error: null,
        };
      }),
    };
    await saveExportRun(run, true);
    return processRun(run, onProgress, control);
  });
}

/** @param {string} runId @param {number} tabId @param {(run: CatalogRun) => void} onProgress @param {RunControl} [control] */
export function resumeCatalog(runId, tabId, onProgress, control = {}) {
  return withRunLock(async () => {
    const run = await loadExportRun();
    if (!run || run.id !== runId) throw new Error("The saved export changed. Reload the exporter.");
    if (run.status === "complete") return run;
    run.tabId = tabId;
    return processRun(run, onProgress, control, true);
  });
}

/** @param {ReleaseProgress} item @returns {boolean} */
function uncertainGeneration(item) {
  return !item.suppliedCode && !item.batch && (item.generationAttempted === true || item.generationDispatched === true ||
    (item.generationAttempted === undefined && ["generating", "reading", "error"].includes(item.status)));
}

/** @param {CatalogRun} run @param {(run: CatalogRun) => void} onProgress @param {RunControl} control @param {boolean} [resuming] */
async function processRun(run, onProgress, control, resuming = false) {
  run.status = "running";
  run.error = null;

  async function persist() {
    run.updatedAt = new Date().toISOString();
    await saveExportRun(run);
    onProgress(run);
  }

  async function stopRequested() {
    if (!control.shouldStop?.()) return false;
    run.status = "paused";
    run.error = null;
    await persist();
    logDebug("Export paused. Completed rows and known batches were preserved.");
    return true;
  }

  await persist();
  for (const item of run.releases) {
    if (item.row) { item.status = "complete"; continue; }
    if (await stopRequested()) return run;
    try {
      if (!item.suppliedCode && !item.batch) {
        const inventory = await readBatchInventory(run.tabId);
        if (inventory.origin !== run.artist.origin) throw new Error("The Bandcamp account changed.");
        const matches = inventory.batches.filter((batch) => batch.name === item.groupName);
        if (matches.length > 1) throw new Error(`More than one batch matches “${item.groupName}”. Check the Tools page.`);
        if (matches.length) {
          if (!uncertainGeneration(item)) throw new Error(`A batch named “${item.groupName}” already exists. Start a new export to generate a new batch.`);
          item.batch = await readCodeBatch(run.tabId, matches[0]);
          checkBatchOwner(item.batch, run.artist);
          item.status = "reading";
          logDebug(`Recovered the existing named batch for ${item.release.id}. No codes generated.`);
          await persist();
        } else if (uncertainGeneration(item)) {
          throw Object.assign(new Error(`Could not establish the result for batch “${item.groupName}”. Refresh the Tools page and Resume again after checking that batch.`),
            { name: "UncertainGenerationError" });
        }
        if (await stopRequested()) return run;
      }
      if (item.batch) {
        item.status = "reading";
        await persist();
        item.row = await readGeneratedRow(item, run.artist);
        item.status = "complete";
        item.error = null;
        await persist();
        continue;
      }
      const before = await readTools(run.tabId);
      if (before.origin !== run.artist.origin) throw new Error("The Bandcamp account changed.");
      if (!item.suppliedCode && ((before.balance === null && !run.allowUnknownBalance) || (before.balance !== null && before.balance < 100))) {
        throw new Error("Fewer than 100 codes remain, or the allowance could not be read.");
      }
      if (!before.releases.some((release) => release.id === item.release.id)) {
        throw new Error("The release is no longer available in the catalog.");
      }
      if (await stopRequested()) return run;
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
        if (!details?.url || !details.artistName) throw new Error("Release metadata is unavailable. Scan again after its details load.");
        // Use the returned details directly when metadata storage is disabled.
        metadata = { artistName: details.artistName, releaseName: details.title, releaseUrl: details.url,
          releaseDate: details.releaseDate, tracklist: details.tracklist, visibility: details.visibility || "unknown" };
      }
      item.metadata = metadata;
      run.balance = before.balance;
      item.error = null;
      if (await stopRequested()) return run;
      if (item.suppliedCode) {
        if (!metadata) throw new Error("Release metadata is unavailable for the supplied code.");
        item.status = "reading";
        await persist();
        if (resuming) {
          const check = await checkExistingCode({ tabId: run.tabId, artist: run.artist, snapshot: before }, item.release, before, item.suppliedCode);
          if (check.status === "redeemed" || check.status === "not-found") throw new Error(check.message);
          if (await stopRequested()) return run;
        }
        item.row = { artistName: metadata.artistName, releaseName: metadata.releaseName,
          releaseUrl: metadata.releaseUrl, code: item.suppliedCode,
          redemptionUrl: new URL("/yum", run.artist.origin).href };
        item.status = "complete";
        await persist();
        continue;
      }
      // Check CSV access before spending the allowance on a new batch.
      await requireHostAccess("https://bandcamp.com");
      if (await stopRequested()) return run;
      item.status = "generating";
      item.generationAttempted = true;
      await persist();
      if (control.shouldStop?.()) {
        item.generationAttempted = false;
        item.status = "pending";
        if (await stopRequested()) return run;
      }

      const result = await generateBatch(run.tabId, {
        origin: run.artist.origin, releaseId: item.release.id, groupName: item.groupName,
        runId: run.id, allowUnknownBalance: run.allowUnknownBalance,
      });
      item.batch = result.batch;
      run.balance = result.balance;
      item.status = "reading";
      await persist();
      if (await stopRequested()) return run;
      item.row = await readGeneratedRow(item, run.artist);
      item.status = "complete";
      await persist();
    } catch (error) {
      const stage = item.status;
      // A worker may have saved the receipt after this tab lost its response.
      const saved = await loadExportRun().catch(() => null);
      const receipt = saved?.id === run.id ? saved.releases.find((entry) => entry.release.id === item.release.id) : null;
      if (receipt?.batch && saved) {
        item.batch = receipt.batch;
        run.balance = saved.balance;
      }
      if (receipt?.generationDispatched !== undefined) item.generationDispatched = receipt.generationDispatched;
      if (receipt?.generationAttempted === false || (error && typeof error === "object" && "generationConfirmed" in error && error.generationConfirmed === false)) {
        item.generationAttempted = false;
        item.generationDispatched = false;
      }
      item.status = "error";
      item.error = error instanceof Error ? error.message : "Could not export this release.";
      run.status = error instanceof Error && error.name === "UncertainGenerationError" ? "paused" : "failed";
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
