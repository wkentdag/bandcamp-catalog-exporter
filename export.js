// @ts-check

import { getExtensionVersion, getToolsTabs, readTools, readExistingBatch, loadExportRun, clearExportRun, watchExportRun, loadMetadataCache, saveMetadataCache, clearMetadataCache, setMetadataCacheEnabled } from "./browser.js";
import { parseArtist, checkBatchOwner, fetchBandcampText, isBandcampUrl, summarizeCodes } from "./bandcamp-data.js";
import { downloadCatalogCsv } from "./csv.js";
import { exportCatalog, resumeCatalog, retryableDownload, retryBatchDownload } from "./catalog.js";
import { discoverReleases } from "./discovery.js";
import { needsReleaseDetails, withMetadata } from "./metadata.js";
import { logDebug, logDebugError, getDebugLog, subscribeDebugLog, clearDebugLog } from "./debug.js";
import { readArtistJson } from "./metadata-api.js";
import { releaseBatches, chooseExistingCode, checkExistingCode } from "./existing-codes.js";
import { withRunLock, exportIsActive } from "./run-lock.js";

/** @typedef {import('./csv.js').ExportRow} ExportRow */
/** @typedef {import('./catalog.js').ExportContext} ExportContext */
/** @typedef {import('./catalog.js').CatalogRun} CatalogRun */

const tabs = /** @type {HTMLSelectElement} */ (document.getElementById("tools-tab"));
const picker = /** @type {HTMLElement} */ (document.getElementById("tab-picker"));
const scan = /** @type {HTMLButtonElement} */ (document.getElementById("scan"));
const account = /** @type {HTMLElement} */ (document.getElementById("account"));
const status = /** @type {HTMLElement} */ (document.getElementById("status"));
const generate = /** @type {HTMLButtonElement} */ (document.getElementById("generate"));
const exportStatus = /** @type {HTMLElement} */ (document.getElementById("export-status"));
const csvResult = /** @type {HTMLElement} */ (document.getElementById("csv-result"));
const download = /** @type {HTMLButtonElement} */ (document.getElementById("download"));
const progress = /** @type {HTMLProgressElement} */ (document.getElementById("export-progress"));
const selectAll = /** @type {HTMLButtonElement} */ (document.getElementById("select-all"));
const fillExisting = /** @type {HTMLButtonElement} */ (document.getElementById("fill-existing"));
const fillStatus = /** @type {HTMLElement} */ (document.getElementById("fill-status"));
const allowanceWarning = /** @type {HTMLElement} */ (document.getElementById("allowance-warning"));
const recovery = /** @type {HTMLElement} */ (document.getElementById("download-recovery"));
const retryDownload = /** @type {HTMLButtonElement} */ (document.getElementById("retry-download"));
const originalBatch = /** @type {HTMLAnchorElement} */ (document.getElementById("original-batch"));
const codeWarning = /** @type {HTMLElement} */ (document.getElementById("code-warning"));
const retryDetails = /** @type {HTMLButtonElement} */ (document.getElementById("retry-details"));
const detailsStatus = /** @type {HTMLElement} */ (document.getElementById("details-status"));
const clearMetadata = /** @type {HTMLButtonElement} */ (document.getElementById("clear-metadata"));
const disableMetadata = /** @type {HTMLInputElement} */ (document.getElementById("disable-metadata"));
const runControls = /** @type {HTMLElement} */ (document.getElementById("run-controls"));
const runActivity = /** @type {HTMLElement} */ (document.getElementById("run-activity"));
const stopExport = /** @type {HTMLButtonElement} */ (document.getElementById("stop-export"));
const resumeExport = /** @type {HTMLButtonElement} */ (document.getElementById("resume-export"));
const newExport = /** @type {HTMLButtonElement} */ (document.getElementById("new-export"));

/** @type {ExportContext | null} */
let current = null;
/** @type {ExportRow[]} */
let exportRows = [];
/** @type {CatalogRun | null} */
let currentRun = null;
let busy = false;
let loadingSavedRun = true;
let generationAttempted = false;
/** @type {Set<string>} */
let selectedIds = new Set();
/** @type {Set<string>} */
let reviewedIds = new Set();
/** @type {Map<string, string>} */
let suppliedCodes = new Map();
let codesOrigin = "";
let detailsLoading = false;
let detailsStartedAt = 0;
let clearingMetadata = false;
let runOperation = false;
let stopRequested = false;
let activeElsewhere = false;
let refreshingSaved = false;
/** @type {string | null} */
let readingCodeId = null;
/** @type {Set<string>} */
const manualCodeIds = new Set();
/** @type {Map<string, string>} */
const codeReadErrors = new Map();
/** @type {Map<string, import('./existing-codes.js').CodeCheck & { code: string }>} */
const codeChecks = new Map();

/** @param {string} id */
function currentCodeCheck(id) {
  const check = codeChecks.get(id);
  return check?.code.toLowerCase() === suppliedCodes.get(id)?.toLowerCase() ? check : undefined;
}

/** @param {string} id @returns {boolean} */
function invalidExistingCode(id) {
  const status = currentCodeCheck(id)?.status;
  return status === "redeemed" || status === "not-found";
}

/** @param {ExportContext} context @param {import('./bandcamp-data.js').Release} release */
function canFillExisting(context, release) {
  return release.type === "album" && !suppliedCodes.has(release.id) &&
    releaseBatches(context.snapshot, release).some((batch) => batch.remaining > 0);
}

