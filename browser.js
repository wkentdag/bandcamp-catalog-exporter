// Keep Chrome API calls here; use JSDoc types from the data and catalog modules.

/** @returns {Promise<{ id: number, title: string, url: string }[]>} */
export async function getToolsTabs() {
  const tabs = await chrome.tabs.query({ url: "https://*.bandcamp.com/tools*" });
  return tabs.filter((tab) => tab.id != null && tab.url &&
    /^\/tools\/?$/.test(new URL(tab.url).pathname))
    .map((tab) => ({ id: tab.id, title: tab.title || tab.url, url: tab.url }));
}

/** @param {number} tabId @returns {Promise<import('./bandcamp-data.js').ToolsSnapshot>} */
export function readTools(tabId) {
  return sendCommand(tabId, "read-tools");
}

/** @param {number} tabId @returns {Promise<import('./bandcamp-data.js').Batch>} */
export function readExistingBatch(tabId) {
  return sendCommand(tabId, "read-batch");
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
export function generateBatch(tabId, request) {
  return sendCommand(tabId, "generate-batch", { request });
}

let storageConfigured = false;

/** @param {import('./catalog.js').CatalogRun} run @returns {Promise<void>} */
export async function saveExportRun(run) {
  if (!storageConfigured) {
    await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    storageConfigured = true;
  }
  await chrome.storage.local.set({ currentExport: run });
}

/** @param {number} tabId @param {string} command @param {object} [payload] */
async function sendCommand(tabId, command, payload = {}) {
  let response;
  try {
    response = await chrome.tabs.sendMessage(tabId, {
      source: "bandcamp-catalog-exporter", command, ...payload,
    });
  } catch {
    throw new Error("Reload your Bandcamp Tools tab, then click Scan catalog.");
  }
  if (!response?.ok) throw new Error(response?.error || "Bandcamp page check failed.");
  return response.data;
}
