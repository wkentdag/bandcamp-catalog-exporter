// @ts-check

/** @typedef {"info" | "warn" | "error"} LogLevel */

const limit = 500;
/** @type {string[]} */
const entries = [];
/** @type {Set<() => void>} */
const listeners = new Set();

/**
 * Keep diagnostics in this tab only. Never pass response bodies or code payloads.
 * Redact code-shaped values if an error or release title contains one.
 * @param {string} message
 * @param {LogLevel} [level]
 */
export function logDebug(message, level = "info") {
  const safe = message.replace(/\b[a-z0-9]{4}-[a-z0-9]{4}\b/gi, "[redacted code]");
  entries.push(`${new Date().toISOString()} ${level.toUpperCase()} ${safe}`);
  if (entries.length > limit) entries.splice(0, entries.length - limit);
  for (const listener of listeners) listener();
}

/** @param {string} context @param {unknown} error */
export function logDebugError(context, error) {
  const details = error instanceof Error ? error.stack || `${error.name}: ${error.message}` : String(error);
  logDebug(`${context}\n${details}`, "error");
}

/** @returns {string} */
export function getDebugLog() {
  return entries.join("\n\n");
}

/** @param {() => void} listener */
export function subscribeDebugLog(listener) {
  listeners.add(listener);
  listener();
}

export function clearDebugLog() {
  entries.length = 0;
  for (const listener of listeners) listener();
}
