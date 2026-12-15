/*
 * Pictures as plain files in the daily backup's folder: resimler/YYYY-MM/
 * "YYYY-MM-DD - Record title - img-….png". Each picture is written once;
 * nothing there is ever removed. The browser's picture store stays the one
 * ODAK reads from; the folder is the copy a backup is restored from, and the
 * place a picture the browser lost is read back from.
 */
import { validImageId } from "./record-images.js";

export const IMAGE_FOLDER = "resimler";
const EXTENSIONS = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
};
const TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
};
const FILE =
  /(img-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(png|jpe?g|gif|webp|bmp)$/i;

/** A title Windows and OneDrive accept as part of a file name. */
function safeTitle(title) {
  const cleaned = String(title || "")
    // Characters Windows refuses, and control characters.
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60)
    .replace(/[\s.]+$/, "");
  return cleaned || "Kayıt";
}

/** "2026-12-15 - RSNET2 Toplanti - img-….png" in "2026-12". */
export function imageFilePlace({ id, type, title, date }) {
  const day = /^\d{4}-\d{2}-\d{2}/.test(String(date || ""))
    ? String(date).slice(0, 10)
    : "tarihsiz";
  return {
    month: day === "tarihsiz" ? day : day.slice(0, 7),
    name: `${day} - ${safeTitle(title)} - ${id}.${EXTENSIONS[type] || "png"}`,
  };
}

/** The picture id a file in the folder holds, or "". */
export function imageIdOfFile(name) {
  const match = FILE.exec(String(name || ""));
  return match && validImageId(match[1].toLowerCase())
    ? match[1].toLowerCase()
    : "";
}

/** The folder the pictures are in: "resimler" inside the backup folder, or
 * the folder itself when "resimler" was the one chosen. */
async function picturesFolder(handle, { create = false } = {}) {
  if (!handle) return null;
  if (handle.name === IMAGE_FOLDER && !create) return handle;
  try {
    return await handle.getDirectoryHandle(IMAGE_FOLDER, { create });
  } catch (error) {
    if (error?.name === "NotFoundError" || error?.name === "TypeMismatchError")
      return null;
    throw error;
  }
}

// A folder's listing, kept a minute: reading many pictures one by one does
// not list the folder each time. Writing to the folder forgets it.
const listings = new WeakMap();
const LISTING_MS = 60000;

function cachedListing(handle) {
  const kept = listings.get(handle);
  if (kept && Date.now() - kept.at < LISTING_MS) return kept.promise;
  const promise = listFolderImages(handle);
  listings.set(handle, { at: Date.now(), promise });
  promise.catch(() => listings.delete(handle));
  return promise;
}

/** Every picture file under the folder: id → its file handle. */
export async function listFolderImages(handle) {
  const found = new Map();
  const root = await picturesFolder(handle);
  if (!root) return found;
  const visit = async (directory, depth) => {
    for await (const [name, entry] of directory.entries()) {
      if (entry.kind === "directory" && depth < 1)
        await visit(entry, depth + 1);
      else if (entry.kind === "file") {
        const id = imageIdOfFile(name);
        if (id && !found.has(id)) found.set(id, entry);
      }
    }
  };
  await visit(root, 0);
  return found;
}

/**
 * Writes the pictures not in the folder yet. `wanted` is a list of
 * { id, title, date }; `read(id)` gives the stored picture ({ blob, type }).
 * Gives how many were written, already there, and missing from the browser.
 */
export async function writeFolderImages(handle, wanted, read) {
  const result = { written: 0, present: 0, missing: 0 };
  if (!wanted.length) return result;
  listings.delete(handle);
  const existing = await listFolderImages(handle);
  const pending = wanted.filter((entry) => {
    if (!existing.has(entry.id)) return true;
    result.present++;
    return false;
  });
  if (!pending.length) return result;
  const root = await picturesFolder(handle, { create: true });
  const months = new Map();
  for (const entry of pending) {
    const stored = await read(entry.id).catch(() => null);
    if (!stored?.blob) {
      result.missing++;
      continue;
    }
    const type = stored.type || stored.blob.type || "image/png";
    const place = imageFilePlace({ ...entry, type });
    let month = months.get(place.month);
    if (!month) {
      month = await root.getDirectoryHandle(place.month, { create: true });
      months.set(place.month, month);
    }
    const file = await month.getFileHandle(place.name, { create: true });
    const writable = await file.createWritable();
    try {
      await writable.write(stored.blob);
      await writable.close();
    } catch (error) {
      await writable.abort?.().catch(() => {});
      throw error;
    }
    result.written++;
  }
  listings.delete(handle);
  return result;
}

/** Reads the given pictures from the folder, as the picture store keeps
 * them. Gives the pictures found and the ids that were not there. */
export async function readFolderImages(handle, ids) {
  const files = await cachedListing(handle);
  const images = [];
  const missing = [];
  for (const id of new Set(ids)) {
    const entry = files.get(id);
    if (!entry) {
      missing.push(id);
      continue;
    }
    try {
      const file = await entry.getFile();
      const extension = /\.([a-z]+)$/i.exec(entry.name)?.[1]?.toLowerCase();
      const type = file.type || TYPES[extension] || "image/png";
      images.push({
        id,
        blob: file.type ? file : new Blob([file], { type }),
        type,
        size: file.size,
        createdAt: new Date().toISOString(),
      });
    } catch {
      missing.push(id);
    }
  }
  return { images, missing };
}
