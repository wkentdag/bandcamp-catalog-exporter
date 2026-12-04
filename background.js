/**
 * Open the exporter page in a new tab.
 * @param {{ id?: number }} tab
 * @returns {Promise<void>}
 */
async function openExporter(tab) {
  const url = new URL(chrome.runtime.getURL("export.html"));
  if (typeof tab.id === "number") url.searchParams.set("tab", String(tab.id));
  await chrome.tabs.create({
    url: url.href,
  });
}

chrome.action.onClicked.addListener(openExporter);