/** @param {ExportContext} context @param {import('./bandcamp-data.js').Release} release @param {import('./bandcamp-data.js').ToolsSnapshot} snapshot @param {Set<string>} excluded */
async function fillExistingCode(context, release, snapshot, excluded) {
  const code = await chooseExistingCode(context, release, snapshot, excluded);
  suppliedCodes.set(release.id, code);
  excluded.add(code.toLowerCase());
  manualCodeIds.add(release.id);
  codeReadErrors.delete(release.id);
  codeChecks.set(release.id, { code, status: "unredeemed", message: "Not redeemed on Bandcamp" });
  logDebug(`Selected an unredeemed code for ${release.id}. No codes generated.`);
}

/** @param {string} message */
function showFillStatus(message) {
  fillStatus.textContent = message;
  fillStatus.hidden = !message;
}

async function fillExistingCodes() {
  const context = current;
  if (!context?.artist.id || fillExisting.disabled) return;
  const albums = context.snapshot.releases.filter((release) => canFillExisting(context, release));
  if (!albums.length) return;
  busy = true;
  updateControls();
  showFillStatus("Checking existing codes on Bandcamp…");
  try {
    const snapshot = await readTools(context.tabId);
    if (snapshot.origin !== context.artist.origin) throw new Error("The account changed. Scan the catalog again.");
    context.snapshot.batches = snapshot.batches;
    context.snapshot.balance = snapshot.balance;
    const availableIds = new Set(snapshot.releases.map((release) => release.id));
    const excluded = new Set([...suppliedCodes.values()].map((code) => code.toLowerCase()));
    let filled = 0;
    let failed = 0;
    // The Tools tab can have only one batch menu open at a time.
    for (const [index, release] of albums.entries()) {
      showFillStatus(`Checking album ${index + 1} of ${albums.length}…`);
      try {
        if (!availableIds.has(release.id)) throw new Error("The album is no longer available on the Tools page.");
        await fillExistingCode(context, release, snapshot, excluded);
        filled++;
      } catch (error) {
        logDebugError(`Could not fill an existing code for ${release.id}.`, error);
        codeReadErrors.set(release.id, "Could not fill a code. Retry or enter a code manually.");
        failed++;
      }
    }
    showFillStatus(`Filled codes for ${filled} of ${albums.length} ${albums.length === 1 ? "album" : "albums"}.${failed ? " Review the albums that need a code." : ""}`);
  } catch (error) {
    logDebugError("Could not check existing codes.", error);
    showFillStatus(error instanceof Error ? error.message : "Could not check existing codes.");
  } finally {
    busy = false;
    if (current === context) renderAccount(context, false);
    else updateControls();
  }
}

/** @param {import('./bandcamp-data.js').Release} release */
async function useExistingCode(release) {
  const context = current;
  if (!context || busy || readingCodeId || generationAttempted || clearingMetadata) return;
  readingCodeId = release.id;
  codeReadErrors.delete(release.id);
  renderAccount(context, false);
  try {
    const snapshot = await readTools(context.tabId);
    if (snapshot.origin !== context.artist.origin || !snapshot.releases.some((item) => item.id === release.id)) {
      throw new Error("The account or release changed. Scan the catalog again.");
    }
    context.snapshot.batches = snapshot.batches;
    context.snapshot.balance = snapshot.balance;
    const excluded = new Set([...suppliedCodes.values()].map((code) => code.toLowerCase()));
    await fillExistingCode(context, release, snapshot, excluded);
  } catch (error) {
    logDebugError(`Could not read an existing code for ${release.id}.`, error);
    codeReadErrors.set(release.id, "Could not read the code CSV. Retry or enter a code manually.");
  } finally {
    readingCodeId = null;
    if (current === context) renderAccount(context, false);
  }
}

function initializeDeveloperPane() {
  const enabled = /** @type {HTMLInputElement} */ (document.getElementById("developer-enabled"));
  const pane = /** @type {HTMLElement} */ (document.getElementById("developer-pane"));
  const cacheStatus = /** @type {HTMLElement} */ (document.getElementById("cache-status"));
  enabled.addEventListener("change", () => { pane.hidden = !enabled.checked; });
  disableMetadata.addEventListener("change", () => {
    setMetadataCacheEnabled(!disableMetadata.checked);
    cacheStatus.textContent = disableMetadata.checked
      ? "Metadata cache disabled for this tab. Scan catalog to fetch fresh details."
      : "Metadata cache enabled for this tab.";
    cacheStatus.classList.remove("error");
    cacheStatus.hidden = false;
  });
  clearMetadata.addEventListener("click", async () => {
    if (busy || loadingSavedRun || detailsLoading || clearingMetadata || readingCodeId) return;
    clearingMetadata = true;
    updateControls();
    try {
      const count = await clearMetadataCache();
      cacheStatus.textContent = `Cleared metadata for ${count} ${count === 1 ? "account" : "accounts"}. Scan catalog to fetch fresh details.`;
      cacheStatus.classList.remove("error");
    } catch (error) {
      logDebugError("Could not clear metadata cache.", error);
      cacheStatus.textContent = "Could not clear metadata cache. See debug logs.";
      cacheStatus.classList.add("error");
    } finally {
      cacheStatus.hidden = false;
      clearingMetadata = false;
      updateControls();
    }
  });
}

