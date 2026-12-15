import test from "node:test";
import assert from "node:assert/strict";
import { createRecord, validateStore } from "../src/model.js";
import { resolveActionSource, syncActionLinks } from "../src/action-links.js";
import {
  addMeetingItem,
  decisionProgress,
  editMeetingItem,
  itemsFromDecisionText,
  itemsWithDecisionText,
  linkMeetingItem,
  meetingItemsOf,
  openDecisions,
  removeMeetingItem,
  setMeetingItemKind,
  toggleMeetingItem,
} from "../src/meeting-items.js";

const STAMP = "2026-11-01T09:00:00.000Z";
const NOW = new Date("2026-11-02T10:00:00.000Z");
const meeting = (input = {}) =>
  createRecord({
    id: "m",
    type: "meeting",
    title: "Haftalık",
    createdAt: STAMP,
    updatedAt: STAMP,
    ...input,
  });
const work = (id, status = "in_progress") =>
  createRecord({
    id,
    title: id,
    type: "daily",
    status,
    createdAt: STAMP,
    updatedAt: STAMP,
    sourceFields: { __followupSource: { recordId: "m", type: "meeting" } },
  });

test("decision text turns into items without numbering, bullets or marks", () => {
  let n = 0;
  const items = itemsFromDecisionText(
    "1) Bütçe onaylandı\n2. Test planı\n- Ali arayacak\n• Rapor\n[x] Taslak gönderildi\n\n  serbest satır ",
    () => `i${n++}`,
  );
  assert.deepEqual(
    items.map((item) => [item.text, item.done]),
    [
      ["Bütçe onaylandı", false],
      ["Test planı", false],
      ["Ali arayacak", false],
      ["Rapor", false],
      ["Taslak gönderildi", true],
      ["serbest satır", false],
    ],
  );
  assert.ok(items.every((item) => item.kind === "decision"));
});

test("a meeting saved before items reads its text; decisions follow the meeting", () => {
  const open = meeting({ decision: "A\nB" });
  assert.deepEqual(
    meetingItemsOf(open).map((item) => [item.id, item.done]),
    [
      ["m:decision:0", false],
      ["m:decision:1", false],
    ],
  );
  const closed = meeting({ decision: "A", status: "completed" });
  assert.equal(meetingItemsOf(closed)[0].done, true);
  assert.deepEqual(openDecisions(open), []);
  assert.equal(Object.hasOwn(open, "meetingItems"), false);
});

test("item edits keep the decision text in step and survive a store round trip", () => {
  let record = meeting({ decision: "Eski karar" });
  record = addMeetingItem(
    record,
    { text: "Yeni karar", id: "a" },
    { now: NOW },
  );
  record = addMeetingItem(
    record,
    { kind: "note", text: "Fiyat tartışıldı", id: "b" },
    { now: NOW },
  );
  assert.equal(record.decision, "Eski karar\nYeni karar");
  record = toggleMeetingItem(record, "a", { now: NOW });
  assert.equal(record.meetingItems[1].done, true);
  assert.equal(record.meetingItems[1].doneAt, NOW.toISOString());
  assert.throws(() => toggleMeetingItem(record, "b"), /Notlar tiklenmez/);
  record = editMeetingItem(record, "a", "Yeni karar 2", { now: NOW });
  record = setMeetingItemKind(record, "b", "decision", { now: NOW });
  assert.equal(record.decision, "Eski karar\nYeni karar 2\nFiyat tartışıldı");
  record = removeMeetingItem(record, "m:decision:0", { now: NOW });
  assert.equal(record.decision, "Yeni karar 2\nFiyat tartışıldı");
  assert.equal(record.updatedAt, NOW.toISOString());
  const [saved] = validateStore({ version: 1, records: [record] }).records;
  assert.deepEqual(saved.meetingItems, record.meetingItems);
  assert.throws(() => addMeetingItem(record, { text: "  " }), /boş/);
});

test("editing decisions as text keeps ticks, links and notes", () => {
  let record = meeting();
  record = addMeetingItem(record, { text: "A", id: "a" });
  record = addMeetingItem(record, { text: "B", id: "b" });
  record = addMeetingItem(record, { kind: "note", text: "N", id: "n" });
  record = toggleMeetingItem(record, "a");
  record = linkMeetingItem(record, "b", "w1");
  let n = 0;
  const items = itemsWithDecisionText(record, "B\nC\nA", () => `new${n++}`);
  assert.deepEqual(
    items.map((item) => [item.id, item.text, item.done, item.targetId]),
    [
      ["b", "B", false, "w1"],
      ["new1", "C", false, undefined],
      ["a", "A", true, undefined],
      ["n", "N", undefined, undefined],
    ],
  );
});

