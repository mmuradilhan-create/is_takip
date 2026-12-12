/*
 * The archive: records closed long ago leave the browser's small record store
 * for its large one (IndexedDB, where pictures are), so the record store has
 * room again. They stay in ODAK: they can be read and searched in Arşiv,
 * brought back, and every backup carries them.
 */
import { createRecord } from "./model.js";
import { meetingItemsOf } from "./meeting-items.js";
import { recordImages } from "./record-images.js";

const DB_NAME = "odak-archive";
const STORE = "records";
export const ARCHIVE_CLOSED = new Set([
  "completed",
  "cancelled",
  "transferred",
]);

/** The ids a record points to; none of them may leave while it stays. */
export function recordLinks(record) {
  const links = [
    record?.parentId,
    record?.goalParentId,
    record?.sourceFields?.__followupSource?.recordId,
  ];
  for (const item of meetingItemsOf(record))
    links.push(item.targetId, item.carriedTo, item.carriedFrom?.split(":")[0]);
  return links.filter((id) => typeof id === "string" && id);
}

/**
 * The records that can go to the archive: closed before `before` (a
 * YYYY-MM-DD day) and not a live meeting, leaving out any a staying record
 * points to, so no link is ever cut.
 */
export function archivableRecords(records, { before }) {
  const candidates = new Set(
    records
      .filter(
        (record) =>
          ARCHIVE_CLOSED.has(record.status) &&
          typeof record.liveSince !== "string" &&
          String(record.updatedAt || record.createdAt || "").slice(0, 10) <
            before,
      )
      .map((record) => record.id),
  );
  let changed = true;
  while (changed) {
    changed = false;
    for (const record of records) {
      if (candidates.has(record.id)) continue;
      for (const id of recordLinks(record))
        if (candidates.delete(id)) changed = true;
    }
  }
  return records.filter((record) => candidates.has(record.id));
}

/**
 * The archived records a record needs back with it (those it points to that
 * are archived, and theirs), so bringing it back cuts no link.
 */
export function withArchivedLinks(ids, archived) {
  const byId = new Map(archived.map((record) => [record.id, record]));
  const wanted = new Set();
  const visit = (id) => {
    if (wanted.has(id) || !byId.has(id)) return;
    wanted.add(id);
    for (const link of recordLinks(byId.get(id))) visit(link);
  };
  for (const id of ids) visit(id);
  return archived.filter((record) => wanted.has(record.id));
}

/** Pictures archived records point to, kept from the picture cleanup. */
export function archivedImageIds(archived) {
  return new Set(
    archived.flatMap((record) => recordImages(record).map((entry) => entry.id)),
  );
}

/** A backup's archive, checked record by record; none when not there. */
export function archiveFromBackup(value) {
  if (value == null) return null;
  if (!Array.isArray(value))
    throw new Error("Yedekteki arşiv geçersiz. Kayıtlar değiştirilmedi.");
  return value.map((record) => {
    try {
      return createRecord(record);
    } catch (error) {
      throw new Error(
        `Yedekteki arşiv kaydı geçersiz: ${error.message} Kayıtlar değiştirilmedi.`,
      );
    }
  });
}

function openDb(win = globalThis) {
  return new Promise((resolve, reject) => {
    if (!win.indexedDB) {
      reject(new Error("Bu tarayıcı arşiv tutamıyor."));
      return;
    }
    const request = win.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE))
        request.result.createObjectStore(STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error || new Error("Arşiv açılamadı."));
  });
}

async function run(mode, work, win) {
  const db = await openDb(win);
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      let result;
      work(transaction.objectStore(STORE), (value) => (result = value));
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () =>
        reject(
          transaction.error?.name === "QuotaExceededError"
            ? new Error("Tarayıcı deposu dolu; arşive yazılamadı.")
            : transaction.error || new Error("Arşive yazılamadı."),
        );
      transaction.onabort = () =>
        reject(transaction.error || new Error("Arşive yazılamadı."));
    });
  } finally {
    db.close();
  }
}

export function readArchive(win = globalThis) {
  return run(
    "readonly",
    (store, done) => {
      const request = store.getAll();
      request.onsuccess = () =>
        done((request.result || []).map((entry) => entry.record));
    },
    win,
  );
}

/** Puts records in the archive (all or none). */
export function addToArchive(records, win = globalThis) {
  const at = new Date().toISOString();
  return run(
    "readwrite",
    (store) => {
      for (const record of records)
        store.put({ id: record.id, record, archivedAt: at });
    },
    win,
  );
}

export function removeFromArchive(ids, win = globalThis) {
  return run(
    "readwrite",
    (store) => {
      for (const id of ids) store.delete(id);
    },
    win,
  );
}

/** A restored backup's archive takes the place of the one here. */
export function replaceArchive(records, win = globalThis) {
  const at = new Date().toISOString();
  return run(
    "readwrite",
    (store) => {
      store.clear();
      for (const record of records)
        store.put({ id: record.id, record, archivedAt: at });
    },
    win,
  );
}