function initializeDebugPane() {
  const enabled = /** @type {HTMLInputElement} */ (document.getElementById("debug-enabled"));
  const pane = /** @type {HTMLElement} */ (document.getElementById("debug-pane"));
  const output = /** @type {HTMLElement} */ (document.getElementById("debug-log"));
  const copy = /** @type {HTMLButtonElement} */ (document.getElementById("copy-debug"));
  const version = getExtensionVersion();
  setText("extension-version", `v${version}`);

  function render() {
    if (pane.hidden) return;
    const atBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 24;
    output.textContent = getDebugLog() || "No logs yet.";
    if (atBottom) output.scrollTop = output.scrollHeight;
  }
  subscribeDebugLog(render);
  enabled.addEventListener("change", () => {
    pane.hidden = !enabled.checked;
    render();
  });
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(`Bandcamp Catalog Exporter v${version}\n\n${getDebugLog()}`);
      copy.textContent = "Copied";
    } catch (error) {
      logDebugError("Could not copy debug logs. Select the log text to copy it manually.", error);
      copy.textContent = "Copy failed";
    }
    setTimeout(() => { copy.textContent = "Copy logs"; }, 2000);
  });
  document.getElementById("clear-debug")?.addEventListener("click", clearDebugLog);
  window.addEventListener("error", (event) => logDebugError("Unhandled page error.", event.error || event.message));
  window.addEventListener("unhandledrejection", (event) => logDebugError("Unhandled asynchronous error.", event.reason));
  logDebug(`Bandcamp Catalog Exporter v${version} opened. Logs are limited to the latest 500 entries in this tab.`);
  logDebug("Metadata source: direct JSON endpoints first; HTML is a fallback.");
}

/** @returns {Record<string, string>} */
function suppliedRecord() {
  return Object.fromEntries(suppliedCodes);
}

function updateControls() {
  const locked = busy || loadingSavedRun || clearingMetadata || !!readingCodeId || activeElsewhere;
  runActivity.hidden = !activeElsewhere;
  runActivity.textContent = "Another export operation is running. Saved progress updates here. Wait for it to finish before continuing.";
  runControls.hidden = !currentRun;
  stopExport.hidden = !runOperation;
  stopExport.disabled = stopRequested;
  stopExport.textContent = stopRequested ? "Stopping…" : "Stop";
  resumeExport.hidden = !currentRun || currentRun.status === "complete" || runOperation;
  resumeExport.disabled = locked;
  newExport.disabled = locked || runOperation;
  scan.hidden = generationAttempted;
  scan.disabled = locked;
  tabs.disabled = locked;
  retryDownload.disabled = locked;
  retryDetails.disabled = locked || detailsLoading;
  clearMetadata.disabled = locked || detailsLoading;
  disableMetadata.disabled = clearMetadata.disabled;
  const missingDetails = current?.snapshot.releases.some((release) => release.issue || needsReleaseDetails(release));
  retryDetails.hidden = generationAttempted || detailsLoading || !missingDetails;
  detailsStatus.hidden = generationAttempted || !current || (!detailsLoading && !missingDetails);
  detailsStatus.textContent = detailsLoading
    ? performance.now() - detailsStartedAt >= 15000 ? "Bandcamp is slow. Still loading release details…" : "Loading release details…"
    : "Some release details are unavailable.";
  if (!generationAttempted) {
    for (const release of current?.snapshot.releases || []) {
      const state = document.querySelector(`[data-release-id="${release.id}"] .release-state`);
      const visibility = release.visibility === "public" ? "Public" : release.visibility === "private" ? "Private"
        : release.visibility === "preorder" ? "Preorder" : detailsLoading ? "Loading…" : "Unverified";
      if (state) state.textContent = `${release.type === "album" ? "Album" : "Track"}${visibility ? ` · ${visibility}` : ""}`;
    }
  }
  const selected = current?.snapshot.releases.filter((release) => selectedIds.has(release.id)) || [];
  const summary = summarizeCodes(selected, suppliedRecord());
  const balance = current?.snapshot.balance;
  generate.disabled = locked || generationAttempted || !current?.artist.id || !selected.length || !!summary.error || selected.some((release) => invalidExistingCode(release.id)) ||
    (balance != null && balance < summary.required);
  generate.textContent = summary.supplied > 0 && summary.required === 0 ? "Export CSV" : "Export selected";
  generate.hidden = generationAttempted;
  selectAll.disabled = locked || generationAttempted || !current?.snapshot.releases.length;
  const context = current;
  fillExisting.hidden = generationAttempted;
  fillExisting.disabled = locked || generationAttempted || !context?.artist.id ||
    !context.snapshot.releases.some((release) => canFillExisting(context, release));
  for (const input of document.querySelectorAll('#release-list input')) {
    if (input instanceof HTMLInputElement) input.disabled = locked || generationAttempted;
  }
  for (const button of document.querySelectorAll("button[data-code-action]")) {
    if (button instanceof HTMLButtonElement) button.disabled = locked || generationAttempted ||
      (button.dataset.codeAction === "fetch" && !current?.artist.id);
  }
}

function updateSelection() {
  if (!current) return;
  const { releases, balance } = current.snapshot;
  const selected = releases.filter((release) => selectedIds.has(release.id));
  const count = selected.length;
  const summary = summarizeCodes(selected, suppliedRecord());
  const required = summary.required;
  const available = balance === null ? "allowance unavailable" : `${balance.toLocaleString()} available`;
  setText("catalog-summary", `${count} of ${releases.length} selected · ${required.toLocaleString()} codes required · ${available}`);
  setText("export-summary", `${count} ${count === 1 ? "release" : "releases"} — ${required.toLocaleString()} codes required (${available})`);
  selectAll.textContent = releases.length > 0 && count === releases.length ? "Deselect all" : "Select all";
  const insufficient = balance !== null && balance < required;
  allowanceWarning.hidden = generationAttempted || required === 0 || (!insufficient && balance !== null);
  allowanceWarning.classList.toggle("error", insufficient);
  allowanceWarning.textContent = insufficient
    ? "Not enough codes. Select fewer releases or add codes on Bandcamp."
    : "Check your Bandcamp allowance before starting this export.";
  codeWarning.hidden = generationAttempted || !summary.error;
  codeWarning.textContent = summary.error || "";
  for (const input of document.querySelectorAll("input[data-code-id]")) {
    const id = input.getAttribute("data-code-id") || "";
    input.setAttribute("aria-invalid", String(summary.invalidIds.includes(id) || summary.duplicateIds.includes(id) || invalidExistingCode(id)));
    const state = document.getElementById(`code-state-${id}`);
    if (state) {
      const check = currentCodeCheck(id);
      state.hidden = !suppliedCodes.get(id) || check?.status === "unredeemed";
      state.textContent = check?.status === "unredeemed" ? "" : check?.message || "Code unverified";
      state.classList.toggle("error", invalidExistingCode(id));
    }
  }
  updateControls();
}