test("a decision made into a work counts done once the work closes", () => {
  let record = meeting();
  record = addMeetingItem(record, { text: "Rapor", id: "a" });
  record = linkMeetingItem(record, "a", "w1");
  assert.deepEqual(decisionProgress(record, [record, work("w1")]), {
    total: 1,
    done: 0,
  });
  assert.deepEqual(
    decisionProgress(record, [record, work("w1", "completed")]),
    { total: 1, done: 1 },
  );
});

test("a meeting stays open until its works close and its decisions are done", () => {
  let record = addMeetingItem(meeting(), { text: "Karar", id: "a" });
  const closedWork = work("w1", "completed");
  const before = [record, work("w1")];
  const after = syncActionLinks(before, [record, closedWork]);
  assert.equal(after[0].status, "in_progress");
  assert.equal(resolveActionSource(record, after).status, "in_progress");

  const ticked = toggleMeetingItem(after[0], "a", { now: NOW });
  const done = syncActionLinks(after, [ticked, closedWork]);
  assert.equal(done[0].status, "completed");

  const unticked = toggleMeetingItem(done[0], "a", { now: NOW });
  assert.equal(
    syncActionLinks(done, [unticked, closedWork])[0].status,
    "in_progress",
  );
});

test("items without a decision text give the text", () => {
  const record = meeting({
    meetingItems: [
      { id: "a", kind: "decision", text: "A", done: true },
      { id: "n", kind: "note", text: "N" },
    ],
  });
  assert.equal(record.decision, "A");
  assert.equal(record.meetingItems[0].done, true);
});

test("a meeting's minutes are dropped when it becomes another type", () => {
  const record = addMeetingItem(meeting(), { text: "Karar", id: "a" });
  const moved = createRecord({ ...record, type: "daily", status: "planned" });
  assert.equal(Object.hasOwn(moved, "meetingItems"), false);
  assert.throws(
    () => createRecord({ ...record, liveSince: "dün" }),
    /başlangıç zamanı/,
  );
});

test("a meeting status set by hand stands until everything is done", () => {
  let record = addMeetingItem(meeting(), { text: "Karar", id: "a" });
  const open = [record, work("w1")];
  // Closed by hand with a work still open: the work's change keeps it closed.
  const closed = { ...record, status: "completed", statusByHand: true };
  let after = syncActionLinks(open, [closed, work("w1")]);
  assert.equal(after[0].status, "completed");
  assert.equal(resolveActionSource(after[0], after).status, "completed");
  after = syncActionLinks(after, [after[0], work("w1", "planned")]);
  assert.equal(after[0].status, "completed");
  // Reopened by hand once everything is done: it stays open until the next
  // change finds everything done again.
  const doneRecords = [
    toggleMeetingItem(record, "a", { now: NOW }),
    work("w1", "completed"),
  ];
  const projected = syncActionLinks(open, doneRecords);
  assert.equal(projected[0].status, "completed");
  const reopened = {
    ...projected[0],
    status: "in_progress",
    statusByHand: true,
  };
  after = syncActionLinks(projected, [reopened, projected[1]]);
  assert.equal(after[0].status, "in_progress");
  assert.equal(resolveActionSource(after[0], after).status, "in_progress");
  // Writing more minutes (a note, a new open decision, an edit) keeps it
  // open: nothing more got done.
  const noted = addMeetingItem(after[0], {
    text: "Not",
    kind: "note",
    id: "n",
  });
  after = syncActionLinks(after, [noted, after[1]]);
  assert.equal(after[0].status, "in_progress");
  assert.equal(after[0].statusByHand, true);
  // A new tick on a done meeting closes it and gives the status back.
  const added = addMeetingItem(after[0], { text: "Yeni", id: "b" });
  const ticked = toggleMeetingItem(added, "b", { now: NOW });
  const closedAgain = syncActionLinks(after, [ticked, after[1]]);
  assert.equal(closedAgain[0].status, "completed");
  assert.equal(Object.hasOwn(closedAgain[0], "statusByHand"), false);
  // The flag survives a store round trip, and only true is kept.
  const [saved] = validateStore({ version: 1, records: [reopened] }).records;
  assert.equal(saved.statusByHand, true);
  assert.equal(
    Object.hasOwn(
      createRecord({ ...record, statusByHand: "evet" }),
      "statusByHand",
    ),
    false,
  );
});

