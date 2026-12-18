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
});
