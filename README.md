# Bandcamp Catalog Exporter

A Chrome extension for exporting Bandcamp catalog download codes. The current version scans an artist account's releases and code allowance. Generating new codes and exporting the combined catalog CSV will be added in later phases.

Use patch version increments until label support is verified. The current version is `0.0.2`.

## Install locally

1. Open Chrome and enter `chrome://extensions` in the address bar.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this repository folder, which contains `manifest.json`.
5. Open Chrome's Extensions menu and select **Bandcamp Catalog Exporter**. You can pin it for direct access from the toolbar.

The extension opens a new tab with the title **Bandcamp Catalog Exporter**. Open your artist's Bandcamp Tools page and sign in. Click the extension icon from that page to scan the catalog. Use **Scan catalog** to scan again. The tab selector appears only when multiple Tools tabs are open.

No package installation or build command is required. The extension requests HTTPS Bandcamp host access to read artist metadata and batch links. Its content script runs only on Tools pages. Requests use your browser session. Scanning does not generate or redeem codes.

## Reload after changes

- For changes to `manifest.json` or `background.js`, open `chrome://extensions` and click the extension's Reload button. Click the extension icon again to check the change.
- After reloading the extension, reload any open Bandcamp Tools tabs to load the updated content script.
- For changes to `export.html` or `export.css`, refresh the open exporter tab.
- For changes to `export.js`, `browser.js`, or `bandcamp-data.js`, refresh the open exporter tab.

## Verify catalog scanning

1. Reload the extension on `chrome://extensions`. Allow the requested Bandcamp access if Chrome asks.
2. Reload the logged-in artist Tools page and open its Track/album codes section.
3. Click the extension icon. Confirm the artist name, remaining allowance, and release list match Bandcamp. Albums should appear once, with their individual tracks excluded.
4. With one Tools tab, confirm the tab selector is hidden. Click **Scan catalog** and confirm the result stays correct.
5. With multiple Tools tabs, confirm the selector appears and scans the account you choose.
6. With no Tools tabs, click **Scan catalog** and confirm the setup instruction appears. Open a Tools tab and click **Scan catalog** again.
7. Open DevTools on the exporter page and check for console errors.

For the research account, the expected result is artist **Dream Shake**, two albums, and **100 codes remaining**. The six individual album tracks are excluded from the list.

If the extension asks you to reload the Tools page, reload that Bandcamp tab and click **Scan catalog**. If login has expired, sign in before retrying.

If the page does not open, inspect the extension's service worker from `chrome://extensions` and check its console.

Label-account behavior remains unverified. Phase 2 does not generate codes, redeem codes, or save export progress.

## Implementation documents

- [Product plan](PLAN.md)
- [Implementation runsheet and research findings](IMPLEMENTATION.md)
