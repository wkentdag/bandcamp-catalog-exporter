// @ts-check

import { getToolsTabs, readTools, readExistingBatch } from "./browser.js";
import { parseArtist, fetchBandcampText, isBandcampUrl } from "./bandcamp-data.js";

/** @typedef {import('./bandcamp-data.js').Artist} Artist */
/** @typedef {import('./bandcamp-data.js').Batch} Batch */

const tabs = /** @type {HTMLSelectElement} */ (document.getElementById("tools-tab"));
const picker = /** @type {HTMLElement} */ (document.getElementById("tab-picker"));
const scan = /** @type {HTMLButtonElement} */ (document.getElementById("scan"));
const account = /** @type {HTMLElement} */ (document.getElementById("account"));
const status = /** @type {HTMLElement} */ (document.getElementById("status"));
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
    type.className = "muted";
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
  scan.disabled = true;
  scan.textContent = "Scanning…";
  tabs.disabled = true;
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
    scan.disabled = false;
    scan.textContent = "Scan catalog";
    tabs.disabled = false;
  }
}

scan.addEventListener("click", scanCatalog);
tabs.addEventListener("change", scanCatalog);
scanCatalog();
