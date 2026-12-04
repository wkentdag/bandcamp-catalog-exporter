# Bandcamp Catalog Exporter

A Chrome extension for exporting Bandcamp catalog download codes. Phase 1 provides a working Hello World page. Bandcamp access and code export will be added in later phases.

## Install locally

1. Open Chrome and enter `chrome://extensions` in the address bar.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this repository folder, which contains `manifest.json`.
5. Open Chrome's Extensions menu and select **Bandcamp Catalog Exporter**. You can pin it for direct access from the toolbar.

The extension opens a new tab with the title **Bandcamp Catalog Exporter**, the message **Hello World.**, and the text **The extension is running locally.**

No package installation or build command is required. This version requests no permissions and does not access Bandcamp.

## Reload after changes

- For changes to `manifest.json` or `background.js`, open `chrome://extensions` and click the extension's Reload button. Click the extension icon again to check the change.
- For changes to `export.html` or `export.css`, refresh the open exporter tab.

## Verify Phase 1

- Confirm the extension loads without errors on `chrome://extensions`.
- Click its toolbar icon and confirm the Hello World page opens in a new tab.
- Open DevTools on the exporter page and check for console errors.

If the page does not open, inspect the extension's service worker from `chrome://extensions` and check its console.

## Implementation documents

- [Product plan](PLAN.md)
- [Implementation runsheet and research findings](IMPLEMENTATION.md)
