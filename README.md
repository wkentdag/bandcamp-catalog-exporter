# Bandcamp Catalog Exporter

Quickly export your Bandcamp catalog by generating a spreadsheet with download codes for all our your artist or label page's releases.

> [!WARNING]
> This is a work-in-progress demo that hasn't been tested extensively.

## Install

1. Download the source code: scroll to the top of the current page, click the green **Code** button, then **Download ZIP**, or [click here](https://github.com/wkentdag/bandcamp-catalog-exporter/archive/refs/heads/main.zip).
1. Unzip the downloaded folder and keep it on your computer.
1. In Google Chrome, enter [chrome://extensions](chrome://extensions) in the address bar.
1. Turn on **Developer mode**, then click **Load unpacked**.
1. Select the unzipped folder. Don't move or delete the folder.

## Use

1. Sign in to Bandcamp. Open your artist's **Tools** page.
1. Click Chrome's puzzle-piece button, then **Bandcamp Catalog Exporter**.
1. Choose your releases. To supply an unused code, click **Use existing code** beside that release.
1. Click **Export selected** (or **Export CSV**) and check the confirmation.
1. Keep both tabs open. When finished, click **Download CSV**.
1. Open the csv file in Excel, Numbers, or Google Sheets. It contains each release's artist, title, link, code, and redemption link.
1. For each row, navigate to the `releaseUrl` column and enter the code from the neighboring column to download.


## Notes

* This is an alpha-level release. Label accounts are completely untested, as are artist accounts with many releases. If you run into issues here, please file an issue.
* Once it's been more thoroughly tested I'll submit it to Chrome web store.

## License

This project uses the [MIT License](LICENSE).

## UI Demo

![Demo of the Bandcamp Catalog Exporter](assets/bce-demo.gif)
