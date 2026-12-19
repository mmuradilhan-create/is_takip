import test from "node:test";
import assert from "node:assert/strict";
import { createRecord, validateStore } from "../src/model.js";
import {
  workspaceSignature,
  makeHistoryEntry,
  pushHistory,
  storedHistoryEntry,
  undoEntry,
  readHistory,
} from "../src/workspace-history.js";

const originalTime = "2026-11-06T09:00:00.000Z";
const editedTime = "2026-11-06T10:00:00.000Z";
const copy = (value) => JSON.parse(JSON.stringify(value));
function record(id, overrides = {}) {
  return createRecord({
    id,
    title: `Örnek ${id}`,
    description: "Birinci satır\nİkinci satır",
    createdAt: originalTime,
    updatedAt: originalTime,
    sourceDate: "2026-11-06",
    nextAction: "Kontrol et",
    sourceFields: { Sütun: "Özgün bilgi", __formulas: { Hücre: "=A1+1" } },
    ...overrides,
  });
}
function state(records = [], density = "comfortable") {
  return { records, preferences: { density } };
}
function freeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

function context(note, sessionId = "work") {
  return {
    version: 1,
    currentId: null,
    entries:
      note == null
        ? []
        : [
            {
              recordId: "daily",
              sessionId,
              status: "paused",
              elapsedMs: 0,
              startedAt: null,
              ownerId: null,
              updatedAt: 1000,
              trackTime: false,
              draftNote: note,
            },
          ],
  };
}

test("draft-only restore history is one detached step with guarded Undo while ordinary signatures ignore live typing", () => {
  const workspace = state([record("daily")]);
  const before = context(null);
  const after = context("  Geri yüklendi\n");
  const entry = makeHistoryEntry(workspace, workspace, "Taslak yükleme", {
    sessionChange: { version: 1, before, after },
  });
  assert.equal(entry.changes.length, 0);
  assert.equal(entry.beforeSignature, entry.afterSignature);
  assert.equal(
    workspaceSignature({ ...workspace, workSessions: after }),
    workspaceSignature(workspace),
  );
  assert.deepEqual(undoEntry({ ...workspace, workSessions: after }, entry), {
    ...workspace,
    workSessions: before,
  });
  const changed = context("Sonradan değişti");
  assert.throws(
    () => undoEntry({ ...workspace, workSessions: changed }, entry),
    { name: "WorkDraftConflictError" },
  );
  assert.deepEqual(
    readHistory([entry], { ...workspace, workSessions: changed }),
    [entry],
  );
  after.entries[0].draftNote = "Dışarıdan değiştirildi";
  assert.equal(
    entry.sessionChange.after.entries[0].draftNote,
    "  Geri yüklendi\n",
  );
  assert.throws(() =>
    makeHistoryEntry(workspace, workspace, "Boş", {
      sessionChange: { version: 1, before, after: before },
    }),
  );
});

test("a valid restore history survives later record changes and typing, while malformed session history is discarded", () => {
  const before = state([record("daily")]);
  const after = state([record("daily", { title: "Yüklenen başlık" })]);
  const sessionsBefore = context("Eski taslak");
  const sessionsAfter = context("Yeni taslak", "new-work");
  const restored = makeHistoryEntry(before, after, "Yedek", {
    sessionChange: { version: 1, before: sessionsBefore, after: sessionsAfter },
  });
  const edited = state([record("daily", { title: "Daha yeni başlık" })]);
  const recordChange = makeHistoryEntry(after, edited, "Düzenleme");
  const typed = context("Sonradan yazılan metin", "new-work");
  const history = readHistory([restored, recordChange], {
    ...edited,
    workSessions: typed,
  });
  assert.equal(history.length, 2);
  const undone = undoEntry({ ...edited, workSessions: typed }, history[1]);
  assert.deepEqual(undone.records, after.records);
  assert.deepEqual(undone.workSessions, typed);
  assert.throws(() => undoEntry(undone, history[0]), {
    name: "WorkDraftConflictError",
  });
  const malformed = copy(restored);
  malformed.sessionChange.after.entries[0].status = "unknown";
  assert.deepEqual(readHistory([malformed], after), []);
});