test("a meeting left running counts as ended the next day or after eight hours", async () => {
  const { isLive, liveMeeting } = await import("../src/meeting-items.js");
  const started = new Date(2026, 11, 8, 9, 0);
  const record = meeting({ liveSince: started.toISOString() });
  assert.equal(isLive(record, new Date(2026, 11, 8, 16, 59)), true);
  assert.equal(isLive(record, new Date(2026, 11, 8, 17, 0)), false);
  const late = meeting({
    liveSince: new Date(2026, 11, 8, 23, 30).toISOString(),
  });
  assert.equal(isLive(late, new Date(2026, 11, 8, 23, 50)), true);
  assert.equal(isLive(late, new Date(2026, 11, 9, 0, 10)), false);
  assert.equal(liveMeeting([record], new Date(2026, 11, 9, 9, 0)), null);
  assert.equal(isLive(meeting(), new Date()), false);
});

test("editing the decision text keeps ticks and links of numbered and multi-line decisions", async () => {
  const { itemsWithDecisionText, decisionTextFromItems } =
    await import("../src/meeting-items.js");
  const record = {
    ...meeting(),
    meetingItems: [
      {
        id: "a",
        kind: "decision",
        text: "1. Bütçe onaylandı",
        done: true,
        doneAt: NOW.toISOString(),
        targetId: "w1",
      },
      {
        id: "b",
        kind: "decision",
        text: "Sunum\nikinci satırı",
        done: true,
        doneAt: NOW.toISOString(),
      },
      { id: "c", kind: "decision", text: "Değişecek", done: false },
      { id: "n", kind: "note", text: "Not", done: false },
    ],
  };
  const text = decisionTextFromItems(record.meetingItems).replace(
    "Değişecek",
    "Değişti",
  );
  const items = itemsWithDecisionText(record, text, () => "yeni");
  assert.deepEqual(
    items.map((item) => [
      item.id,
      item.text,
      item.done === true,
      item.targetId ?? null,
    ]),
    [
      ["a", "1. Bütçe onaylandı", true, "w1"],
      ["b", "Sunum\nikinci satırı", true, null],
      ["yeni", "Değişti", false, null],
      ["n", "Not", false, null],
    ],
  );
});

test("unlinking a work made from a decision leaves the decision open again", async () => {
  const { unlinkMeetingAction } = await import("../src/action-links.js");
  const record = linkMeetingItem(
    addMeetingItem(meeting(), { text: "Bütçe", id: "a" }),
    "a",
    "w1",
    { now: NOW },
  );
  const records = [record, work("w1", "completed"), work("w2")];
  assert.equal(openDecisions(records[0], records).length, 0);
  const after = unlinkMeetingAction(records, "m", "w1", { now: NOW });
  const source = after.find((item) => item.id === "m");
  assert.equal(meetingItemsOf(source)[0].targetId, undefined);
  assert.deepEqual(
    openDecisions(source, after).map((item) => item.id),
    ["a"],
  );
});

