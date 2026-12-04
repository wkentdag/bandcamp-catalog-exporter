import { withStateLock } from "./run-lock.js";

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

// Keep the generation receipt even if the exporter tab closes during the request.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.source !== "bandcamp-catalog-exporter-generation" || sender.id !== chrome.runtime.id ||
      !sender.url?.startsWith(chrome.runtime.getURL("export.html"))) return;
  withStateLock(async () => {
    const { currentExport: run } = await chrome.storage.local.get("currentExport");
    const request = message.request;
    const item = run?.releases?.find((entry) => entry.release.id === request?.releaseId);
    if (!run || run.id !== request?.runId || run.status !== "running" || !item ||
        item.groupName !== request.groupName || run.artist.origin !== request.origin || run.tabId !== message.tabId) {
      throw new Error("The generation request does not match the saved export.");
    }
    if (item.batch) return { batch: item.batch, balance: run.balance };
    if (item.generationDispatched) throw new Error("Generation was already requested. Resume to check the named batch.");
    const tab = await chrome.tabs.get(message.tabId).catch((error) => {
      throw Object.assign(error, { generationConfirmed: false });
    });
    const url = new URL(tab.url || "about:blank");
    if (url.origin !== run.artist.origin || !/^\/tools\/?$/.test(url.pathname)) {
      throw Object.assign(new Error("The Tools account changed."), { generationConfirmed: false });
    }
    item.generationAttempted = true;
    item.generationDispatched = true;
    run.revision = (run.revision || 0) + 1;
    run.updatedAt = new Date().toISOString();
    await chrome.storage.local.set({ currentExport: run });
    // This bounded operation can outlast the worker's idle interval.
    const keepAlive = setInterval(() => { chrome.runtime.getPlatformInfo().catch(() => {}); }, 20000);
    try {
      const response = await chrome.tabs.sendMessage(message.tabId, {
        source: "bandcamp-catalog-exporter-generation-driver", command: "generate-batch", request,
      });
      if (!response?.ok) {
        if (response?.generationConfirmed === false) {
          item.generationAttempted = false;
          item.generationDispatched = false;
        }
        throw Object.assign(new Error(response?.error || "Bandcamp did not confirm generation."),
          { generationConfirmed: response?.generationConfirmed });
      }
      const batch = response.data?.batch;
      if (batch?.name !== item.groupName || batch.bandId !== run.artist.id || new URL(batch.releaseUrl).origin !== run.artist.origin) {
        throw new Error("The generated batch does not match the saved export.");
      }
      item.batch = batch;
      item.status = "reading";
      run.balance = response.data.balance;
      return response.data;
    } catch (error) {
      item.status = "error";
      item.error = error.message;
      run.status = "failed";
      run.error = `${item.release.title}: ${error.message}`;
      throw error;
    } finally {
      clearInterval(keepAlive);
      run.revision = (run.revision || 0) + 1;
      run.updatedAt = new Date().toISOString();
      await chrome.storage.local.set({ currentExport: run });
    }
  }).then(
    (data) => respond({ ok: true, data }),
    (error) => respond({ ok: false, error: error.message, generationConfirmed: error.generationConfirmed }),
  );
  return true;
});