function validSteps() {
  const weekly = record("weekly", {
    type: "weekly",
    targetValue: 4,
    currentValue: 2,
    metric: "Rapor",
    periodKey: "2026-W45",
  });
  const daily = record("daily", {
    parentId: weekly.id,
    priority: "high",
    dueDate: "2026-11-07",
  });
  const first = state([weekly, daily]);
  const edited = state([
    weekly,
    { ...daily, title: "Güncellenen iş", updatedAt: editedTime },
  ]);
  const done = state([weekly, { ...edited.records[1], status: "completed" }]);
  const compact = state(done.records, "compact");
  const unlinked = state(
    [{ ...compact.records[1], parentId: null }],
    "compact",
  );
  const reset = state([], "compact");
  const restored = state(
    [
      record("waiting", {
        type: "waiting",
        expectedFrom: "Örnek ekip",
        lastFollowUpDate: "2026-11-05",
      }),
    ],
    "compact",
  );
  return [first, edited, done, compact, unlinked, reset, restored];
}

test("record additions, edits, completion, unlinking deletion, reset and restore undo exactly", () => {
  const states = validSteps();
  let history = [];
  for (let index = 1; index < states.length; index++) {
    history = pushHistory(
      history,
      makeHistoryEntry(states[index - 1], states[index], `İşlem ${index}`),
    );
  }
  let current = copy(states.at(-1));
  for (let index = states.length - 2; index >= 0; index--) {
    current = undoEntry(current, history.pop());
    assert.deepEqual(current, states[index]);
    validateStore({ version: 1, records: current.records });
  }
  assert.equal(current.records[1].parentId, "weekly");
  assert.equal(current.records[1].createdAt, originalTime);
  assert.equal(current.records[1].updatedAt, originalTime);
  assert.deepEqual(
    current.records[1].sourceFields,
    states[0].records[1].sourceFields,
  );

  const empty = state();
  const addition = makeHistoryEntry(empty, states[0], "Yeni kayıt");
  assert.deepEqual(undoEntry(states[0], addition), empty);
});

test("history records only changed records and makes detached JSON-safe snapshots", () => {
  const weekly = record("weekly", { type: "weekly" });
  const daily = record("daily", { parentId: weekly.id });
  const before = state([weekly, daily]);
  const after = state([
    weekly,
    { ...daily, priority: "urgent", updatedAt: editedTime },
  ]);
  const frozenBefore = freeze(copy(before));
  const frozenAfter = freeze(copy(after));
  const entry = makeHistoryEntry(
    frozenBefore,
    frozenAfter,
    "Öncelik güncelleme",
  );
  assert.equal(entry.changes.length, 1);
  assert.equal(entry.changes[0].id, daily.id);
  assert.deepEqual(entry.beforeOrder, [weekly.id, daily.id]);
  assert.deepEqual(entry.afterOrder, [weekly.id, daily.id]);
  entry.changes[0].before.sourceFields.Sütun = "Yalnızca geçmiş kopyası";
  assert.equal(frozenBefore.records[1].sourceFields.Sütun, "Özgün bilgi");
  assert.equal(frozenAfter.records[1].sourceFields.Sütun, "Özgün bilgi");
  assert.doesNotThrow(() => JSON.stringify(entry));
});

test("preference-only and record-order changes remain undoable without record patches", () => {
  const first = record("one");
  const second = record("two");
  const original = state([first, second]);
  const changed = state([first, second], "compact");
  const densityEntry = makeHistoryEntry(original, changed, "Liste görünümü");
  assert.deepEqual(densityEntry.changes, []);
  assert.deepEqual(undoEntry(changed, densityEntry), original);

  const reordered = state([second, first]);
  const orderEntry = makeHistoryEntry(original, reordered, "Sıra");
  assert.deepEqual(orderEntry.changes, []);
  assert.deepEqual(undoEntry(reordered, orderEntry), original);
});

