# Bandcamp Catalog Exporter

A Chrome extension for exporting Bandcamp catalog download codes. The current version scans an artist account, generates one 100-code batch per release in sequence, and exports one code per release in a combined CSV.

Use patch version increments until label support is verified. The current version is `0.0.4`.

## Install locally

1. Open Chrome and enter `chrome://extensions` in the address bar.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this repository folder, which contains `manifest.json`.
5. Open Chrome's Extensions menu and select **Bandcamp Catalog Exporter**. You can pin it for direct access from the toolbar.

The extension opens a new tab with the title **Bandcamp Catalog Exporter**. Open your artist's Bandcamp Tools page and sign in. Click the extension icon from that page to scan the catalog. Use **Scan catalog** to scan again. The tab selector appears only when multiple Tools tabs are open.

No package installation or build command is required. The extension requests HTTPS Bandcamp host access to read artist metadata and batch CSVs. Its content script runs only on Tools pages. Requests use your browser session. Scanning does not generate codes. Generation requires **Generate catalog codes** and confirmation of the total cost. No codes are redeemed.

The extension also requests local storage access. It saves one current export, including batch names, batch identities, completed codes, and errors. Storage is limited to extension contexts and is not synced to other devices. Saved progress does not start generation automatically.

## Reload after changes

- For changes to `manifest.json` or `background.js`, open `chrome://extensions` and click the extension's Reload button. Click the extension icon again to check the change.
- After reloading the extension, reload any open Bandcamp Tools tabs to load the updated content script.
- For changes to `export.html` or `export.css`, refresh the open exporter tab.
- For changes to `export.js`, `browser.js`, `bandcamp-data.js`, or `catalog.js`, refresh the open exporter tab.
- For changes to `csv.js`, refresh the open exporter tab.

## Verify catalog scanning

1. Reload the extension on `chrome://extensions`. Allow the requested Bandcamp access if Chrome asks.
2. Reload the logged-in artist Tools page and open its Track/album codes section.
3. Click the extension icon. Confirm the artist name, remaining allowance, and release list match Bandcamp. Albums should appear once, with their individual tracks excluded.
4. With one Tools tab, confirm the tab selector is hidden. Click **Scan catalog** and confirm the result stays correct.
5. With multiple Tools tabs, confirm the selector appears and scans the account you choose.
6. With no Tools tabs, click **Scan catalog** and confirm the setup instruction appears. Open a Tools tab and click **Scan catalog** again.
7. Open DevTools on the exporter page and check for console errors.

For the research account, the expected result is artist **Dream Shake** and two albums. The six individual album tracks are excluded from the list. The displayed allowance should match the current Tools balance, including purchased codes.

If the extension asks you to reload the Tools page, reload that Bandcamp tab and click **Scan catalog**. If login has expired, sign in before retrying.

If the page does not open, inspect the extension's service worker from `chrome://extensions` and check its console.

## Phase 3 verification, completed

The operator verified a real single-release export at version `0.0.3`. The downloaded CSV contained one correct row for Dream Shake's Old stuff, with the expected URLs and a code in the observed Bandcamp format. No code was redeemed during verification. The single-release controls are now replaced by the catalog action.

## Verify Phase 4

1. Reload the extension and the Bandcamp Tools tab, then open a fresh exporter tab. Use one exporter tab for this check.
2. Confirm the catalog and allowance match Bandcamp. For the research account, the catalog contains two albums and requires 200 new codes.
3. Click **Generate catalog codes**. Check the release count and total cost in the confirmation. Cancel once to verify that no generation starts.
4. Click the action again and confirm when ready to consume the stated codes. Keep the exporter and Tools tabs open.
5. Confirm the releases advance one at a time through Queued, Generating, Reading, and Done. After completion, confirm two new batches exist and the allowance decreased by 200 for the research account.
6. Click **Download CSV**. Confirm the file has the five agreed columns and one data row for each release. Each code should belong to that release's new batch. Do not redeem the codes.
7. Check saved progress from the exporter tab's DevTools Console with the read-only command below. It returns counts, not actual codes.

```js
(async () => {
  const { currentExport } = await chrome.storage.local.get("currentExport");
  return {
    status: currentExport?.status,
    releases: currentExport?.releases.length,
    completed: currentExport?.releases.filter((item) => item.status === "complete").length,
  };
})()
```

The expected saved status is `complete`, with two releases and two completed results for the research account. Progress is written before generation, after the batch is identified, and after the code is read. Storage must succeed before the queue advances.

The CSV columns are `artistName,releaseName,releaseUrl,code,redemptionUrl`. Each row uses one code from its newly generated batch. The other 99 codes remain in that Bandcamp batch. Existing unrelated batches are not reused.

This phase permits one catalog run per exporter tab. The queue stops on the first error and does not automatically retry generation. Later releases remain unprocessed. If a batch may already exist, the error shows its saved name for manual inspection.

Download the CSV before closing the tab. Saved progress survives closure, but Resume, partial CSV export, saved-run controls, and a lock across exporter tabs arrive in Phase 8. Starting a confirmed export in another tab replaces the stored current export. Do not start another run to recover an interrupted export; inspect its named batch first. The CSV button appears after the full run completes.

Label-account behavior remains unverified.

## Implementation documents

- [Product plan](PLAN.md)
- [Implementation runsheet and research findings](IMPLEMENTATION.md)
