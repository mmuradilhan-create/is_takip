/*
 * The Windows backup helper (ODAK-Yedek.ps1, started by ODAK.cmd) seen from
 * the page: it writes ODAK-Yedek.js next to TAKIP.html once a minute, saying
 * where the backup folder is and which pictures it already holds. While that
 * file is fresh, the day's backup goes as one download
 * ("odak-gunluk-yedek-YYYY-MM-DD.zip") that the helper opens into the folder:
 * no folder permission is asked of the browser.
 */
import { localDate } from "./model.js";
import { imageFilePlace } from "./image-folder.js";
import { zipFiles } from "./zip-store.js";

export const BACKUP_STATUS_FILE = "ODAK-Yedek.js";
// Older than this, the file is one a closed ODAK left behind.
export const BACKUP_HELPER_STALE_MINUTES = 10;

const stamp = (value) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(
    String(value || ""),
  );
  if (!match) return null;
  const [, y, m, d, h, min, s = "0"] = match;
  return new Date(+y, +m - 1, +d, +h, +min, +s);
};

/** What the helper said, when it is fresh; null otherwise. */
export function readBackupHelper(raw, now = new Date()) {
  if (!raw || typeof raw !== "object") return null;
  const readAt = stamp(raw.readAt);
  if (!readAt) return null;
  const age = now.getTime() - readAt.getTime();
  if (!(age <= BACKUP_HELPER_STALE_MINUTES * 60000 && age >= -60000))
    return null;
  const folder = typeof raw.folder === "string" ? raw.folder.trim() : "";
  if (!folder) return null;
  return {
    folder,
    name: folder.split(/[\\/]/).filter(Boolean).pop() || folder,
    pictures: new Set(
      (Array.isArray(raw.pictures) ? raw.pictures : []).filter(
        (id) => typeof id === "string",
      ),
    ),
    last: /^\d{4}-\d{2}-\d{2}$/.test(raw.last || "") ? raw.last : "",
    message: typeof raw.message === "string" ? raw.message : "",
  };
}

/** Loads ODAK-Yedek.js now and every minute (Windows package only). */
export function watchBackupHelper({
  win = window,
  onChange,
  intervalMs = 60000,
} = {}) {
  const enabled =
    win.location.protocol === "file:" ||
    new URLSearchParams(win.location.search).has("backuphelper");
  if (!enabled)
    return {
      status: () => null,
      ready: Promise.resolve(),
      refresh() {},
      stop() {},
    };
  let raw = null;
  let loading = null;
  // Settles once the file was first looked for.
  let firstRead;
  const ready = new Promise((resolve) => (firstRead = resolve));
  const load = () => {
    if (loading) return;
    const script = win.document.createElement("script");
    script.src = `${BACKUP_STATUS_FILE}?t=${Date.now()}`;
    script.charset = "utf-8";
    script.async = true;
    loading = script;
    const done = () => {
      if (loading !== script) return;
      win.clearTimeout(giveUp);
      script.remove();
      loading = null;
      raw = win.ODAK_BACKUP ?? null;
      try {
        delete win.ODAK_BACKUP;
      } catch {
        win.ODAK_BACKUP = undefined;
      }
      onChange?.(readBackupHelper(raw, new Date()));
      firstRead();
    };
    const giveUp = win.setTimeout(done, 15000);
    script.addEventListener("load", done);
    script.addEventListener("error", done);
    win.document.head.append(script);
  };
  load();
  const timer = win.setInterval(load, intervalMs);
  return {
    status: () => readBackupHelper(raw, new Date()),
    ready,
    refresh: load,
    stop() {
      win.clearInterval(timer);
    },
  };
}

/**
 * The day's download for the helper: the backup file without pictures, and
 * the pictures the folder does not have yet, at their places in it.
 */
export async function helperBackupZip({
  date = localDate(),
  backup,
  pictures = [],
  inFolder = new Set(),
  read,
}) {
  const files = [{ name: `kayit-yedegi-${date}.json`, data: backup }];
  let missing = 0;
  const seen = new Set(inFolder);
  for (const entry of pictures) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    const stored = await read(entry.id).catch(() => null);
    if (!stored?.blob) {
      missing++;
      continue;
    }
    const type = stored.type || stored.blob.type || "image/png";
    const place = imageFilePlace({ ...entry, type });
    files.push({
      name: `resimler/${place.month}/${place.name}`,
      data: stored.blob,
    });
  }
  return {
    blob: await zipFiles(files),
    name: `odak-gunluk-yedek-${date}.zip`,
    added: files.length - 1,
    missing,
  };
}