test("unchanged snapshots create no step and signatures ignore object-key ordering", () => {
  const original = state([record("one")]);
  const reorderedKeys = {
    preferences: { density: "comfortable" },
    records: copy(original.records),
  };
  reorderedKeys.records[0].sourceFields = {
    __formulas: { Hücre: "=A1+1" },
    Sütun: "Özgün bilgi",
  };
  assert.equal(workspaceSignature(original), workspaceSignature(reorderedKeys));
  assert.equal(makeHistoryEntry(original, reorderedKeys, "Aynı"), null);
  const earlier = [{ marker: 1 }];
  const result = pushHistory(earlier, null);
  assert.deepEqual(result, earlier);
  assert.notEqual(result, earlier);
  assert.notEqual(
    workspaceSignature(original),
    workspaceSignature(state([record("one")], "compact")),
  );
});

test("serialized histories reload and undo every retained step without changing source history", () => {
  const states = validSteps();
  const entries = states
    .slice(1)
    .map((after, index) =>
      makeHistoryEntry(states[index], after, `İşlem ${index}`),
    );
  const raw = freeze(JSON.parse(JSON.stringify(entries)));
  const loaded = readHistory(raw, states.at(-1));
  assert.deepEqual(loaded, entries);
  assert.notEqual(loaded[0], raw[0]);
  let cursor = states.at(-1);
  for (const entry of [...loaded].reverse()) cursor = undoEntry(cursor, entry);
  assert.deepEqual(cursor, states[0]);
  assert.deepEqual(raw, entries);
});

test("external record, order and preference changes prevent stale undo", () => {
  const before = state([record("one"), record("two")]);
  const after = state([
    before.records[0],
    { ...before.records[1], status: "completed" },
  ]);
  const entry = makeHistoryEntry(before, after, "Tamamla");
  const changedElsewhere = state([
    { ...after.records[0], owner: "Başka pencere" },
    after.records[1],
  ]);
  const reorderedElsewhere = state([...after.records].reverse());
  const densityElsewhere = state(after.records, "compact");
  for (const current of [
    changedElsewhere,
    reorderedElsewhere,
    densityElsewhere,
  ]) {
    const untouched = copy(current);
    assert.throws(
      () => undoEntry(current, entry),
      /başka bir işlemde veya pencerede değişti/,
    );
    assert.deepEqual(current, untouched);
    assert.deepEqual(readHistory([entry], current), []);
  }
});

test("malformed entry structures, forged patch snapshots and broken chains are discarded", () => {
  const before = state([record("one")]);
  const after = state([{ ...before.records[0], priority: "urgent" }]);
  const later = state([{ ...after.records[0], status: "completed" }]);
  const entry = makeHistoryEntry(before, after, "Öncelik");
  const next = makeHistoryEntry(after, later, "Tamamla");
  const invalidEntries = [
    { ...entry, version: 3 },
    { ...entry, beforeOrder: ["one", "one"] },
    { ...entry, afterOrder: [] },
    { ...entry, changes: [] },
    { ...entry, beforePreferences: { density: "other" } },
    { ...entry, beforeSignature: entry.afterSignature },
    { ...entry, changes: [{ ...entry.changes[0], id: "different" }] },
    {
      ...entry,
      changes: [
        {
          ...entry.changes[0],
          after: { ...after.records[0], owner: "Forged" },
        },
      ],
    },
    {
      ...entry,
      changes: [
        {
          ...entry.changes[0],
          before: { ...before.records[0], dueDate: "2026-02-30" },
        },
      ],
    },
    {
      ...entry,
      changes: [
        {
          ...entry.changes[0],
          before: { ...before.records[0], status: "unknown" },
        },
      ],
    },
    { ...entry, changes: [{ ...entry.changes[0], before: null }] },
  ];
  for (const malformed of invalidEntries) {
    assert.deepEqual(readHistory([malformed], after), []);
    assert.throws(() => undoEntry(after, malformed));
  }
  assert.deepEqual(readHistory([next, entry], later), []);
  assert.deepEqual(
    readHistory(
      [entry, { ...next, beforeSignature: entry.beforeSignature }],
      later,
    ),
    [],
  );
  for (const value of [undefined, null, {}, "bad", [null], [undefined]]) {
    assert.deepEqual(readHistory(value, later), []);
  }
});