test("a meeting's series brings the previous meeting's open decisions to take on", async () => {
  const { carryOver, carryDecisions, meetingSeriesKey } =
    await import("../src/meeting-items.js");
  const weekly = (id, date, extra = {}) =>
    createRecord({
      id,
      type: "meeting",
      title: "Haftalık",
      sourceDate: date,
      createdAt: STAMP,
      updatedAt: STAMP,
      ...extra,
    });
  let earlier = weekly("w1", "2026-11-23");
  earlier = addMeetingItem(earlier, { text: "Eski karar", id: "x" });
  let last = weekly("w2", "2026-11-30");
  for (const [id, text] of [
    ["a", "Açık karar"],
    ["b", "Bitmiş karar"],
    ["c", "İşe dönmüş karar"],
  ])
    last = addMeetingItem(last, { text, id });
  last = addMeetingItem(last, { text: "Bir not", id: "n", kind: "note" });
  last = toggleMeetingItem(last, "b", { now: NOW });
  last = linkMeetingItem(last, "c", "work", { now: NOW });
  const now = weekly("w3", "2026-12-07");
  const other = createRecord({
    id: "o",
    type: "meeting",
    title: "Başka",
    sourceDate: "2026-12-01",
  });
  const work = createRecord({ id: "work", title: "İş", status: "in_progress" });
  const records = [earlier, last, now, other, work];
  assert.equal(meetingSeriesKey(now), "name:haftalık");
  assert.equal(
    meetingSeriesKey({ type: "meeting", outlookId: "G-1|2026-12-07" }),
    "outlook:G-1",
  );
  const found = carryOver(now, records);
  assert.equal(found.previous.id, "w2");
  assert.deepEqual(
    found.items.map((item) => item.id),
    ["a", "c"],
  );
  const after = carryDecisions(records, "w3", "w2", ["a", "c"], { now: NOW });
  const taken = meetingItemsOf(after.find((record) => record.id === "w3"));
  assert.deepEqual(
    taken.map((item) => [item.text, item.targetId ?? null, item.carriedFrom]),
    [
      ["Açık karar", null, "w2:a"],
      ["İşe dönmüş karar", "work", "w2:c"],
    ],
  );
  const before = after.find((record) => record.id === "w2");
  assert.deepEqual(openDecisions(before, after), []);
  assert.equal(carryOver(after[2], after).items.length, 0);
  // Outlook and hand-made meetings of the same name are one series; two
  // Outlook series are told apart by their id even when they share a name.
  const { sameMeetingSeries } = await import("../src/meeting-items.js");
  const fromOutlook = weekly("w4", "2026-12-14", {
    outlookId: "G-1|2026-12-14",
  });
  assert.equal(sameMeetingSeries(fromOutlook, now), true);
  assert.equal(
    sameMeetingSeries(
      fromOutlook,
      weekly("w5", "2026-12-21", { outlookId: "G-2|2026-12-21" }),
    ),
    false,
  );
  assert.equal(
    sameMeetingSeries(
      fromOutlook,
      weekly("w6", "2026-12-21", {
        title: "Yeni ad",
        outlookId: "G-1|2026-12-21",
      }),
    ),
    true,
  );
  assert.equal(sameMeetingSeries(fromOutlook, other), false);
  assert.equal(
    carryOver(fromOutlook, [...records, fromOutlook]).previous.id,
    "w3",
  );
  // The fields survive a store round trip.
  const [saved] = validateStore({ version: 1, records: [before] }).records;
  assert.equal(
    meetingItemsOf(saved).find((item) => item.id === "a").carriedTo,
    "w3",
  );
});

test("a carried decision stays carried through a kind swap or a corrected text, and opens again when its new meeting is gone", async () => {
  const {
    carryOver,
    carryDecisions,
    setMeetingItemKind,
    itemsWithDecisionText,
  } = await import("../src/meeting-items.js");
  const weekly = (id, date, extra = {}) =>
    createRecord({
      id,
      type: "meeting",
      title: "Haftalık",
      sourceDate: date,
      createdAt: STAMP,
      updatedAt: STAMP,
      ...extra,
    });
  const before = addMeetingItem(weekly("p", "2026-11-30"), {
    text: "Rapor",
    id: "d1",
  });
  const now = weekly("c", "2026-12-07");
  let records = carryDecisions([before, now], "c", "p", ["d1"], { now: NOW });
  const carried = () => records.find((record) => record.id === "p");
  // To a note and back: still taken on, nothing offered again.
  let swapped = setMeetingItemKind(carried(), "d1", "note", { now: NOW });
  swapped = setMeetingItemKind(swapped, "d1", "decision", { now: NOW });
  assert.equal(meetingItemsOf(swapped)[0].carriedTo, "c");
  records = records.map((record) => (record.id === "p" ? swapped : record));
  assert.equal(carryOver(records[1], records).items.length, 0);
  // A corrected text keeps it carried.
  const corrected = itemsWithDecisionText(carried(), "Rapor (düzeltildi)");
  assert.equal(corrected[0].text, "Rapor (düzeltildi)");
  assert.equal(corrected[0].carriedTo, "c");
  // Its new meeting deleted: the decision is open again.
  const without = records.filter((record) => record.id !== "c");
  assert.deepEqual(
    openDecisions(carried(), without).map((item) => item.id),
    ["d1"],
  );
  // By name alone, a meeting months earlier is not the same series.
  const old = addMeetingItem(weekly("o", "2026-06-01"), {
    text: "Eski",
    id: "e1",
  });
  assert.equal(carryOver(now, [old, now]).previous, null);
  // From Outlook on both sides, the series holds however far apart.
  const fromOutlook = (id, date) =>
    weekly(id, date, { outlookId: `G-1|${date}` });
  const far = addMeetingItem(fromOutlook("of", "2026-06-01"), {
    text: "Eski",
    id: "e1",
  });
  const near = fromOutlook("on", "2026-12-07");
  assert.equal(carryOver(near, [far, near]).previous.id, "of");
});