/** @param {string} text @param {boolean} [error] */
function exportMessage(text, error = false) {
  if (text && text !== exportStatus.textContent) logDebug(text, error ? "error" : "info");
  exportStatus.textContent = text;
  exportStatus.hidden = !text;
  exportStatus.classList.toggle("error", error);
}

/** @param {string} text @param {boolean} [error] */
function message(text, error = false) {
  if (text && text !== status.textContent) logDebug(text, error ? "error" : "info");
  status.textContent = text;
  status.hidden = !text;
  status.classList.toggle("error", error);
}

/** @param {string} id @param {string} text */
function setText(id, text) {
  const element = document.getElementById(id);
  if (element) element.textContent = text;
}

/** @param {number} tabId */
async function readAccount(tabId) {
  message("Waiting for Bandcamp Tools to finish loading…");
  const result = await readTools(tabId);
  const origin = new URL(result.origin);
  if (!isBandcampUrl(origin) || origin.hostname === "bandcamp.com" || origin.origin !== result.origin) {
    throw new Error("Open your artist's Bandcamp Tools page.");
  }
  if (codesOrigin !== origin.origin) {
    suppliedCodes = new Map();
    manualCodeIds.clear();
    codeReadErrors.clear();
    codeChecks.clear();
    codesOrigin = origin.origin;
  }
  const batch = result.batchCount ? await readExistingBatch(tabId) : null;
  const cached = await loadMetadataCache(origin.origin, batch?.bandId || "");
  logDebug(`Tools scan: ${result.releases.length} releases on ${origin.origin}, ${result.balance ?? "unknown"} codes remaining. Metadata cache ${cached ? "found" : "not found"}.`);
  const owner = cached?.artist || { id: batch?.bandId || "", name: origin.hostname, origin: origin.origin,
    profileUrl: batch?.releaseUrl || `${origin.origin}/` };
  if (batch) checkBatchOwner(batch, owner);
  result.releases = result.releases.map((release) => withMetadata(release, cached?.releases[release.id]));
  const context = { tabId, artist: owner, snapshot: result };
  current = context;
  renderAccount(current);
  message("");
  // Public metadata is optional for listing the releases already present in Tools.
  loadAccountDetails(context, batch);
}

/** @param {ExportContext} context @param {import('./bandcamp-data.js').Batch | null} batch @param {boolean} [retryFailed] */
async function loadAccountDetails(context, batch, retryFailed = false) {
  const isCurrent = () => current === context && !generationAttempted;
  if (!isCurrent()) return;
  detailsLoading = true;
  detailsStartedAt = performance.now();
  const slowNotice = setTimeout(() => {
    if (isCurrent() && detailsLoading) updateControls();
  }, 15000);
  updateControls();
  try {
    const cached = await loadMetadataCache(context.artist.origin, context.artist.id);
    let owner = cached?.artist;
    if (!owner) {
      if (context.artist.id) {
        try {
          owner = await readArtistJson(context.artist.id, context.artist.origin);
        } catch (error) {
          logDebugError("JSON account lookup failed; trying the artist page.", error);
        }
      }
      if (!owner) {
        const html = await fetchBandcampText(context.artist.profileUrl || `${context.artist.origin}/`);
        owner = parseArtist(html, context.artist.origin);
      }
      if (context.artist.id && owner.id !== context.artist.id) throw new Error("The artist identity changed.");
      if (!isCurrent()) return;
      await saveMetadataCache({ artist: { ...owner, profileUrl: context.artist.profileUrl }, releases: {} });
    }
    if (batch) checkBatchOwner(batch, owner);
    if (!isCurrent()) return;
    context.artist = { ...owner, profileUrl: context.artist.profileUrl };
    if (!busy) renderAccount(context, false);
    const targets = retryFailed ? context.snapshot.releases.filter((release) => release.issue || needsReleaseDetails(release)) : context.snapshot.releases;
    const checked = await discoverReleases(context.artist, targets, (completed, total) => {
      if (isCurrent() && !busy && total > 4) detailsStatus.textContent = `Loading release details… ${completed} of ${total}`;
    }, isCurrent, retryFailed);
    if (!isCurrent()) return;
    const details = new Map(checked.map((release) => [release.id, release]));
    const releases = context.snapshot.releases.map((release) => details.get(release.id) || release);
    context.snapshot.releases = releases;
    if (!busy) {
      for (const release of releases) {
        if (reviewedIds.has(release.id)) continue;
        if (release.visibility === "public") selectedIds.add(release.id);
        else selectedIds.delete(release.id);
      }
      renderAccount(context, false);
    }
  } catch (error) {
    logDebugError(`Account details failed for ${context.artist.origin}.`, error);
    if (!isCurrent()) return;
    context.snapshot.releases = context.snapshot.releases.map((release) => release.visibility && release.visibility !== "unknown"
      ? release : { ...release, visibility: "unknown", issue: "Details unavailable. Select to include." });
    if (!busy) {
      renderAccount(context, false);
    }
  } finally {
    clearTimeout(slowNotice);
    if (current === context) {
      detailsLoading = false;
      updateControls();
    }
  }
}