test("a tampered deleted-parent patch cannot restore a dangling daily link", () => {
  const weekly = record("weekly", { type: "weekly" });
  const daily = record("daily", { parentId: "weekly" });
  const before = state([weekly, daily]);
  const after = state([{ ...daily, parentId: null }]);
  const entry = makeHistoryEntry(before, after, "Haftalık hedefi sil");
  const malformed = copy(entry);
  malformed.changes = malformed.changes.filter(
    (change) => change.id !== "weekly",
  );
  assert.throws(() => undoEntry(after, malformed));
  assert.deepEqual(readHistory([malformed], after), []);
  assert.deepEqual(undoEntry(after, entry), before);
});

test("count and byte budgets trim oldest entries immutably while always keeping latest", () => {
  const states = [state()];
  for (let index = 0; index < 5; index++)
    states.push(state([record("one", { title: `İş ${index}` })]));
  const entries = states
    .slice(1)
    .map((after, index) =>
      makeHistoryEntry(states[index], after, `Adım ${index}`),
    );
  const earlier = freeze(entries.slice(0, 4));
  const limited = pushHistory(earlier, entries[4], { maxEntries: 2 });
  assert.deepEqual(limited, entries.slice(-2));
  assert.equal(earlier.length, 4);
  assert.deepEqual(pushHistory(earlier, entries[4], { maxBytes: 0 }), [
    entries[4],
  ]);
  const huge = makeHistoryEntry(
    state(),
    state([record("large", { description: "İçerik ".repeat(1000) })]),
    "Büyük işlem",
  );
  assert.deepEqual(pushHistory(entries, huge, { maxBytes: 100 }), [huge]);
  assert.deepEqual(undoEntry(states[5], limited[1]), states[4]);
  assert.throws(
    () => pushHistory([], entries[0], { maxEntries: 0 }),
    /sınırları/,
  );
  assert.throws(
    () => pushHistory([], entries[0], { maxBytes: -1 }),
    /sınırları/,
  );
});

test("readHistory caps a long valid chain and rejects unsupported snapshot fields", () => {
  const states = [state()];
  let entries = [];
  for (let index = 0; index < 35; index++) {
    const next = state([record("one", { title: `Adım ${index}` })]);
    entries.push(makeHistoryEntry(states.at(-1), next, `İşlem ${index}`));
    states.push(next);
  }
  const result = readHistory(entries, states.at(-1));
  assert.equal(result.length, 30);
  assert.deepEqual(result, entries.slice(-30));
  const badRecord = { ...record("one"), createdAt: "not-a-date" };
  assert.throws(
    () => makeHistoryEntry(state(), state([badRecord]), "Geçersiz"),
    /doğrulanamadı/,
  );
  assert.throws(
    () =>
      workspaceSignature({
        records: [],
        preferences: { density: "comfortable", other: true },
      }),
    /görünüm tercihi/,
  );
  assert.throws(
    () =>
      workspaceSignature(state([{ ...record("one"), unsupported: undefined }])),
    /JSON/,
  );
});

