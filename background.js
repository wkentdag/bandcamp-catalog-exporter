/**
 * Open the exporter page in a new tab.
 * @returns {Promise<void>}
 */
async function openExporter() {
  await chrome.tabs.create({
    url: chrome.runtime.getURL("export.html"),
  });
}

chrome.action.onClicked.addListener(openExporter);
