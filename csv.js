// @ts-check

/** @typedef {{ artistName: string, releaseName: string, releaseUrl: string, code: string, redemptionUrl: string }} ExportRow */

/**
 * Create UTF-8 CSV content with a BOM for spreadsheet applications.
 * @param {ExportRow[]} rows
 * @returns {string}
 */
export function createCatalogCsv(rows) {
  const columns = /** @type {const} */ (["artistName", "releaseName", "releaseUrl", "code", "redemptionUrl"]);
  const lines = [columns.join(","), ...rows.map((row) => columns.map((column) => {
    let value = row[column];
    if (/^\s*[=+\-@]/.test(value)) value = `'${value}`;
    return `"${value.replaceAll('"', '""')}"`;
  }).join(","))];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/** @param {ExportRow[]} rows @returns {void} */
export function downloadCatalogCsv(rows) {
  const url = URL.createObjectURL(new Blob([createCatalogCsv(rows)], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "bandcamp-catalog.csv";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
