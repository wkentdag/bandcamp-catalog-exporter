// Keep Chrome API calls here; use JSDoc types from the data and catalog modules.

import { logDebug, logDebugError } from "./debug.js";
import { withStateLock } from "./run-lock.js";

/** @returns {string} */
export function getExtensionVersion() {
  return chrome.runtime.getManifest().version;
}

/** @param {string} origin @returns {Promise<void>} */
export async function requireHostAccess(origin) {
  const allowed = await chrome.permissions.contains({ origins: [`${origin}/*`] });
  logDebug(`Chrome site access for ${origin}: ${allowed ? "granted" : "not granted"}.`);
  if (!allowed) {
    throw new Error(`Chrome has not granted access to ${origin}. Open this extension's details in chrome://extensions and allow Bandcamp under Site access.`);
  }
}

/** @returns {Promise<{ id: number, title: string, url: string }[]>} */
export async function getToolsTabs() {
  const tabs = await chrome.tabs.query({ url: "https://*.bandcamp.com/tools*" });
  return tabs.filter((tab) => tab.id != null && tab.url &&
    /^\/tools\/?$/.test(new URL(tab.url).pathname))
    .map((tab) => ({ id: tab.id, title: tab.title || tab.url, url: tab.url }));
}

/** @param {number} tabId @returns {Promise<import('./bandcamp-data.js').ToolsSnapshot>} */
export async function readTools(tabId) {
  const snapshot = await sendCommand(tabId, "read-tools");
  if (snapshot?.driverVersion !== 2) throw new Error("Reload your Bandcamp Tools tab to use the updated exporter.");
  return snapshot;
}

/** @param {number} tabId @returns {Promise<{ origin: string, batches: import('./bandcamp-data.js').BatchSummary[] }>} */
export function readBatchInventory(tabId) {
  return sendCommand(tabId, "read-batches");
}

/** @param {number} tabId @returns {Promise<import('./bandcamp-data.js').Batch>} */
export function readExistingBatch(tabId) {
  return sendCommand(tabId, "read-batch");
}

/** @param {number} tabId @param {import('./bandcamp-data.js').BatchSummary} batch @returns {Promise<import('./bandcamp-data.js').Batch>} */
export function readCodeBatch(tabId, batch) {
  return sendCommand(tabId, "read-batch", { groupName: batch.name, releaseUrl: batch.releaseUrl, rowIndex: batch.rowIndex });
}

/** @param {number} tabId @param {string} releaseId @returns {Promise<string>} */
export function checkForm(tabId, releaseId) {
  return sendCommand(tabId, "check-form", { releaseId });
}

/**
 * @param {number} tabId
 * @param {import('./bandcamp-data.js').GenerationRequest} request
 * @returns {Promise<{ batch: import('./bandcamp-data.js').Batch, balance: number | null }>}
 */
export async function generateBatch(tabId, request) {
  const response = await chrome.runtime.sendMessage({ source: "bandcamp-catalog-exporter-generation", tabId, request });
  if (!response?.ok) {
    throw Object.assign(new Error(response?.error || "Code generation was interrupted. Resume to check the named batch."),
      { generationConfirmed: response?.generationConfirmed });
  }
  return response.data;
}

let storageConfigured = false;
// Module state belongs to this exporter tab and resets when it closes.
let metadataCacheEnabled = true;

/** @param {boolean} enabled */
export function setMetadataCacheEnabled(enabled) {
  metadataCacheEnabled = enabled;
  logDebug(`Metadata cache ${enabled ? "enabled" : "disabled"} for this tab.`);
}

/** @returns {Promise<number>} */
export async function clearMetadataCache() {
  const stored = await chrome.storage.local.get(null);
  const keys = Object.keys(stored).filter((key) => key.startsWith("metadata:"));
  if (keys.length) await chrome.storage.local.remove(keys);
  logDebug(`Cleared metadata cache for ${keys.length} accounts. Saved exports were preserved.`);
  return keys.length;
}

/** @returns {Promise<void>} */
async function configureStorage() {
  if (storageConfigured) return;
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  storageConfigured = true;
}

/** @param {string} origin @param {string} [bandId] @returns {Promise<import('./bandcamp-data.js').MetadataCache | null>} */
export async function loadMetadataCache(origin, bandId = "") {
  if (!metadataCacheEnabled) {
    logDebug(`Metadata cache read bypassed for ${origin}.`);
    return null;
  }
  const key = `metadata:${origin}`;
  const result = await chrome.storage.local.get(key);
  const cache = result[key];
  if (!cache || cache.artist?.origin !== origin || !cache.artist.id ||
      (bandId && cache.artist.id !== bandId) || !cache.releases || typeof cache.releases !== "object") return null;
  return cache;
}

/** @param {import('./bandcamp-data.js').MetadataCache} cache @returns {Promise<void>} */
export async function saveMetadataCache(cache) {
  if (!metadataCacheEnabled) {
    logDebug(`Metadata cache write bypassed for ${cache.artist.origin}.`);
    return;
  }
  await configureStorage();
  await chrome.storage.local.set({ [`metadata:${cache.artist.origin}`]: cache });
}

/** @returns {Promise<import('./catalog.js').CatalogRun | null>} */
export async function loadExportRun() {
  const { currentExport } = await chrome.storage.local.get("currentExport");
  return currentExport || null;
}

/** @param {import('./catalog.js').CatalogRun} run @param {boolean} [create] @returns {Promise<void>} */
export async function saveExportRun(run, create = false) {
  await withStateLock(async () => {
    await configureStorage();
    const saved = await loadExportRun();
    if (create ? !!saved : saved?.id !== run.id) {
      throw new Error("Saved export progress changed. Open the saved export or choose Start new export.");
    }
    run.revision = (saved?.revision || 0) + 1;
    await chrome.storage.local.set({ currentExport: run });
  });
}

/** @param {string} runId @returns {Promise<void>} */
export async function clearExportRun(runId) {
  await withStateLock(async () => {
    if ((await loadExportRun())?.id !== runId) throw new Error("The saved export changed. Reload the exporter.");
    await chrome.storage.local.remove("currentExport");
  });
}

/** @param {() => void} listener */
export function watchExportRun(listener) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.currentExport) listener();
  });
}

/** @param {number} tabId @param {string} command @param {object} [payload] */
async function sendCommand(tabId, command, payload = {}) {
  let response;
  const started = performance.now();
  logDebug(`Tools command ${command} started (tab ${tabId}).`);
  try {
    response = await chrome.tabs.sendMessage(tabId, {
      source: "bandcamp-catalog-exporter", command, ...payload,
    });
  } catch (error) {
    logDebugError(`Tools command ${command} could not reach tab ${tabId}.`, error);
    throw new Error("Reload your Bandcamp Tools tab, then click Scan catalog.");
  }
  if (!response?.ok) {
    const error = new Error(response?.error || "Bandcamp page check failed.");
    logDebugError(`Tools command ${command} failed after ${Math.round(performance.now() - started)} ms.`, error);
    throw error;
  }
  logDebug(`Tools command ${command} completed in ${Math.round(performance.now() - started)} ms.`);
  return response.data;
}
