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
    // When that day file was written: "Son yedek" in Ayarlar.
    lastAt: stamp(raw.lastAt),
    message: typeof raw.message === "string" ? raw.message : "",
    // The folder is not there (OneDrive offline, a drive gone): nothing is
    // sent until it is, or the zip would carry every picture each time.
    unreachable: /^Yedek klasörüne ulaşılamıyor/.test(
      typeof raw.message === "string" ? raw.message : "",
    ),
  };
}

/**
 * Whether the backup helper should be there: the Windows package opened from
 * its folder (file:// on Windows), whatever ODAK.cmd could add to the
 * address (its sizing mark is missing when the window helper was slow).
 */
export function helperExpected(win = globalThis.window) {
  const params = new URLSearchParams(win.location.search);
  return (
    params.get("windowSizing") === "native" ||
    params.has("backuphelper") ||
    (win.location.protocol === "file:" &&
      /Windows/i.test(win.navigator?.userAgent || ""))
  );
}

/** Loads ODAK-Yedek.js now and every minute (Windows package only). */
export function watchBackupHelper({
  win = window,
  onChange,
  intervalMs = 60000,
  // How long a window opened by ODAK.cmd looks for the helper, which starts
  // beside it and writes its file a few seconds later.
  startMs = 30000,
  startEveryMs = 2000,
} = {}) {
  const params = new URLSearchParams(win.location.search);
  const enabled =
    win.location.protocol === "file:" || params.has("backuphelper");
  // The Windows package: ODAK waits for its backup helper before deciding
  // anything about backups.
  const expected = helperExpected(win);
  if (!enabled)
    return {
      status: () => null,
      ready: Promise.resolve(),
      pending: () => false,
      expected: false,
      refresh() {},
      stop() {},
    };
  let raw = null;
  let loading = null;
  // Counted in looks, not by the clock (which can jump, or stand still).
  let looks = 0;
  // Settles once the helper answered, or once it is clearly not coming.
  let settle;
  let settled = false;
  const ready = new Promise(
    (resolve) =>
      (settle = () => {
        settled = true;
        resolve();
      }),
  );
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
      const status = readBackupHelper(raw, new Date());
      // Decided first, so what is drawn next knows whether to wait.
      looks++;
      if (status || !expected || looks * startEveryMs >= startMs) settle();
      // Not there yet just after opening: look again soon.
      else win.setTimeout(load, startEveryMs);
      onChange?.(status);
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
    // Still looking for the helper just after opening.
    pending: () => !settled,
    // Opened by ODAK.cmd: a helper should be there.
    expected,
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
