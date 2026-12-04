// @ts-check

import { readCodeBatch } from "./browser.js";
import { checkBatchOwner, fetchBandcampText, parseCodeExport, parseRedeemedCodes } from "./bandcamp-data.js";
import { logDebug, logDebugError } from "./debug.js";

/** @typedef {import('./bandcamp-data.js').Release} Release */
/** @typedef {import('./bandcamp-data.js').ToolsSnapshot} ToolsSnapshot */
/** @typedef {import('./bandcamp-data.js').BatchSummary} BatchSummary */
/** @typedef {import('./catalog.js').ExportContext} ExportContext */
/** @typedef {{ status: "unredeemed" | "redeemed" | "not-found" | "unverified", message: string }} CodeCheck */

/** @param {string} address @returns {string} */
function releaseKey(address) {
  const url = new URL(address);
  return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
}

/** @param {ToolsSnapshot} snapshot @param {Release} release @returns {BatchSummary[]} */
export function releaseBatches(snapshot, release) {
  if (!release.url) return [];
  return (snapshot.batches || []).filter((batch) => releaseKey(batch.releaseUrl) === releaseKey(release.url));
}

/** @param {ExportContext} context @param {Release} release @param {BatchSummary} summary */
async function readUnredeemed(context, release, summary) {
  const batch = await readCodeBatch(context.tabId, summary);
  checkBatchOwner(batch, context.artist);
  if (!release.url || releaseKey(batch.releaseUrl) !== releaseKey(release.url)) {
    throw new Error("The code batch does not match the selected release.");
  }
  const exported = parseCodeExport(await fetchBandcampText(batch.exportUrl, { timeoutMs: 60000 }), true);
  if (exported.batchName !== batch.name || new URL(exported.redemptionUrl).origin !== context.artist.origin) {
    throw new Error("The code export does not match the selected batch and account.");
  }
  logDebug(`Read ${exported.codes.length} unredeemed codes for ${release.id} from its existing batch. No codes generated.`);
  return exported.codes;
}

/**
 * Read the native report without keeping redemption dates or logging code values.
 * @param {ExportContext} context
 * @param {BatchSummary} summary
 */
async function readRedeemed(context, summary) {
  if (!summary.redeemedUrl) throw new Error("The redeemed-code export link is unavailable.");
  const url = new URL(summary.redeemedUrl);
  if (url.origin !== "https://bandcamp.com" || url.pathname !== "/redeemed_codes.csv" ||
      url.searchParams.get("band_id") !== context.artist.id || !/^\d+$/.test(url.searchParams.get("id") || "")) {
    throw new Error("The redeemed-code export does not match the account.");
  }
  const codes = parseRedeemedCodes(await fetchBandcampText(url.href, { timeoutMs: 60000 }));
  logDebug(`Read ${codes.size} redeemed codes from an existing batch. Redemption dates were discarded.`);
  return codes;
}

/** @param {ExportContext} context @param {Release} release @param {ToolsSnapshot} snapshot @param {Set<string>} excluded @returns {Promise<string>} */
export async function chooseExistingCode(context, release, snapshot, excluded) {
  const batches = releaseBatches(snapshot, release).filter((batch) => batch.remaining > 0);
  if (!batches.length) throw new Error("No unredeemed codes remain. Enter a code manually or generate a new batch.");
  for (const batch of batches) {
    const codes = await readUnredeemed(context, release, batch);
    const code = codes.find((value) => !excluded.has(value.toLowerCase()));
    if (code) return code;
  }
  throw new Error("No available code was found in the existing batches. Enter a code manually or scan again.");
}

/** @param {ExportContext} context @param {Release} release @param {ToolsSnapshot} snapshot @param {string} code @returns {Promise<CodeCheck>} */
export async function checkExistingCode(context, release, snapshot, code) {
  const batches = releaseBatches(snapshot, release);
  if (!batches.length) return { status: "unverified", message: "No matching batch was found. Check this code manually." };
  let incomplete = false;
  const key = code.toLowerCase();
  for (const batch of batches) {
    if (batch.remaining > 0) {
      try {
        if ((await readUnredeemed(context, release, batch)).some((value) => value.toLowerCase() === key)) {
          return { status: "unredeemed", message: "Not redeemed on Bandcamp" };
        }
      } catch (error) {
        incomplete = true;
        logDebugError(`Could not check the unredeemed export for ${release.id}.`, error);
      }
    }
    if (batch.redeemed > 0) {
      try {
        if ((await readRedeemed(context, batch)).has(key)) {
          return { status: "redeemed", message: "This code has already been redeemed." };
        }
      } catch (error) {
        incomplete = true;
        logDebugError(`Could not check the redeemed export for ${release.id}.`, error);
      }
    }
  }
  return incomplete
    ? { status: "unverified", message: "Could not verify this code. Check it manually." }
    : { status: "not-found", message: "This code is not available in this release's unredeemed codes." };
}
