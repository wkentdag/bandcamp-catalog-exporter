// This content script operates only the observed artist Tools page.
// Only the explicit generate-batch command confirms code generation.
(() => {
  const FORM = 'form[data-test="codes-form"]';
  const DIALOG = '[data-test="generate-codes-dialog"]';

  /** @returns {import('./bandcamp-data.js').BatchSummary[]} */
  function batchSummaries() {
    return [...document.querySelectorAll('table[data-test="codes-table"] tbody tr')].flatMap((row, rowIndex) => {
      const release = row.querySelector("td.release-title a");
      if (!(row instanceof HTMLTableRowElement) || !(release instanceof HTMLAnchorElement)) return [];
      const counts = row.cells[2]?.textContent.match(/([\d,]+)\s+of\s+([\d,]+)\s+codes redeemed/i);
      if (!counts) return [];
      const redeemed = Number(counts[1].replaceAll(",", ""));
      const total = Number(counts[2].replaceAll(",", ""));
      if (!Number.isSafeInteger(total) || !Number.isSafeInteger(redeemed) || redeemed > total) return [];
      const redeemedLink = row.cells[2].querySelector('a[href*="/redeemed_codes.csv"]');
      return [{ name: row.cells[1].textContent.trim(), releaseUrl: release.href,
        rowIndex, redeemed, total, remaining: total - redeemed,
        redeemedUrl: redeemedLink instanceof HTMLAnchorElement ? redeemedLink.href : null }];
    });
  }

  async function readBatchInventory() {
    if (!/^\/tools\/?$/.test(location.pathname)) throw new Error("Open your Bandcamp Tools page.");
    await waitFor(() => document.querySelector('table[data-test="codes-table"] tbody') || document.querySelector(FORM),
      "the code batch table", 45000);
    return { origin: location.origin, batches: batchSummaries() };
  }

  /** @param {string} selector @returns {HTMLElement} */
  function required(selector) {
    const element = document.querySelector(selector);
    if (!(element instanceof HTMLElement)) {
      throw new Error("The expected Bandcamp controls were not found. Sign in and open Track/album codes.");
    }
    return element;
  }

  /** @returns {{ form: HTMLFormElement, select: HTMLSelectElement, name: HTMLInputElement, quantity: HTMLInputElement, submit: HTMLButtonElement }} */
  function controls() {
    if (!/^\/tools\/?$/.test(location.pathname)) throw new Error("Open the Bandcamp Tools page.");
    const form = required(FORM);
    const select = required(`${FORM} select[data-test="tralbum"]`);
    const name = required(`${FORM} input[data-test="group-name"]`);
    const quantity = required(`${FORM} input[data-test="quantity"]`);
    const submit = required(`${FORM} button[type="submit"]`);
    if (!(form instanceof HTMLFormElement) || !(select instanceof HTMLSelectElement) ||
        !(name instanceof HTMLInputElement) || !(quantity instanceof HTMLInputElement) ||
        !(submit instanceof HTMLButtonElement) || submit.textContent.trim() !== "Generate codes" ||
        quantity.min !== "100" || quantity.step !== "100") {
      throw new Error("The Bandcamp generation form has changed. Check its controls before continuing.");
    }
    return { form, select, name, quantity, submit };
  }

  /** @returns {Promise<import('./bandcamp-data.js').ToolsSnapshot>} */
  async function readTools() {
    if (!/^\/tools\/?$/.test(location.pathname)) throw new Error("Open your Bandcamp Tools page.");
    // Bandcamp mounts the code form after its account data has loaded.
    await waitFor(() => {
      const form = document.querySelector(FORM);
      return form?.querySelector('[data-test="tralbum"]') &&
        form.querySelector('[data-test="group-name"]') &&
        form.querySelector('[data-test="quantity"]') &&
        form.querySelector('button[type="submit"]') ? true : null;
    }, "Bandcamp to finish loading the code form", 45000);
    const { select, quantity } = controls();
    const releases = [];
    const seen = new Set();
    const unsupported = [];
    let excludedTracks = 0;
    for (const option of select.options) {
      if (option.disabled || !option.value) continue;
      const group = option.parentElement;
      const hasAlbum = group instanceof HTMLOptGroupElement &&
        [...group.querySelectorAll("option")].some((item) => /^a\d+$/.test(item.value));
      if (/^t\d+$/.test(option.value) && hasAlbum) {
        excludedTracks++;
        continue;
      }
      const type = /^a\d+$/.test(option.value) ? "album" : /^t\d+$/.test(option.value) ? "track" : null;
      if (!type) {
        unsupported.push(option.textContent.trim());
        continue;
      }
      if (seen.has(option.value)) continue;
      seen.add(option.value);
      const title = type === "album" && group instanceof HTMLOptGroupElement
        ? group.label : option.textContent.trim().replace(/ \(all tracks\)$/, "");
      releases.push({ id: option.value, title, type });
    }

    const descriptions = (quantity.getAttribute("aria-describedby") || "").split(/\s+/);
    const balanceText = descriptions.map((id) => document.getElementById(id)?.textContent || "").join(" ");
    const match = balanceText.match(/([\d,]+)\s+remaining/i);
    const displayed = match ? Number(match[1].replaceAll(",", "")) : null;
    const maximum = /^\d+$/.test(quantity.max) ? Number(quantity.max) : null;
    if (displayed !== null && maximum !== null && displayed !== maximum) {
      throw new Error("The displayed allowance and quantity limit differ. Check the Tools page.");
    }
    return {
      driverVersion: 2,
      origin: location.origin,
      balance: displayed ?? maximum,
      releases, excludedTracks, unsupported,
      batchCount: document.querySelectorAll('table[data-test="codes-table"] tbody tr').length,
      batches: batchSummaries(),
    };
  }

  /** @template T @param {() => T | null} read @param {string} description @param {number} [timeoutMs] @returns {Promise<T>} */
  function waitFor(read, description, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const observer = new MutationObserver(check);
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(new Error(`Timed out waiting for ${description}. Check the Tools page.`));
      }, timeoutMs);
      function check() {
        try {
          const result = read();
          if (result) {
            observer.disconnect();
            clearTimeout(timeout);
            resolve(result);
          }
        } catch (error) {
          observer.disconnect();
          clearTimeout(timeout);
          reject(error);
        }
      }
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
      check();
    });
  }

  /** @param {string} [groupName] @returns {HTMLTableRowElement | null} */
  function findBatchRow(groupName) {
    const row = [...document.querySelectorAll('table[data-test="codes-table"] tbody tr')]
      .find((row) => row instanceof HTMLTableRowElement &&
        (!groupName || row.cells[1]?.textContent.trim() === groupName));
    return row instanceof HTMLTableRowElement ? row : null;
  }

  /** @param {string} [groupName] @param {string} [expectedReleaseUrl] @param {number} [rowIndex] @returns {Promise<import('./bandcamp-data.js').Batch>} */
  async function readBatch(groupName, expectedReleaseUrl, rowIndex) {
    if (!/^\/tools\/?$/.test(location.pathname)) throw new Error("Open your Bandcamp Tools page.");
    const row = rowIndex == null ? findBatchRow(groupName)
      : document.querySelectorAll('table[data-test="codes-table"] tbody tr')[rowIndex];
    if (!(row instanceof HTMLTableRowElement) || (groupName && row.cells[1]?.textContent.trim() !== groupName)) {
      throw new Error("The code batch list changed. Scan the catalog again.");
    }
    const release = row.querySelector("td.release-title a");
    const trigger = row.querySelector('button.context-menu-trigger[aria-haspopup="true"][aria-controls]');
    if (!(release instanceof HTMLAnchorElement) || !(trigger instanceof HTMLButtonElement)) {
      throw new Error("The batch row has an unexpected structure.");
    }
    if (expectedReleaseUrl && release.href !== expectedReleaseUrl) throw new Error("The code batch belongs to another release. Scan again.");
    const wasOpen = trigger.getAttribute("aria-expanded") === "true";
    try {
      if (!wasOpen) trigger.click();
      const anchor = await waitFor(() => {
        const menu = document.getElementById(trigger.getAttribute("aria-controls"));
        return [...(menu?.querySelectorAll("a") || [])].find((item) =>
          item.textContent.trim() === "Export") || null;
      }, "the batch Export link");
      const url = new URL(anchor.href);
      const batchId = url.searchParams.get("id") || "";
      const bandId = url.searchParams.get("band_id") || "";
      if (url.origin !== "https://bandcamp.com" || url.pathname !== "/download_codes.csv" ||
          !/^\d+$/.test(batchId) || !/^\d+$/.test(bandId)) {
        throw new Error("The batch Export link has an unexpected format.");
      }
      const redeemedLink = row.cells[2].querySelector('a[href*="/redeemed_codes.csv"]');
      return { name: row.cells[1].textContent.trim(), releaseUrl: release.href,
        exportUrl: url.href, batchId, bandId,
        redeemedUrl: redeemedLink instanceof HTMLAnchorElement ? redeemedLink.href : null };
    } finally {
      if (!wasOpen && trigger.getAttribute("aria-expanded") === "true") trigger.click();
    }
  }

  /** @param {HTMLInputElement | HTMLSelectElement} element @param {string} value */
  function setValue(element, value) {
    element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  /**
   * Confirm one new 100-code batch. Never retry this operation automatically.
   * @param {import('./bandcamp-data.js').GenerationRequest} request
   * @returns {Promise<{ batch: import('./bandcamp-data.js').Batch, balance: number | null }>}
   */
  async function generateBatch(request) {
    if (location.origin !== request.origin) throw new Error("The account changed. Scan the catalog again.");
    const { form, select, name, quantity, submit } = controls();
    if (document.querySelector(DIALOG)) throw new Error("Close the existing generation dialog first.");
    const option = [...select.options].find((item) => item.value === request.releaseId && !item.disabled);
    if (!option) throw new Error("The release is no longer available. Scan the catalog again.");
    const maximum = /^\d+$/.test(quantity.max) ? Number(quantity.max) : null;
    if ((maximum === null && !request.allowUnknownBalance) || (maximum !== null && maximum < 100)) {
      throw new Error("At least 100 available codes are required.");
    }
    if (!request.groupName || request.groupName.length > 200 || findBatchRow(request.groupName)) {
      throw new Error("The new batch needs a unique name of at most 200 characters.");
    }
    const previous = { release: select.value, name: name.value, quantity: quantity.value };
    let confirmed = false;
    try {
      setValue(select, request.releaseId);
      setValue(name, request.groupName);
      setValue(quantity, "100");
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (select.value !== request.releaseId || name.value !== request.groupName ||
          quantity.value !== "100" || !form.checkValidity() || submit.disabled) {
        throw new Error("Bandcamp did not accept the form values.");
      }
      submit.click();
      const dialog = await waitFor(() => document.querySelector(DIALOG), "the generation confirmation");
      const title = option.parentElement instanceof HTMLOptGroupElement && /^a/.test(request.releaseId)
        ? option.parentElement.label : option.textContent.trim();
      const confirm = dialog.querySelector("button.confirm");
      if (!dialog.textContent.includes("100 codes") || !dialog.textContent.includes(`"${title}"`) ||
          !(confirm instanceof HTMLButtonElement) || confirm.textContent.trim() !== "OK" || confirm.disabled) {
        throw new Error("The confirmation does not match the selected release and quantity.");
      }
      confirmed = true;
      confirm.click();
      await waitFor(() => findBatchRow(request.groupName), "the new code batch", 30000);
      const batch = await readBatch(request.groupName);
      // The form may disappear at zero balance; batch reading does not depend on it.
      const currentQuantity = document.querySelector(`${FORM} input[data-test="quantity"]`);
      const balance = currentQuantity instanceof HTMLInputElement && /^\d+$/.test(currentQuantity.max)
        ? Number(currentQuantity.max) : null;
      return { batch, balance };
    } catch (error) {
      throw Object.assign(error instanceof Error ? error : new Error("Code generation failed."), { generationConfirmed: confirmed });
    } finally {
      if (!confirmed) {
        const cancel = document.querySelector(`${DIALOG} .cancel button`);
        if (cancel instanceof HTMLButtonElement) cancel.click();
        setValue(select, previous.release);
        setValue(name, previous.name);
        setValue(quantity, previous.quantity);
      }
    }
  }

  /** @param {string} releaseId @returns {Promise<string>} */
  async function checkForm(releaseId) {
    const { form, select, name, quantity, submit } = controls();
    if (document.querySelector(DIALOG)) throw new Error("Close the existing generation dialog first.");
    const option = [...select.options].find((item) => item.value === releaseId && !item.disabled);
    if (!option) throw new Error("The release is no longer available. Read the account again.");
    if (Number(quantity.max) < 100) throw new Error("The form check needs an allowance of at least 100. It will not generate codes.");
    const previous = { release: select.value, name: name.value, quantity: quantity.value };
    let dialog = null;
    try {
      setValue(select, releaseId);
      setValue(name, "catalog-exporter-form-check");
      setValue(quantity, "100");
      // Let the page apply its input/change handlers before submitting.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (select.value !== releaseId || name.value !== "catalog-exporter-form-check" ||
          quantity.value !== "100" || !form.checkValidity() || submit.disabled) {
        throw new Error("Bandcamp did not accept the form values.");
      }
      submit.click();
      dialog = await waitFor(() => document.querySelector(DIALOG), "the generation confirmation");
      const title = option.parentElement instanceof HTMLOptGroupElement && /^a/.test(releaseId)
        ? option.parentElement.label : option.textContent.trim();
      if (!dialog.textContent.includes("100 codes") || !dialog.textContent.includes(title)) {
        throw new Error("The confirmation does not match the expected release and quantity.");
      }
      return `Bandcamp accepted 100 codes for ${title}. The confirmation was cancelled.`;
    } finally {
      const current = dialog || document.querySelector(DIALOG);
      if (current) {
        const cancel = current.querySelector(".cancel button");
        if (!(cancel instanceof HTMLButtonElement)) {
          throw new Error("The Cancel button was not found. Close the dialog on the Tools page.");
        }
        cancel.click();
        await waitFor(() => !document.querySelector(DIALOG) || null, "the confirmation to close");
      }
      setValue(select, previous.release);
      setValue(name, previous.name);
      setValue(quantity, previous.quantity);
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    const fromExporter = sender.url?.startsWith(chrome.runtime.getURL("export.html")) && message?.source === "bandcamp-catalog-exporter";
    const fromWorker = !sender.tab && message?.source === "bandcamp-catalog-exporter-generation-driver" && message.command === "generate-batch";
    if (sender.id !== chrome.runtime.id || (!fromExporter && !fromWorker)) return;
    if (message.command === "generate-batch" && !fromWorker) return;
    const actions = {
      "read-tools": () => readTools(),
      "read-batches": () => readBatchInventory(),
      "read-batch": () => readBatch(message.groupName, message.releaseUrl, message.rowIndex),
      "check-form": () => checkForm(message.releaseId),
      "generate-batch": () => navigator.locks.request("bandcamp-catalog-exporter-native-generation", { ifAvailable: true }, (lock) => {
        if (!lock) throw new Error("Another code-generation operation is still finishing on Bandcamp.");
        return generateBatch(message.request);
      }),
    };
    const action = actions[message.command];
    if (!action) return;
    Promise.resolve().then(action).then(
      (data) => respond({ ok: true, data }),
      (error) => respond({ ok: false, error: error instanceof Error ? error.message : "Bandcamp page check failed.",
        generationConfirmed: error.generationConfirmed ?? (message.command === "generate-batch" ? false : undefined) }),
    );
    return true;
  });
})();