/** @param {ExportContext} context @param {boolean} [resetSelection] */
function renderAccount(context, resetSelection = true) {
  const focused = document.activeElement;
  const focusId = focused instanceof HTMLInputElement ? focused.getAttribute("data-code-id") : null;
  const cursor = focused instanceof HTMLInputElement ? focused.selectionStart : null;
  const disclosures = new Map([...document.querySelectorAll("#release-list details")]
    .map((element) => [element.getAttribute("data-disclosure"), element instanceof HTMLDetailsElement && element.open]));
  const { artist: owner, snapshot: result } = context;
  if (resetSelection) {
    reviewedIds = new Set();
    selectedIds = generationAttempted && currentRun?.artist.id === owner.id
      ? new Set(currentRun.releases.map((item) => item.release.id))
      : new Set(result.releases.filter((release) => release.visibility === "public").map((release) => release.id));
  }
  setText("artist-name", owner.name);

  const list = document.getElementById("release-list");
  list?.replaceChildren();
  for (const release of result.releases) {
    const item = document.createElement("li");
    item.dataset.releaseId = release.id;
    const label = document.createElement("label");
    label.className = "release-choice";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = selectedIds.has(release.id);
    input.addEventListener("change", () => {
      reviewedIds.add(release.id);
      if (input.checked) selectedIds.add(release.id);
      else selectedIds.delete(release.id);
      updateSelection();
    });
    const title = document.createElement("span");
    title.textContent = release.title;
    label.append(input, title);
    const titleLine = document.createElement("div");
    titleLine.className = "release-title";
    titleLine.append(label);
    if (release.url) {
      const link = document.createElement("a");
      link.className = "release-link";
      link.href = release.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", `View ${release.title} on Bandcamp`);
      link.title = "Open on Bandcamp";
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("width", "16");
      icon.setAttribute("height", "16");
      icon.setAttribute("fill", "none");
      icon.setAttribute("stroke", "currentColor");
      icon.setAttribute("stroke-width", "1.8");
      icon.setAttribute("aria-hidden", "true");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", "M14 3h7v7M21 3 10 14M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5");
      icon.append(path);
      link.append(icon);
      titleLine.append(link);
    }
    const type = document.createElement("span");
    type.className = "muted release-state";
    const heading = document.createElement("div");
    heading.className = "release-heading";
    heading.append(titleLine);
    const details = document.createElement("div");
    details.className = "release-metadata muted";
    const description = [];
    if (release.artistName) description.push(release.artistName);
    if (release.releaseDate) description.push(release.releaseDate.slice(0, 4));
    if (description.length) {
      const summary = document.createElement("span");
      summary.textContent = description.join(" · ");
      details.append(summary);
    }
    if (release.tracklist?.length) {
      const tracks = document.createElement("details");
      tracks.className = "tracklist";
      tracks.dataset.disclosure = `tracks-${release.id}`;
      tracks.open = disclosures.get(tracks.dataset.disclosure) || false;
      const summary = document.createElement("summary");
      summary.textContent = `${release.tracklist.length} ${release.tracklist.length === 1 ? "track" : "tracks"}`;
      const list = document.createElement("ol");
      for (const title of release.tracklist) {
        const track = document.createElement("li");
        track.textContent = title;
        list.append(track);
      }
      tracks.append(summary, list);
      details.append(tracks);
    }
    details.hidden = !details.childElementCount;
    const entry = document.createElement("div");
    entry.className = "code-entry";
    const remaining = releaseBatches(result, release).reduce((sum, batch) => sum + batch.remaining, 0);
    const readError = codeReadErrors.get(release.id);
    const showForm = !!suppliedCodes.get(release.id) || manualCodeIds.has(release.id) || (!remaining && !readError) || generationAttempted;
    const offer = document.createElement("div");
    offer.className = "code-offer";
    offer.hidden = showForm;
    const available = document.createElement("p");
    available.className = "muted";
    available.textContent = `${remaining.toLocaleString()} unredeemed ${remaining === 1 ? "code" : "codes"} for this ${release.type === "album" ? "album" : "single"}. `;
    const useCode = document.createElement("button");
    useCode.type = "button";
    useCode.className = "text-button inline-action";
    useCode.dataset.codeAction = "fetch";
    useCode.textContent = readingCodeId === release.id ? "Reading…" : readError ? "Retry" : "Use one?";
    useCode.addEventListener("click", () => useExistingCode(release));
    available.append(useCode);
    const manual = document.createElement("button");
    manual.type = "button";
    manual.className = "text-button inline-action";
    manual.dataset.codeAction = "manual";
    manual.textContent = "enter manually?";
    manual.addEventListener("click", () => {
      manualCodeIds.add(release.id);
      codeReadErrors.delete(release.id);
      renderAccount(context, false);
      document.getElementById(`existing-code-${release.id}`)?.focus();
    });
    const or = document.createElement("span");
    or.className = "muted";
    or.textContent = "Or ";
    available.append(" ", or, manual);
    offer.append(available);
    if (readError) {
      const error = document.createElement("p");
      error.className = "error";
      error.textContent = readError;
      offer.append(error);
    }
    const form = document.createElement("div");
    form.className = "code-form";
    form.hidden = !showForm;
    const codeLabel = document.createElement("label");
    codeLabel.htmlFor = `existing-code-${release.id}`;
    codeLabel.textContent = "Existing code";
    const code = document.createElement("input");
    code.type = "text";
    code.id = codeLabel.htmlFor;
    code.dataset.codeId = release.id;
    code.placeholder = "xxxx-xxxx";
    code.autocomplete = "off";
    code.autocapitalize = "none";
    code.spellcheck = false;
    code.maxLength = 64;
    code.value = suppliedCodes.get(release.id) || "";
    code.setAttribute("aria-label", `Existing code for ${release.title}`);
    code.setAttribute("aria-describedby", `code-state-${release.id}`);
    const codeState = document.createElement("span");
    codeState.id = `code-state-${release.id}`;
    codeState.className = "muted";
    codeState.textContent = "Code unverified";
    code.addEventListener("focus", () => manualCodeIds.add(release.id));
    code.addEventListener("input", () => {
      const value = code.value.trim();
      if (value) suppliedCodes.set(release.id, value);
      else suppliedCodes.delete(release.id);
      codeChecks.delete(release.id);
      if (!generationAttempted) exportMessage("");
      updateSelection();
    });
    form.append(codeLabel, code, codeState);
    entry.append(offer, form);
    const info = document.createElement("div");
    info.className = "release-info";
    info.append(heading, details);
    const codes = document.createElement("div");
    codes.className = "release-codes";
    codes.append(type, entry);
    item.append(info, codes);
    list?.append(item);
  }
  const unsupported = document.getElementById("unsupported-list");
  if (unsupported) {
    unsupported.replaceChildren();
    unsupported.hidden = result.unsupported.length === 0;
    for (const title of result.unsupported) {
      const item = document.createElement("li");
      item.textContent = `Unsupported release: ${title}`;
      unsupported.append(item);
    }
  }
  account.hidden = false;
  updateSelection();
  if (focusId) {
    const replacement = document.getElementById(`existing-code-${focusId}`);
    if (replacement instanceof HTMLInputElement && !replacement.disabled) {
      replacement.focus({ preventScroll: true });
      if (cursor !== null) replacement.setSelectionRange(cursor, cursor);
    }
  }
  message("");
}

