# Bandcamp Catalog Exporter

A Chrome extension for exporting Bandcamp catalog download codes. Phase 2 reads an artist account's releases and allowance, checks access to an existing code batch, and checks the generation form by opening and cancelling its confirmation. Generating new codes and exporting the combined catalog CSV will be added in later phases.

## Install locally

1. Open Chrome and enter `chrome://extensions` in the address bar.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this repository folder, which contains `manifest.json`.
5. Open Chrome's Extensions menu and select **Bandcamp Catalog Exporter**. You can pin it for direct access from the toolbar.

The extension opens a new tab with the title **Bandcamp Catalog Exporter**. Open your artist's Bandcamp Tools page and sign in. Click the extension icon from that page to read the account. If you have multiple Tools tabs, select the account in the extension's tab list.

No package installation or build command is required. The extension requests HTTPS Bandcamp host access to read artist metadata and existing batch CSVs. Its content script runs only on Tools pages. Requests use your browser session. Codes are read locally and displayed only as a count. No codes are redeemed.

## Reload after changes

- For changes to `manifest.json` or `background.js`, open `chrome://extensions` and click the extension's Reload button. Click the extension icon again to check the change.
- After reloading the extension, reload any open Bandcamp Tools tabs to load the updated content script.
- For changes to `export.html` or `export.css`, refresh the open exporter tab.
- For changes to `export.js`, `browser.js`, or `bandcamp-data.js`, refresh the open exporter tab.

## Verify Phase 2

1. Reload the extension on `chrome://extensions`. Allow the requested Bandcamp access if Chrome asks.
2. Reload the logged-in artist Tools page and open its Track/album codes section.
3. Click the extension icon. Confirm the artist name, remaining allowance, and release list match Bandcamp. Albums should appear once, with their individual tracks excluded.
4. Click **Read existing batch**. This opens and closes the first batch's menu and reads its native CSV. Confirm the code count matches that batch and the redemption URL matches the artist. Actual codes should not appear in the interface or console.
5. Click **Check form without generating**. This temporarily fills the first discovered release, a check name, and a quantity of 100. It opens the generation confirmation, clicks Cancel, and restores the original values. Confirm the allowance and batch count remain unchanged. The check is disabled when fewer than 100 codes remain.
6. Open DevTools on the exporter page and check for console errors.

For the research account, the expected result is artist **Dream Shake**, two albums, six excluded album tracks, and **100 codes remaining**. The existing `dsall` batch contains 100 codes. The form check must leave the allowance at 100 and create no new batch.

If no Tools tab appears, open it and click **Refresh tabs**. If the extension asks you to reload the Tools page, reload that Bandcamp tab and click **Read account**. If login has expired, sign in before retrying.

If the page does not open, inspect the extension's service worker from `chrome://extensions` and check its console.

Label-account behavior remains unverified. Phase 2 does not generate codes, redeem codes, or save export progress.

## Implementation documents

- [Product plan](PLAN.md)
- [Implementation runsheet and research findings](IMPLEMENTATION.md)
