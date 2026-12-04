// @ts-check

import { getToolsTabs, readTools, readExistingBatch } from "./browser.js";
import { parseArtist, checkBatchOwner, fetchBandcampText, isBandcampUrl } from "./bandcamp-data.js";
import { downloadCatalogCsv } from "./csv.js";
import { exportCatalog } from "./catalog.js";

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

/** @type {ExportContext | null} */
let current = null;
/** @type {ExportRow[]} */
let exportRows = [];
let busy = false;
let generationAttempted = false;

function updateControls() {
  scan.disabled = busy;
  tabs.disabled = busy;
  generate.disabled = busy || generationAttempted || !current?.snapshot.releases.length ||
    (current.snapshot.balance ?? 0) < 100;
}

/** @param {string} text @param {boolean} [error] */
function exportMessage(text, error = false) {
  exportStatus.textContent = text;
  exportStatus.hidden = !text;
  exportStatus.classList.toggle("error", error);
}

/** @param {string} text @param {boolean} [error] */
function message(text, error = false) {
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
  const result = await readTools(tabId);
  const origin = new URL(result.origin);
  if (!isBandcampUrl(origin) || origin.hostname === "bandcamp.com" || origin.origin !== result.origin) {
    throw new Error("Open your artist's Bandcamp Tools page.");
  }
  const owner = parseArtist(await fetchBandcampText(`${origin.origin}/`), origin.origin);
  if (result.batchCount) checkBatchOwner(await readExistingBatch(tabId), owner);
  current = { tabId, artist: owner, snapshot: result };
  renderAccount(current);
}

/** @param {ExportContext} context */
function renderAccount(context) {
  const { artist: owner, snapshot: result } = context;
  setText("artist-name", owner.name);
  const balance = result.balance === null ? "Code allowance unavailable" : `${result.balance.toLocaleString()} codes remaining`;
  setText("catalog-summary", `${balance} · ${result.releases.length} ${result.releases.length === 1 ? "release" : "releases"}`);

  const list = document.getElementById("release-list");
  list?.replaceChildren();
  for (const release of result.releases) {
    const item = document.createElement("li");
    const title = document.createElement("span");
    title.textContent = release.title;
    const type = document.createElement("span");
    type.className = "muted release-state";
    type.textContent = release.type === "album" ? "Album" : "Track";
    item.append(title, type);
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
  message("");
}

async function scanCatalog() {
  busy = true;
  current = null;
  updateControls();
  scan.textContent = "Scanning…";
  account.hidden = true;
  message("Scanning catalog…");
  try {
    const preferred = tabs.value || new URL(location.href).searchParams.get("tab");
    const found = await getToolsTabs();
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
  const completed = run.releases.filter((item) => item.status === "complete").length;
  progress.hidden = false;
  progress.max = run.releases.length;
  progress.value = completed;
  const states = {
    pending: run.status === "failed" ? "Not processed" : "Queued",
    generating: "Generating…", reading: "Reading…", complete: "Done", error: "Failed",
  };
  const items = document.querySelectorAll("#release-list li");
  run.releases.forEach((item, index) => {
    const state = items[index]?.querySelector(".release-state");
    if (state) {
      state.textContent = states[item.status];
      state.classList.toggle("error", item.status === "error");
    }
  });
  const balance = run.balance === null ? "Code allowance unavailable" : `${run.balance.toLocaleString()} codes remaining`;
  setText("catalog-summary", `${balance} · ${run.releases.length} releases`);
  if (run.status === "complete") {
    exportRows = run.releases.flatMap((item) => item.row ? [item.row] : []);
    setText("csv-ready", `${run.artist.name} · ${exportRows.length} codes ready to download.`);
    csvResult.hidden = false;
    exportMessage(`${completed} of ${run.releases.length} releases complete. CSV ready.`);
  } else if (run.status === "failed") {
    exportMessage(`Stopped after ${completed} of ${run.releases.length} releases. ${run.error}`, true);
  } else {
    const active = run.releases.find((item) => item.status === "generating" || item.status === "reading");
    exportMessage(`${completed} of ${run.releases.length} releases complete.${active ? ` ${states[active.status]} ${active.release.title}` : ""}`);
  }
}

async function startCatalogExport() {
  const context = current;
  if (busy || generationAttempted || !context) return;
  busy = true;
  updateControls();
  exportMessage("Checking the catalog and allowance…");
  try {
    const before = await readTools(context.tabId);
    if (before.origin !== context.artist.origin) throw new Error("The account changed. Scan the catalog again.");
    context.snapshot = before;
    renderAccount(context);
    const count = before.releases.length;
    if (!count) throw new Error("No releases are available to export.");
    const required = count * 100;
    if (before.balance === null) throw new Error("The code allowance could not be read. Scan the catalog again.");
    if (before.balance < required) {
      throw new Error(`This export requires ${required.toLocaleString()} codes; ${before.balance.toLocaleString()} are available.`);
    }
    if (!window.confirm(`Generate 100 new codes for each of ${count} ${count === 1 ? "release" : "releases"}?\n\nThis uses ${required.toLocaleString()} Bandcamp codes. Continue?`)) {
      exportMessage("");
      return;
    }
    generationAttempted = true;
    const run = await exportCatalog(context, renderProgress);
    context.snapshot.balance = run.balance;
  } catch (error) {
    exportMessage(error instanceof Error ? error.message : "Could not export the catalog.", true);
  } finally {
    busy = false;
    updateControls();
  }
}

scan.addEventListener("click", scanCatalog);
tabs.addEventListener("change", scanCatalog);
generate.addEventListener("click", startCatalogExport);
download.addEventListener("click", () => {
  if (exportRows.length) downloadCatalogCsv(exportRows);
});
scanCatalog();