test("labels are safe bounded text and Unicode data remains exact through undo", () => {
  const before = state([
    record("one", {
      title: "İş, ıhlamur ve Çığ",
      sourceFields: { Özgün: "👁️\nTürkçe", İlerleme: 0.5 },
    }),
  ]);
  const after = state([{ ...before.records[0], title: "Değişti" }]);
  const entry = makeHistoryEntry(
    before,
    after,
    `  Başlık\n${"x".repeat(150)}\u0000 `,
  );
  assert.equal(entry.label.length, 120);
  assert.equal(/[\u0000-\u001f]/.test(entry.label), false);
  assert.deepEqual(undoEntry(after, JSON.parse(JSON.stringify(entry))), before);
});

test("a remembered history chain gives the same answer as a full check when unchanged, extended, undone or tampered", () => {
  const states = validSteps();
  const entries = states
    .slice(1)
    .map((after, index) =>
      makeHistoryEntry(states[index], after, `İşlem ${index}`),
    );
  const raw = (list) => JSON.parse(JSON.stringify(list));
  const top = states.length - 1;
  // Full check, then the same chain again (only work notes would differ).
  assert.deepEqual(
    readHistory(raw(entries.slice(0, -1)), states[top - 1]),
    entries.slice(0, -1),
  );
  assert.deepEqual(
    readHistory(raw(entries.slice(0, -1)), copy(states[top - 1])),
    entries.slice(0, -1),
  );
  // One new step on top.
  assert.deepEqual(readHistory(raw(entries), states[top]), entries);
  // The top step undone.
  assert.deepEqual(
    readHistory(raw(entries.slice(0, -1)), states[top - 1]),
    entries.slice(0, -1),
  );
  // A new step that does not continue the chain is refused like before.
  const foreign = makeHistoryEntry(
    state([record("x")]),
    state([record("x", { title: "Başka" })]),
    "Yabancı",
  );
  assert.deepEqual(
    readHistory(raw([...entries.slice(0, -1), foreign]), states[top]),
    [],
  );
  // The remembered chain never vouches for a different current state.
  assert.deepEqual(readHistory(raw(entries), states[0]), []);
  assert.deepEqual(readHistory(raw(entries), states[top]), entries);
});

function note(id, text) {
  return { id, text, createdAt: originalTime, updatedAt: originalTime };
}

test("steps are stored without repeating the record order, yet read back and undo exactly", () => {
  const ids = Array.from({ length: 40 }, (_, index) => `kayit-${index}`);
  const base = ids.map((id) => record(id));
  const s0 = { ...state(base), notes: [note("n1", "Birinci")] };
  // Edit one record: order, preferences and notes unchanged.
  const s1 = {
    ...s0,
    records: base.map((item, index) =>
      index === 3 ? { ...item, priority: "urgent" } : item,
    ),
  };
  // Add a record at the end.
  const s2 = { ...s1, records: [...s1.records, record("yeni")] };
  // Delete one from the middle (its place must come back on undo).
  const s3 = { ...s2, records: s2.records.filter((item) => item.id !== "kayit-7") };
  // Reorder.
  const s4 = { ...s3, records: [s3.records[1], s3.records[0], ...s3.records.slice(2)] };
  // Notes and preferences change.
  const s5 = { ...state(s4.records, "compact"), notes: [note("n1", "Değişti")] };
  const states = [s0, s1, s2, s3, s4, s5];
  const entries = states
    .slice(1)
    .map((after, index) => makeHistoryEntry(states[index], after, `Adım ${index + 1}`));
  const stored = copy(entries.map(storedHistoryEntry));
  assert.deepEqual(stored.map((entry) => entry.version), [2, 2, 2, 2, 2]);
  // Plain edits and additions keep no order at all; a deletion or a reorder
  // keeps only the order before it.
  assert.deepEqual(
    stored.map((entry) => Object.hasOwn(entry, "beforeOrder")),
    [false, false, true, true, false],
  );
  for (const entry of stored) {
    assert.equal(Object.hasOwn(entry, "afterOrder"), false);
    assert.equal(Object.hasOwn(entry, "afterNotes"), false);
  }
  assert.equal(Object.hasOwn(stored[0], "beforeNotes"), false);
  assert.deepEqual(stored[4].beforeNotes, s0.notes);
  assert.deepEqual(stored[4].beforePreferences, { density: "comfortable" });
  assert.ok(
    JSON.stringify(stored[0]).length <
      JSON.stringify(entries[0]).length - 2 * JSON.stringify(ids).length,
  );
  // Read back from the stored form: the same full steps as made.
  assert.deepEqual(readHistory(stored, s5), copy(entries));
  // Older full steps mixed with stored ones still form one chain.
  const mixed = [copy(entries[0]), stored[1], copy(entries[2]), stored[3], stored[4]];
  assert.deepEqual(readHistory(mixed, s5), copy(entries));
  // Undo walks all the way back, the deleted record returning in its place.
  let cursor = s5;
  for (let index = stored.length - 1; index >= 0; index--) {
    cursor = undoEntry(cursor, stored[index]);
    assert.deepEqual(cursor, copy(states[index]));
  }
  // A stored step does not fit another state.
  assert.throws(() => undoEntry(s4, stored[4]));
  assert.deepEqual(readHistory(stored, s4), []);
});