async function scanCatalog() {
  showFillStatus("");
  busy = true;
  manualCodeIds.clear();
  current = null;
  updateControls();
  scan.textContent = "Scanning…";
  account.hidden = true;
  message("Scanning catalog…");
  try {
    const preferred = tabs.value || new URL(location.href).searchParams.get("tab");
    const found = await getToolsTabs();
    logDebug(`Found ${found.length} Bandcamp Tools tabs.`);
    tabs.replaceChildren(new Option("Choose a Tools tab", ""));
    for (const tab of found) tabs.add(new Option(new URL(tab.url).hostname, String(tab.id)));
    picker.hidden = found.length < 2;
    const selected = found.find((tab) => String(tab.id) === preferred) || (found.length === 1 ? found[0] : null);
    tabs.value = selected ? String(selected.id) : "";
    if (selected) await readAccount(selected.id);
    else message(found.length ? "Choose a Bandcamp Tools tab." : "Open your Bandcamp Tools page and sign in, then click Scan catalog.");
  } catch (error) {
    message(error instanceof Error ? error.message : "Could not scan the catalog.", true);
  } finally {
    busy = false;
    scan.textContent = "Scan catalog";
    updateControls();
  }
}

/** @param {CatalogRun} run */
function renderProgress(run) {
  currentRun = run;
  const completed = run.releases.filter((item) => item.status === "complete").length;
  progress.hidden = false;
  progress.max = run.releases.length;
  progress.value = completed;
  const states = {
    pending: run.status !== "running" ? "Not processed" : "Queued",
    generating: "Generating…", reading: "Reading…", complete: "Done", error: "Failed",
  };
  const items = new Map([...document.querySelectorAll("#release-list li")].map((item) => [item.getAttribute("data-release-id"), item]));
  const sameAccount = current?.artist.id === run.artist.id;
  run.releases.forEach((item) => {
    const state = items.get(item.release.id)?.querySelector(".release-state");
    if (state && sameAccount) {
      state.textContent = states[item.status];
      state.classList.toggle("error", item.status === "error");
    }
    if (item.row && sameAccount) {
      const input = items.get(item.release.id)?.querySelector("input[data-code-id]");
      if (input instanceof HTMLInputElement) input.value = item.row.code;
      const codeState = document.getElementById(`code-state-${item.release.id}`);
      if (codeState) codeState.hidden = true;
    }
  });
  const balance = run.balance === null ? "Code allowance unavailable" : `${run.balance.toLocaleString()} codes remaining`;
  if (current && sameAccount) {
    current.snapshot.balance = run.balance;
    setText("catalog-summary", `${completed} of ${run.releases.length} completed · ${balance}`);
    setText("export-summary", `${completed} of ${run.releases.length} completed · ${balance}`);
  }
  showDownloadRecovery(run);
  exportRows = run.releases.flatMap((item) => item.row ? [item.row] : []);
  csvResult.hidden = exportRows.length === 0;
  download.textContent = run.status === "complete" ? "Download CSV" : "Download partial CSV";
  setText("csv-ready", `${exportRows.length} of ${run.releases.length} releases ready to download.`);
  if (run.status === "complete") {
    exportMessage(`${completed} of ${run.releases.length} releases complete. CSV ready.`);
  } else if (run.status === "paused") {
    exportMessage(`Paused after ${completed} of ${run.releases.length} releases. ${run.error || "Resume to continue."}`, !!run.error);
  } else if (run.status === "failed") {
    const reading = run.releases.find((item) => item.status === "reading");
    if (busy && reading && !run.error) exportMessage(`Reading the existing batch for ${reading.release.title}… No codes generated.`);
    else exportMessage(`Stopped after ${completed} of ${run.releases.length} releases. ${run.error || "The saved download is incomplete. Retry uses no codes."}`, true);
  } else if (!runOperation && !activeElsewhere) {
    exportMessage(`Saved progress: ${completed} of ${run.releases.length} releases complete. Resume to continue.`);
  } else {
    const active = run.releases.find((item) => item.status === "generating" || item.status === "reading");
    exportMessage(`${completed} of ${run.releases.length} releases complete.${active ? ` ${states[active.status]} ${active.release.title}` : ""}`);
  }
  updateControls();
}

