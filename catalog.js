// @ts-check

import { readTools, generateBatch, saveExportRun } from "./browser.js";
import { checkBatchOwner, parseRelease, parseCodeExport, fetchBandcampText } from "./bandcamp-data.js";

/** @typedef {import('./bandcamp-data.js').Artist} Artist */
/** @typedef {import('./bandcamp-data.js').Release} Release */
/** @typedef {import('./bandcamp-data.js').Batch} Batch */
/** @typedef {import('./csv.js').ExportRow} ExportRow */
/** @typedef {{ tabId: number, artist: Artist, snapshot: import('./bandcamp-data.js').ToolsSnapshot }} ExportContext */
/** @typedef {{ release: Release, groupName: string, status: "pending" | "generating" | "reading" | "complete" | "error", batch: Batch | null, row: ExportRow | null, error: string | null }} ReleaseProgress */
/** @typedef {{ id: string, artist: Artist, tabId: number, startedAt: string, updatedAt: string, status: "running" | "complete" | "failed", balance: number | null, releases: ReleaseProgress[], error: string | null }} CatalogRun */

/**
 * Export a fixed catalog snapshot in order. Never retry generation here.
 * Save each operation before it can consume codes and each confirmed result.
 * @param {ExportContext} context
 * @param {(run: CatalogRun) => void} onProgress
 * @returns {Promise<CatalogRun>}
 */
export async function exportCatalog(context, onProgress) {
  if (!context.snapshot.releases.length) throw new Error("No releases are available to export.");
  const id = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  /** @type {CatalogRun} */
  const run = {
    id, artist: context.artist, tabId: context.tabId,
    startedAt: now, updatedAt: now, status: "running",
    balance: context.snapshot.balance, error: null,
    releases: context.snapshot.releases.map((release) => ({
      release: { ...release }, groupName: `catalog-export-${id}-${release.id}`,
      status: "pending", batch: null, row: null, error: null,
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
      if ((before.balance ?? 0) < 100) throw new Error("Fewer than 100 codes remain, or the allowance could not be read.");
      if (!before.releases.some((release) => release.id === item.release.id)) {
        throw new Error("The release is no longer available in the catalog.");
      }
      run.balance = before.balance;
      item.status = "generating";
      await persist();

      const result = await generateBatch(context.tabId, {
        origin: run.artist.origin, releaseId: item.release.id, groupName: item.groupName,
      });
      item.batch = result.batch;
      run.balance = result.balance;
      item.status = "reading";
      await persist();
      checkBatchOwner(result.batch, run.artist);

      const metadata = parseRelease(await fetchBandcampText(result.batch.releaseUrl), item.release.id, run.artist.origin);
      const codes = parseCodeExport(await fetchBandcampText(result.batch.exportUrl));
      if (new URL(codes.redemptionUrl).origin !== run.artist.origin) {
        throw new Error("The redemption URL does not match the artist account.");
      }
      item.row = { ...metadata, code: codes.codes[0], redemptionUrl: codes.redemptionUrl };
      item.status = "complete";
      await persist();
    } catch (error) {
      const stage = item.status;
      item.status = "error";
      item.error = error instanceof Error ? error.message : "Could not export this release.";
      run.status = "failed";
      run.error = `${item.release.title}: ${item.error}`;
      if (stage === "generating" || stage === "reading") {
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
