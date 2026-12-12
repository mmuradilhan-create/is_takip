import test from "node:test";
import assert from "node:assert/strict";
import { createRecord } from "../src/model.js";
import {
  archivableRecords,
  archivedImageIds,
  archiveFromBackup,
  withArchivedLinks,
} from "../src/archive.js";

const OLD = "2025-01-10T09:00:00.000Z";
const NEW = "2026-11-10T09:00:00.000Z";
const record = (id, input = {}) =>
  createRecord({ id, title: id, createdAt: OLD, updatedAt: OLD, ...input });

test("only records closed before the day go, and none a staying record points to", () => {
  const goal = record("goal", { type: "weekly", status: "completed" });
  const openChild = record("child", {
    parentId: "goal",
    updatedAt: NEW,
  });
  const meeting = record("meeting", {
    type: "meeting",
    status: "completed",
    meetingItems: [
      { id: "a", kind: "decision", text: "Karar", targetId: "work" },
    ],
  });
  const work = record("work", {
    status: "completed",
    sourceFields: {
      __followupSource: { recordId: "meeting", type: "meeting" },
    },
  });
  const recent = record("recent", { status: "completed", updatedAt: NEW });
  const open = record("open");
  const live = record("live", {
    type: "meeting",
    status: "completed",
    liveSince: NEW,
  });
  const lone = record("lone", { status: "cancelled" });
  const all = [goal, openChild, meeting, work, recent, open, live, lone];
  assert.deepEqual(
    archivableRecords(all, { before: "2026-06-01" }).map((item) => item.id),
    // The goal stays for its open child; the meeting and its work go together.
    ["meeting", "work", "lone"],
  );
});

test("bringing a record back brings what it points to from the archive", () => {
  const meeting = record("meeting", { type: "meeting", status: "completed" });
  const work = record("work", {
    status: "completed",
    sourceFields: {
      __followupSource: { recordId: "meeting", type: "meeting" },
    },
  });
  const lone = record("lone", { status: "completed" });
  assert.deepEqual(
    withArchivedLinks(["work"], [meeting, work, lone]).map((item) => item.id),
    ["meeting", "work"],
  );
});

test("an archive in a backup is checked, and its pictures are known", () => {
  assert.equal(archiveFromBackup(undefined), null);
  const pictured = record("p", {
    status: "completed",
    images: [
      {
        id: "img-01234567-89ab-cdef-0123-456789abcdef",
        addedAt: OLD,
        from: "note",
      },
    ],
  });
  const [read] = archiveFromBackup([pictured]);
  assert.equal(read.id, "p");
  assert.deepEqual(
    [...archivedImageIds([read])],
    ["img-01234567-89ab-cdef-0123-456789abcdef"],
  );
  assert.throws(() => archiveFromBackup({}), /arşiv geçersiz/);
  assert.throws(() => archiveFromBackup([{ id: "x" }]), /arşiv kaydı geçersiz/);
});