/** @param {CatalogRun} run */
function showDownloadRecovery(run) {
  recovery.hidden = true;
  const item = retryableDownload(run);
  if (!item?.batch || runOperation || activeElsewhere) return;
  try {
    checkBatchOwner(item.batch, run.artist);
  } catch {
    return;
  }
  setText("recovery-summary", `${item.release.title} already has a batch. Retrying uses no codes.`);
  originalBatch.href = item.batch.exportUrl;
  recovery.hidden = false;
}

async function retrySavedDownload() {
  const run = currentRun;
  if (busy || activeElsewhere || loadingSavedRun || !run || !retryableDownload(run)) return;
  busy = true;
  updateControls();
  try {
    await retryBatchDownload(run, renderProgress);
  } catch (error) {
    renderProgress(run);
    exportMessage(error instanceof Error ? error.message : "Could not read the saved batch.", true);
  } finally {
    busy = false;
    updateControls();
  }
}

/** @param {CatalogRun} saved */
function showSavedRun(saved) {
  showFillStatus("");
  generationAttempted = true;
  currentRun = saved;
  codesOrigin = saved.artist.origin;
  suppliedCodes = new Map(saved.releases.filter((entry) => entry.suppliedCode)
    .map((entry) => [entry.release.id, entry.suppliedCode || ""]));
  current = { tabId: saved.tabId, artist: saved.artist, snapshot: {
    origin: saved.artist.origin, balance: saved.balance,
    releases: saved.releases.map((entry) => withMetadata(entry.release, entry.metadata || undefined)),
    excludedTracks: 0, unsupported: [], batchCount: saved.releases.filter((entry) => entry.batch).length,
  } };
  renderAccount(current);
  renderProgress(saved);
}

async function refreshSavedExport() {
  if (refreshingSaved || busy || runOperation || readingCodeId || loadingSavedRun) return;
  refreshingSaved = true;
  try {
    const active = await exportIsActive();
    const saved = await loadExportRun();
    if (busy || runOperation || readingCodeId || loadingSavedRun) return;
    const changed = activeElsewhere !== active;
    activeElsewhere = active;
    if (saved && (saved.id !== currentRun?.id || saved.revision !== currentRun?.revision || saved.updatedAt !== currentRun?.updatedAt || changed)) {
      showSavedRun(saved);
    } else if (!saved && currentRun) {
      resetExportView();
      message("The saved export was replaced in another tab. Scan catalog to begin.");
    }
    updateControls();
  } catch (error) {
    logDebugError("Could not refresh saved export progress.", error);
  } finally {
    refreshingSaved = false;
  }
}

function resetExportView() {
  currentRun = null;
  current = null;
  generationAttempted = false;
  stopRequested = false;
  exportRows = [];
  suppliedCodes.clear();
  selectedIds.clear();
  reviewedIds.clear();
  manualCodeIds.clear();
  codeChecks.clear();
  codeReadErrors.clear();
  account.hidden = true;
  csvResult.hidden = true;
  recovery.hidden = true;
  progress.hidden = true;
  exportMessage("");
  updateControls();
}

async function startNewExport() {
  const saved = currentRun;
  if (!saved || busy || runOperation || activeElsewhere) return;
  if (!window.confirm("Replace the saved export progress? Download its CSV first. Existing Bandcamp batches will remain. A new export can use more codes.")) return;
  busy = true;
  updateControls();
  try {
    await withRunLock(() => clearExportRun(saved.id));
    resetExportView();
    await scanCatalog();
  } catch (error) {
    exportMessage(error instanceof Error ? error.message : "Could not start a new export.", true);
  } finally {
    busy = false;
    updateControls();
  }
}

async function resumeSavedExport() {
  const saved = currentRun;
  if (!saved || busy || activeElsewhere || saved.status === "complete") return;
  busy = true;
  runOperation = true;
  stopRequested = false;
  updateControls();
  try {
    const matching = (await getToolsTabs()).filter((tab) => new URL(tab.url).origin === saved.artist.origin);
    const tab = matching.find((item) => item.id === saved.tabId) || matching[0];
    if (!tab) throw new Error(`Open the Tools page for ${saved.artist.name}, then click Resume.`);
    const required = saved.releases.filter((item) => !item.row && !item.batch && !item.suppliedCode && !item.generationAttempted).length * 100;
    if (required && !window.confirm(`Resume this export? It can use up to ${required.toLocaleString()} new codes. Completed releases and existing batches will be reused. Check your Bandcamp allowance before continuing.`)) return;
    await resumeCatalog(saved.id, tab.id, renderProgress, { shouldStop: () => stopRequested });
  } catch (error) {
    exportMessage(error instanceof Error ? error.message : "Could not resume the saved export.", true);
  } finally {
    runOperation = false;
    busy = false;
    if (currentRun) renderProgress(currentRun);
    updateControls();
    await refreshSavedExport();
  }
}

