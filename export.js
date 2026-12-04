// @ts-check

import { getToolsTabs, readTools, readExistingBatch, checkForm } from "./browser.js";
import { parseArtist, fetchBandcampText, inspectCodeExport, isBandcampUrl } from "./bandcamp-data.js";

/** @typedef {import('./bandcamp-data.js').ToolsSnapshot} ToolsSnapshot */
/** @typedef {import('./bandcamp-data.js').Artist} Artist */
/** @typedef {import('./bandcamp-data.js').Batch} Batch */

const tabs = /** @type {HTMLSelectElement} */ (document.getElementById("tools-tab"));
const refresh = /** @type {HTMLButtonElement} */ (document.getElementById("refresh-tabs"));
const scan = /** @type {HTMLButtonElement} */ (document.getElementById("scan"));
const batchCheck = /** @type {HTMLButtonElement} */ (document.getElementById("batch-check"));
const formCheck = /** @type {HTMLButtonElement} */ (document.getElementById("form-check"));
const account = /** @type {HTMLElement} */ (document.getElementById("account"));
const status = /** @type {HTMLElement} */ (document.getElementById("status"));
const batchStatus = /** @type {HTMLElement} */ (document.getElementById("batch-status"));
const formStatus = /** @type {HTMLElement} */ (document.getElementById("form-status"));

/** @type {ToolsSnapshot | null} */
let snapshot = null;
/** @type {Artist | null} */
let artist = null;

/** @param {boolean} busy */
function updateButtons(busy) {
  tabs.disabled = busy;
  refresh.disabled = busy;
  scan.disabled = busy || !tabs.value;
  batchCheck.disabled = busy || !snapshot?.batchCount;
  formCheck.disabled = busy || !snapshot?.releases.length || (snapshot.balance ?? 0) < 100;
}

/** @param {HTMLElement} target @param {string} text @param {boolean} [error] */
function message(target, text, error = false) {
  target.textContent = text;
  target.classList.toggle("error", error);
}

/** @param {() => Promise<void>} action @param {HTMLElement} [target] */
async function run(action, target = status) {
  updateButtons(true);
  try {
    await action();
  } catch (error) {
    message(target, error instanceof Error ? error.message : "The Bandcamp check failed.", true);
  } finally {
    updateButtons(false);
  }
}

/** @param {string} id @param {string} text */
function setText(id, text) {
  const element = document.getElementById(id);
  if (element) element.textContent = text;
}

function clearAccount() {
  snapshot = null;
  artist = null;
  account.hidden = true;
  message(batchStatus, "");
  message(formStatus, "");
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

async function readAccount() {
  clearAccount();
  message(status, "Reading Bandcamp account…");
  const result = await readTools(Number(tabs.value));
  const origin = new URL(result.origin);
  if (!isBandcampUrl(origin) || origin.hostname === "bandcamp.com" || origin.origin !== result.origin) {
    throw new Error("Open your artist's Bandcamp Tools page.");
  }
  const owner = parseArtist(await fetchBandcampText(`${origin.origin}/`), origin.origin);
  if (result.batchCount) checkBatchOwner(await readExistingBatch(Number(tabs.value)), owner);
  snapshot = result;
  artist = owner;
  setText("artist-name", owner.name);
  setText("artist-details", origin.hostname);
  setText("allowance", result.balance === null ? "Code allowance could not be read." : `${result.balance.toLocaleString()} codes remaining`);

  const list = document.getElementById("release-list");
  list?.replaceChildren();
  for (const release of result.releases) {
    const item = document.createElement("li");
    item.textContent = `${release.title} — ${release.type === "album" ? "Album" : "Track"}`;
    list?.append(item);
  }
  setText("release-summary", `${result.releases.length} releases found. ${result.excludedTracks} album tracks excluded.`);
  const unsupported = document.getElementById("unsupported-list");
  unsupported?.replaceChildren();
  for (const title of result.unsupported) {
    const item = document.createElement("li");
    item.textContent = `Unsupported release option: ${title}`;
    unsupported?.append(item);
  }
  setText("form-description", result.releases.length
    ? `Checks ${result.releases[0].title}. Opens and cancels the 100-code confirmation, then restores your form values. Requires at least 100 available codes.`
    : "No release is available for the form check.");
  account.hidden = false;
  message(status, "Account read. No codes generated.");
}

async function refreshTabs() {
  const preferred = tabs.value || new URL(location.href).searchParams.get("tab");
  clearAccount();
  const found = await getToolsTabs();
  tabs.replaceChildren(new Option("Choose a Tools tab", ""));
  for (const tab of found) tabs.add(new Option(new URL(tab.url).hostname, String(tab.id)));
  const selected = found.find((tab) => String(tab.id) === preferred) || (found.length === 1 ? found[0] : null);
  tabs.value = selected ? String(selected.id) : "";
  if (selected) await readAccount();
  else message(status, found.length ? "Choose a Tools tab to read your account." : "Open your artist's Bandcamp Tools page, sign in, then click Refresh tabs.");
}

refresh.addEventListener("click", () => run(refreshTabs));
scan.addEventListener("click", () => run(readAccount));
tabs.addEventListener("change", () => {
  clearAccount();
  if (tabs.value) run(readAccount);
  else { message(status, "Choose a Tools tab."); updateButtons(false); }
});

batchCheck.addEventListener("click", () => run(async () => {
  if (!artist) throw new Error("Read the account first.");
  message(batchStatus, "Reading the existing batch…");
  const batch = await readExistingBatch(Number(tabs.value));
  checkBatchOwner(batch, artist);
  const result = inspectCodeExport(await fetchBandcampText(batch.exportUrl));
  if (new URL(result.redemptionUrl).origin !== artist.origin) {
    throw new Error("The redemption URL does not match this artist account.");
  }
  message(batchStatus, `Read ${result.count} codes from “${batch.name}”. The redemption URL matches this artist. No codes redeemed.`);
}, batchStatus));

formCheck.addEventListener("click", () => run(async () => {
  if (!snapshot?.releases.length) throw new Error("Read an account with releases first.");
  message(formStatus, "Checking and cancelling the generation form…");
  const tabId = Number(tabs.value);
  const before = await readTools(tabId);
  if (before.origin !== snapshot.origin) throw new Error("The account changed. Read the account again.");
  const result = await checkForm(tabId, snapshot.releases[0].id);
  const after = await readTools(tabId);
  if (before.balance !== after.balance || before.batchCount !== after.batchCount) {
    throw new Error("The allowance or batch count changed during the check. Inspect the Tools page.");
  }
  message(formStatus, `${result} The allowance and batch count are unchanged.`);
}, formStatus));

run(refreshTabs);
