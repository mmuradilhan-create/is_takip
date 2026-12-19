import test from "node:test";
import assert from "node:assert/strict";
import { readBackupHelper } from "../src/backup-helper.js";

test("only a fresh word from the backup helper counts", () => {
  const now = new Date(2026, 11, 16, 9, 0);
  const raw = {
    readAt: "2026-12-16T08:58:00",
    folder: "C:\\Users\\ben\\OneDrive\\ODAK Yedek\\",
    pictures: ["img-1", 3],
    last: "2026-12-15",
  };
  const fresh = readBackupHelper(raw, now);
  assert.equal(fresh.name, "ODAK Yedek");
  assert.deepEqual([...fresh.pictures], ["img-1"]);
  assert.equal(fresh.last, "2026-12-15");
  assert.equal(
    readBackupHelper({ ...raw, message: "Dosya kullanımda." }, now).message,
    "Dosya kullanımda.",
  );
  // Left behind by a closed ODAK, from the future, or without a folder.
  assert.equal(
    readBackupHelper({ ...raw, readAt: "2026-12-16T08:40:00" }, now),
    null,
  );
  assert.equal(
    readBackupHelper({ ...raw, readAt: "2026-12-16T09:05:00" }, now),
    null,
  );
  assert.equal(readBackupHelper({ ...raw, folder: " " }, now), null);
  assert.equal(readBackupHelper(null, now), null);
  // When the newest day file was written, and a folder that is not there.
  assert.equal(fresh.lastAt, null);
  assert.equal(fresh.unreachable, false);
  const written = readBackupHelper({ ...raw, lastAt: "2026-12-16T08:55:12" }, now);
  assert.equal(written.lastAt.getTime(), new Date(2026, 11, 16, 8, 55, 12).getTime());
  assert.equal(
    readBackupHelper(
      { ...raw, message: "Yedek klasörüne ulaşılamıyor: D:\\Yedek" },
      now,
    ).unreachable,
    true,
  );
});

test("the Windows package always waits for its backup helper", async () => {
  const { helperExpected } = await import("../src/backup-helper.js");
  const win = (href, userAgent) => {
    const url = new URL(href);
    return {
      location: { search: url.search, protocol: url.protocol },
      navigator: { userAgent },
    };
  };
  const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131";
  // Opened from the folder on Windows, even without ODAK.cmd's sizing mark.
  assert.equal(
    helperExpected(win("file:///C:/ODAK/TAKIP.html", windows)),
    true,
  );
  assert.equal(
    helperExpected(
      win("file:///C:/ODAK/TAKIP.html?windowSizing=native", "Mac"),
    ),
    true,
  );
  // A Mac opening the file, or a page on the web, has no helper.
  assert.equal(
    helperExpected(win("file:///Users/ben/TAKIP.html", "Macintosh")),
    false,
  );
  assert.equal(helperExpected(win("https://example.com/", windows)), false);
});