async function initialize() {
  updateControls();
  try {
    const saved = await loadExportRun();
    activeElsewhere = await exportIsActive();
    logDebug(saved ? `Saved export found: ${saved.status}, ${saved.releases.length} releases.` : "No saved export found.");
    if (saved) {
      showSavedRun(saved);
      return;
    }
  } catch (error) {
    exportMessage(error instanceof Error ? error.message : "Could not load the saved export.", true);
    return;
  } finally {
    loadingSavedRun = false;
    updateControls();
  }
  if (!activeElsewhere) await scanCatalog();
}

async function startCatalogExport() {
  const context = current;
  if (busy || activeElsewhere || readingCodeId || generationAttempted || !context) return;
  busy = true;
  updateControls();
  exportMessage("Checking the catalog and allowance…");
  try {
    const before = await readTools(context.tabId);
    if (before.origin !== context.artist.origin) throw new Error("The account changed. Scan the catalog again.");
    const previous = new Map(context.snapshot.releases.map((release) => [release.id, release]));
    before.releases = before.releases.map((release) => ({ ...release, ...previous.get(release.id) }));
    if ([...selectedIds].some((id) => !before.releases.some((release) => release.id === id))) {
      throw new Error("A selected release is no longer available. Scan again and review the selection.");
    }
    context.snapshot = before;
    renderAccount(context, false);
    const releases = before.releases.filter((release) => selectedIds.has(release.id));
    const count = releases.length;
    if (!count) throw new Error("Select at least one release.");
    const values = suppliedRecord();
    const summary = summarizeCodes(releases, values);
    if (summary.error) throw new Error(summary.error);
    const required = summary.required;
    if (before.balance !== null && before.balance < required) {
      throw new Error(`This export requires ${required.toLocaleString()} codes; ${before.balance.toLocaleString()} are available.`);
    }
    let unverified = 0;
    for (const release of releases) {
      const code = values[release.id];
      if (!code) continue;
      exportMessage(`Checking the existing code for ${release.title}…`);
      const check = await checkExistingCode(context, release, before, code);
      codeChecks.set(release.id, { ...check, code });
      updateSelection();
      if (check.status === "redeemed" || check.status === "not-found") {
        throw new Error(`${release.title}: ${check.message}`);
      }
      if (check.status === "unverified") unverified++;
    }
    const allowanceNote = required > 0 && before.balance === null
      ? "\n\nThe allowance could not be read. Confirm that you checked Bandcamp and have enough codes before continuing." : "";
    const suppliedNote = summary.supplied
      ? `\n\nUse ${summary.supplied} existing ${summary.supplied === 1 ? "code" : "codes"}. Confirm these codes have not already been assigned to another recipient.${unverified ? ` ${unverified} could not be verified against Bandcamp. Confirm they are unused and belong to the selected releases.` : " They were found in Bandcamp's unredeemed-code exports."}` : "";
    const action = required > 0
      ? `Export ${count} selected ${count === 1 ? "release" : "releases"} using ${required.toLocaleString()} new Bandcamp codes?`
      : `Export ${count} selected ${count === 1 ? "release" : "releases"} using supplied codes? No new codes will be generated.`;
    if (!window.confirm(`${action}${suppliedNote}${allowanceNote}\n\nContinue?`)) {
      exportMessage("");
      return;
    }
    generationAttempted = true;
    runOperation = true;
    stopRequested = false;
    message("");
    allowanceWarning.hidden = true;
    codeWarning.hidden = true;
    const run = await exportCatalog({ ...context, snapshot: { ...before, releases },
      suppliedCodes: values, allowUnknownBalance: required > 0 && before.balance === null }, renderProgress,
      { shouldStop: () => stopRequested });
    context.snapshot.balance = run.balance;
  } catch (error) {
    exportMessage(error instanceof Error ? error.message : "Could not export the catalog.", true);
  } finally {
    runOperation = false;
    busy = false;
    if (generationAttempted && !currentRun) generationAttempted = false;
    if (currentRun) renderProgress(currentRun);
    updateControls();
    await refreshSavedExport();
  }
}

scan.addEventListener("click", scanCatalog);
tabs.addEventListener("change", scanCatalog);
selectAll.addEventListener("click", () => {
  if (!current || busy || generationAttempted) return;
  const releases = current.snapshot.releases;
  for (const release of releases) reviewedIds.add(release.id);
  const allSelected = releases.every((release) => selectedIds.has(release.id));
  selectedIds = new Set(allSelected ? [] : releases.map((release) => release.id));
  renderAccount(current, false);
});
generate.addEventListener("click", startCatalogExport);
fillExisting.addEventListener("click", fillExistingCodes);
retryDownload.addEventListener("click", retrySavedDownload);
stopExport.addEventListener("click", () => {
  if (!runOperation) return;
  stopRequested = true;
  logDebug("Stop requested. Waiting for the current operation to finish.");
  exportMessage("Stopping after the current operation finishes…");
  updateControls();
});
resumeExport.addEventListener("click", resumeSavedExport);
newExport.addEventListener("click", startNewExport);
retryDetails.addEventListener("click", () => {
  if (current && !busy && !detailsLoading && !generationAttempted) loadAccountDetails(current, null, true);
});
download.addEventListener("click", () => {
  if (exportRows.length) downloadCatalogCsv(exportRows);
});
initializeDebugPane();
initializeDeveloperPane();
watchExportRun(() => { refreshSavedExport(); });
setInterval(() => { refreshSavedExport(); }, 1500);
initialize();
