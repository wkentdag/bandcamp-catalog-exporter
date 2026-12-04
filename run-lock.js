// @ts-check

const RUN_LOCK = "bandcamp-catalog-export-run";
const STATE_LOCK = "bandcamp-catalog-export-state";

/** @template T @param {string} name @param {() => Promise<T>} work @returns {Promise<T>} */
function exclusive(name, work) {
  if (!navigator.locks) throw new Error("This Chrome version does not support export locking.");
  return navigator.locks.request(name, { ifAvailable: true }, (lock) => {
    if (!lock) throw new Error("Another export operation is still running. Wait for it to finish, then try again.");
    return work();
  });
}

/** @template T @param {() => Promise<T>} work @returns {Promise<T>} */
export function withRunLock(work) {
  return exclusive(RUN_LOCK, work);
}

/** @template T @param {() => Promise<T>} work @returns {Promise<T>} */
export function withStateLock(work) {
  return exclusive(STATE_LOCK, work);
}

/** @returns {Promise<boolean>} */
export async function exportIsActive() {
  const { held } = await navigator.locks.query();
  return !!held?.some((lock) => lock.name === RUN_LOCK || lock.name === STATE_LOCK);
}
