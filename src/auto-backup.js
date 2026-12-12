/*
 * The daily backup into a folder chosen once (e.g. on OneDrive). Chrome keeps
 * the folder's handle in IndexedDB; each day the first time ODAK is open it
 * writes the same file "Yedeği indir" makes, and keeps the newest ones.
 * Only ODAK's own backup files in that folder are ever touched.
 */

const DB_NAME = "odak-backup";
const STORE = "folders";
const KEY = "daily";
export const AUTO_BACKUP_KEEP = 14;
const NAME = /^kayit-yedegi-\d{4}-\d{2}-\d{2}\.json$/;

export const autoBackupFileName = (date) => `kayit-yedegi-${date}.json`;

/** The folder picker exists (Chrome and Edge); elsewhere nothing is shown. */
export function autoBackupSupported(win = globalThis) {
  return typeof win.showDirectoryPicker === "function";
}

function openDb(win = globalThis) {
  return new Promise((resolve, reject) => {
    if (!win.indexedDB) {
      reject(new Error("Bu tarayıcı yedek klasörünü hatırlayamıyor."));
      return;
    }
    const request = win.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE))
        request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error || new Error("Yedek klasörü okunamadı."));
  });
}

async function withStore(mode, work, win) {
  const db = await openDb(win);
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

// The folder while this page is open; read from IndexedDB once.
let remembered;

export async function savedFolder(win = globalThis) {
  if (remembered !== undefined) return remembered;
  remembered = await withStore("readonly", (store) => store.get(KEY), win)
    .then((value) => value || null)
    .catch(() => null);
  return remembered;
}

export async function forgetFolder(win = globalThis) {
  remembered = null;
  await withStore("readwrite", (store) => store.delete(KEY), win);
}

/** Asks for a folder (a click is needed) and keeps it. */
export async function chooseFolder(win = globalThis) {
  const handle = await win.showDirectoryPicker({
    id: "odak-yedek",
    mode: "readwrite",
  });
  remembered = handle;
  await withStore("readwrite", (store) => store.put(handle, KEY), win).catch(
    (error) => {
      // A folder that cannot be kept is still used while ODAK stays open.
      if (error?.name !== "DataCloneError") throw error;
    },
  );
  return handle;
}

/** "granted", "prompt" or "denied" for writing into the folder. */
export async function folderPermission(handle, { ask = false } = {}) {
  if (!handle) return "denied";
  const options = { mode: "readwrite" };
  const state = await handle.queryPermission(options);
  if (state === "granted" || !ask) return state;
  return handle.requestPermission(options);
}

/**
 * Writes the backup as the day's file, then keeps only the newest
 * AUTO_BACKUP_KEEP of ODAK's backup files. Gives the names it removed.
 */
export async function writeDailyBackup(handle, date, blob) {
  const name = autoBackupFileName(date);
  const file = await handle.getFileHandle(name, { create: true });
  const writable = await file.createWritable();
  try {
    await writable.write(blob);
    await writable.close();
  } catch (error) {
    await writable.abort?.().catch(() => {});
    throw error;
  }
  const names = [];
  for await (const [entry, item] of handle.entries())
    if (item?.kind === "file" && NAME.test(entry)) names.push(entry);
  names.sort().reverse();
  const removed = names.slice(AUTO_BACKUP_KEEP);
  for (const old of removed) await handle.removeEntry(old);
  return { name, removed };
}
