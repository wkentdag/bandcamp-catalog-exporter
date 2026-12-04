// @ts-check

import { getToolsTabs, readTools, readExistingBatch, generateBatch } from "./browser.js";
import { parseArtist, parseRelease, parseCodeExport, fetchBandcampText, isBandcampUrl } from "./bandcamp-data.js";
import { downloadCatalogCsv } from "./csv.js";

/** @typedef {import('./bandcamp-data.js').Artist} Artist */
/** @typedef {import('./bandcamp-data.js').Batch} Batch */
/** @typedef {import('./bandcamp-data.js').ToolsSnapshot} ToolsSnapshot */
/** @typedef {import('./csv.js').ExportRow} ExportRow */

const tabs = /** @type {HTMLSelectElement} */ (document.getElementById("tools-tab"));
const picker = /** @type {HTMLElement} */ (document.getElementById("tab-picker"));
const scan = /** @type {HTMLButtonElement} */ (document.getElementById("scan"));
const account = /** @type {HTMLElement} */ (document.getElementById("account"));
const status = /** @type {HTMLElement} */ (document.getElementById("status"));
const releasePicker = /** @type {HTMLSelectElement} */ (document.getElementById("release"));
const generate = /** @type {HTMLButtonElement} */ (document.getElementById("generate"));
const exportStatus = /** @type {HTMLElement} */ (document.getElementById("export-status"));
const csvResult = /** @type {HTMLElement} */ (document.getElementById("csv-result"));
const download = /** @type {HTMLButtonElement} */ (document.getElementById("download"));

/** @type {{ tabId: number, artist: Artist, snapshot: ToolsSnapshot } | null} */
let current = null;
/** @type {ExportRow | null} */
let exportRow = null;
let busy = false;
let generationAttempted = false;

function updateControls() {
  scan.disabled = busy;
  tabs.disabled = busy;
  releasePicker.disabled = busy || generationAttempted;
  generate.disabled = busy || generationAttempted || !current || !releasePicker.value ||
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

/** @param {Batch} batch @param {Artist} owner */
function checkBatchOwner(batch, owner) {
  if (batch.bandId !== owner.id || new URL(batch.releaseUrl).origin !== owner.origin) {
    throw new Error("This batch does not match the artist account. Label accounts are not verified yet.");
  }
  const url = new URL(batch.exportUrl);
  if (url.origin !== "https://bandcamp.com" || url.pathname !== "/download_codes.csv" ||
      url.searchParams.get("band_id") !== owner.id || url.searchParams.get("id") !== batch.batchId) {
    throw new Error("The batch export URL does not match the account and batch.");
  }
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
  setText("artist-name", owner.name);
  const balance = result.balance === null ? "Code allowance unavailable" : `${result.balance.toLocaleString()} codes remaining`;
  setText("catalog-summary", `${balance} · ${result.releases.length} ${result.releases.length === 1 ? "release" : "releases"}`);

  const list = document.getElementById("release-list");
  list?.replaceChildren();
  releasePicker.replaceChildren(new Option("Choose a release", ""));
  for (const release of result.releases) {
    const item = document.createElement("li");
    const title = document.createElement("span");
    title.textContent = release.title;
    const type = document.createElement("span");
    type.className = "muted";
    type.textContent = release.type === "album" ? "Album" : "Track";
    item.append(title, type);
    list?.append(item);
    releasePicker.add(new Option(release.title, release.id));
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

async function exportRelease() {
  const context = current;
  const release = context?.snapshot.releases.find((item) => item.id === releasePicker.value);
  if (busy || generationAttempted || !context || !release) return;
  busy = true;
  updateControls();
  const groupName = `catalog-export-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  exportMessage(`Generating 100 codes for ${release.title}…`);
  try {
    const before = await readTools(context.tabId);
    if (before.origin !== context.artist.origin) throw new Error("The account changed. Scan the catalog again.");
    if ((before.balance ?? 0) < 100) throw new Error("At least 100 available codes are required.");
    generationAttempted = true;
    const result = await generateBatch(context.tabId, {
      origin: context.artist.origin, releaseId: release.id, groupName,
    });
    checkBatchOwner(result.batch, context.artist);
    context.snapshot.balance = result.balance;
    const balance = result.balance === null ? "Code allowance unavailable" : `${result.balance.toLocaleString()} codes remaining`;
    setText("catalog-summary", `${balance} · ${context.snapshot.releases.length} releases`);
    exportMessage("Reading the new batch…");
    const metadata = parseRelease(await fetchBandcampText(result.batch.releaseUrl), release.id, context.artist.origin);
    const codes = parseCodeExport(await fetchBandcampText(result.batch.exportUrl));
    if (new URL(codes.redemptionUrl).origin !== context.artist.origin) {
      throw new Error("The redemption URL does not match the artist account.");
    }
    exportRow = { ...metadata, code: codes.codes[0], redemptionUrl: codes.redemptionUrl };
    setText("csv-ready", `${metadata.artistName} — ${metadata.releaseName}. One code is ready to download.`);
    csvResult.hidden = false;
    exportMessage("CSV ready. Download it before closing this tab.");
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Could not export the release.";
    exportMessage(generationAttempted
      ? `${detail} Check Bandcamp for batch “${groupName}” before trying again.` : detail, true);
  } finally {
    busy = false;
    updateControls();
  }
}

scan.addEventListener("click", scanCatalog);
tabs.addEventListener("change", scanCatalog);
releasePicker.addEventListener("change", updateControls);
generate.addEventListener("click", exportRelease);
download.addEventListener("click", () => {
  if (exportRow) downloadCatalogCsv([exportRow]);
});
scanCatalog();