test("the byte budget counts steps as stored", () => {
  const ids = Array.from({ length: 200 }, (_, index) => `kayit-${index}`);
  let current = state(ids.map((id) => record(id)));
  let history = [];
  for (let index = 0; index < 30; index++) {
    const next = {
      ...current,
      records: current.records.map((item, at) =>
        at === index ? { ...item, owner: `Kişi ${index}` } : item,
      ),
    };
    history = pushHistory(history, makeHistoryEntry(current, next, `Adım ${index}`), {
      maxBytes: 120_000,
    });
    current = next;
  }
  // In full form each step repeats 200 ids twice (~10 KB): only about a
  // dozen would fit. Stored, all 30 do.
  assert.equal(history.length, 30);
  assert.ok(JSON.stringify(history.map(storedHistoryEntry)).length < 120_000);
  assert.equal(readHistory(copy(history.map(storedHistoryEntry)), current).length, 30);
});

test("an edit stores only the fields it changed, however long the record", () => {
  const long = record("toplanti", {
    description: "Uzun toplantı notu. ".repeat(400),
  });
  const before = state([long, record("diger")]);
  const after = state([{ ...long, status: "completed" }, before.records[1]]);
  const removedAfter = state([after.records[0]]);
  const addedAfter = state([...removedAfter.records, record("yeni")]);
  const steps = [
    makeHistoryEntry(before, after, "Tamamla"),
    makeHistoryEntry(after, removedAfter, "Sil"),
    makeHistoryEntry(removedAfter, addedAfter, "Ekle"),
  ];
  const stored = copy(steps.map(storedHistoryEntry));
  assert.deepEqual(stored[0].changes, [
    { id: "toplanti", patch: { status: before.records[0].status } },
  ]);
  assert.ok(JSON.stringify(stored[0]).length < 400);
  assert.ok(JSON.stringify(steps[0]).length > 16000);
  assert.deepEqual(stored[1].changes, [
    { id: "diger", removed: before.records[1] },
  ]);
  assert.deepEqual(stored[2].changes, [{ id: "yeni", added: true }]);
  assert.deepEqual(readHistory(stored, addedAfter), copy(steps));
  let cursor = addedAfter;
  cursor = undoEntry(cursor, stored[2]);
  assert.deepEqual(cursor, copy(removedAfter));
  cursor = undoEntry(cursor, stored[1]);
  assert.deepEqual(cursor, copy(after));
  cursor = undoEntry(cursor, stored[0]);
  assert.deepEqual(cursor, copy(before));
  // A patch for a record the state does not have is not a step.
  assert.deepEqual(readHistory([stored[0]], removedAfter), []);
});
