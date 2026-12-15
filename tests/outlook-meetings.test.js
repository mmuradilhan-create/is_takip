import test from "node:test";
import assert from "node:assert/strict";
import { createRecord } from "../src/model.js";
import {
  normalizeOutlookFeed,
  outlookMeetingOf,
  outlookStatusText,
  outlookTimeRange,
  todaysOutlookMeetings,
} from "../src/outlook-meetings.js";

const now = new Date(2026, 11, 7, 10, 30);
const meeting = (id, start, end, extra = {}) => ({
  id,
  title: `Toplantı ${id}`,
  start,
  end,
  location: "",
  ...extra,
});

test("an Outlook feed keeps only well-formed meetings, in time order", () => {
  const feed = normalizeOutlookFeed(
    {
      readAt: "2026-12-07T10:29:00",
      state: "ok",
      items: [
        meeting("b", "2026-12-07T14:00", "2026-12-07T15:00", {
          location: "  Oda 3 ",
        }),
        meeting("a", "2026-12-07T09:00", "2026-12-07T10:00"),
        meeting("a", "2026-12-07T11:00", "2026-12-07T12:00"),
        meeting("ters", "2026-12-07T12:00", "2026-12-07T11:00"),
        meeting("bozuk", "yarın", "2026-12-07T11:00"),
        {
          id: "başlıksız",
          title: " ",
          start: "2026-12-07T09:00",
          end: "2026-12-07T10:00",
        },
        null,
      ],
    },
    now,
  );
  assert.equal(feed.state, "ok");
  assert.deepEqual(
    feed.items.map((item) => [item.id, item.date, item.location]),
    [
      ["a", "2026-12-07", ""],
      ["b", "2026-12-07", "Oda 3"],
    ],
  );
  assert.equal(outlookTimeRange(feed.items[1]), "14:00–15:00");
});

test("a feed left from earlier, a closed Outlook or a failure shows no meetings", () => {
  const items = [meeting("a", "2026-12-07T11:00", "2026-12-07T12:00")];
  assert.deepEqual(
    normalizeOutlookFeed(
      { readAt: "2026-12-07T10:10:00", state: "ok", items },
      now,
    ),
    { state: "none", items: [] },
  );
  assert.deepEqual(normalizeOutlookFeed(undefined, now), {
    state: "none",
    items: [],
  });
  assert.deepEqual(
    normalizeOutlookFeed(
      { readAt: "2026-12-07T10:30:00", state: "closed", items },
      now,
    ),
    { state: "closed", items: [] },
  );
  assert.deepEqual(
    normalizeOutlookFeed(
      {
        readAt: "2026-12-07T10:30:00",
        state: "error",
        message: "meşgul",
        items,
      },
      now,
    ),
    { state: "error", items: [], message: "meşgul" },
  );
});

test("today's Outlook meetings say whether they are over, going on or to come", () => {
  const feed = normalizeOutlookFeed(
    {
      readAt: "2026-12-07T10:30:00",
      state: "ok",
      items: [
        meeting("sabah", "2026-12-07T09:00", "2026-12-07T10:00"),
        meeting("şimdi", "2026-12-07T10:00", "2026-12-07T11:00"),
        meeting("öğle", "2026-12-07T13:00", "2026-12-07T14:00"),
        meeting("başladı", "2026-12-07T15:00", "2026-12-07T16:00"),
        meeting("yarın", "2026-12-08T10:00", "2026-12-08T11:00"),
      ],
    },
    now,
  );
  const started = createRecord({
    type: "meeting",
    title: "Başladı",
    sourceDate: "2026-12-07",
    outlookId: "başladı",
  });
  assert.deepEqual(
    todaysOutlookMeetings(feed, [started], now).map((item) => [
      item.id,
      item.phase,
    ]),
    [
      ["sabah", "over"],
      ["şimdi", "now"],
      ["öğle", "later"],
    ],
  );
  assert.equal(outlookMeetingOf(started, feed)?.start, "2026-12-07T15:00");
  assert.equal(outlookMeetingOf({ type: "meeting" }, feed), null);
});

test("only a meeting remembers the Outlook meeting it came from", () => {
  const base = { title: "Haftalık", outlookId: "  G-1|2026-12-07T10:00 " };
  assert.equal(
    createRecord({ ...base, type: "meeting" }).outlookId,
    "G-1|2026-12-07T10:00",
  );
  assert.equal(
    Object.hasOwn(createRecord({ ...base, type: "daily" }), "outlookId"),
    false,
  );
  assert.equal(
    Object.hasOwn(
      createRecord({ ...base, type: "meeting", outlookId: 5 }),
      "outlookId",
    ),
    false,
  );
});

test("the widget is told why it lists no Outlook meeting", () => {
  const today = {
    id: "a",
    title: "A",
    start: "2026-12-07T14:00",
    end: "2026-12-07T15:00",
    date: "2026-12-07",
    location: "",
  };
  const said = (feed) => outlookStatusText(feed, now);
  assert.equal(said({ state: "off", items: [] }), "");
  assert.equal(said({ state: "waiting", items: [] }), "");
  assert.equal(said({ state: "none", items: [] }), "Outlook okunmuyor.");
  assert.equal(said({ state: "closed", items: [] }), "Outlook açık değil.");
  assert.equal(
    said({ state: "new", items: [] }),
    "Yeni Outlook okunamıyor; klasik Outlook gerekir.",
  );
  assert.equal(said({ state: "error", items: [] }), "Outlook okunamadı.");
  assert.equal(
    said({ state: "ok", items: [] }),
    "Bugün Outlook’ta toplantı yok.",
  );
  assert.equal(
    said({ state: "ok", items: [{ ...today, date: "2026-12-08" }] }),
    "Bugün Outlook’ta toplantı yok.",
  );
  assert.equal(said({ state: "ok", items: [today] }), "");
  assert.equal(
    normalizeOutlookFeed(
      { readAt: "2026-12-07T10:30:00", state: "new", items: [] },
      now,
    ).state,
    "new",
  );
});

test("the calendar lists meetings only when asked, Outlook ones with their times", async () => {
  const { calendarEntries } = await import("../src/calendar-model.js");
  const own = createRecord({
    id: "own",
    type: "meeting",
    title: "Bütçe",
    sourceDate: "2026-12-07",
  });
  const closed = createRecord({
    id: "closed",
    type: "meeting",
    title: "Kapanmış",
    sourceDate: "2026-12-07",
    status: "completed",
  });
  const started = createRecord({
    id: "started",
    type: "meeting",
    title: "Haftalık (ODAK)",
    sourceDate: "2026-12-07",
    outlookId: "G-1",
  });
  const work = createRecord({
    id: "work",
    title: "Rapor",
    dueDate: "2026-12-07",
  });
  const outlook = normalizeOutlookFeed(
    {
      readAt: "2026-12-07T10:30:00",
      state: "ok",
      items: [
        meeting("G-2", "2026-12-07T14:00", "2026-12-07T15:00", {
          location: "Teams",
        }),
        meeting("G-1", "2026-12-07T09:00", "2026-12-07T09:30"),
      ],
    },
    now,
  ).items;
  const records = [own, closed, started, work];
  assert.deepEqual(
    calendarEntries(records, { outlook }).map((entry) => entry.kind),
    ["due"],
  );
  const shown = calendarEntries(records, { meetings: true, outlook });
  assert.deepEqual(
    shown.map((entry) => [
      entry.kind,
      entry.record?.id ?? null,
      entry.outlook?.id ?? null,
      entry.time ?? null,
    ]),
    [
      ["meeting", "started", "G-1", "09:00"],
      ["meeting", null, "G-2", "14:00"],
      ["meeting", "own", null, ""],
      ["due", "work", null, null],
    ],
  );
  assert.deepEqual(
    calendarEntries(records, { meetings: true, outlook, query: "teams" }).map(
      (entry) => entry.outlook?.id,
    ),
    ["G-2"],
  );
});

test("the meetings page strip lists today's Outlook meetings in time order", async () => {
  const { outlookStripMeetings } =
    await import("../src/outlook-meetings-panel.js");
  const feed = normalizeOutlookFeed(
    {
      readAt: "2026-12-07T10:30:00",
      state: "ok",
      items: [
        meeting("dün", "2026-12-06T10:00", "2026-12-06T11:00"),
        meeting("şimdi", "2026-12-07T10:00", "2026-12-07T11:00"),
        meeting("sabah", "2026-12-07T09:00", "2026-12-07T10:00"),
        meeting("öğle", "2026-12-07T13:00", "2026-12-07T14:00"),
        meeting("yarın", "2026-12-08T10:00", "2026-12-08T11:00"),
      ],
    },
    now,
  );
  const linked = createRecord({
    type: "meeting",
    title: "Sabah",
    outlookId: "sabah",
  });
  assert.deepEqual(
    outlookStripMeetings(feed, [linked], now).map((entry) => [
      entry.item.id,
      entry.phase,
      Boolean(entry.record),
    ]),
    [
      ["sabah", "over", true],
      ["şimdi", "now", false],
      ["öğle", "later", false],
    ],
  );
});

test("the top bar points to the meeting going on, else the next one today", async () => {
  const { nextOutlookMeeting } = await import("../src/outlook-meetings.js");
  const feed = normalizeOutlookFeed(
    {
      readAt: "2026-12-07T10:30:00",
      state: "ok",
      items: [
        meeting("bitti", "2026-12-07T09:00", "2026-12-07T10:00"),
        meeting("uzun", "2026-12-07T08:00", "2026-12-07T12:00"),
        meeting("süren", "2026-12-07T10:15", "2026-12-07T11:00"),
        meeting("sonra", "2026-12-07T14:00", "2026-12-07T15:00"),
        meeting("yarın", "2026-12-08T09:00", "2026-12-08T10:00"),
      ],
    },
    now,
  );
  const pick = (at) => {
    const next = nextOutlookMeeting(feed, at);
    return next && [next.item.id, next.phase];
  };
  assert.deepEqual(pick(now), ["süren", "now"]);
  assert.deepEqual(pick(new Date(2026, 11, 7, 12, 30)), ["sonra", "later"]);
  assert.equal(pick(new Date(2026, 11, 7, 15, 0)), null);
  assert.equal(nextOutlookMeeting({ state: "closed", items: [] }, now), null);
  // The calendar's day list: over, every one going on, else every one that
  // starts next; one marked "not going" is passed over.
  const { meetingTimeline, readSkippedMeetings, setMeetingSkipped } =
    await import("../src/outlook-meetings.js");
  assert.deepEqual(
    { ...meetingTimeline(feed, now) },
    { bitti: "past", uzun: "now", süren: "now" },
  );
  assert.deepEqual(
    { ...meetingTimeline(feed, new Date(2026, 11, 7, 12, 30)) },
    {
      bitti: "past",
      uzun: "past",
      süren: "past",
      sonra: "next",
    },
  );
  const twin = normalizeOutlookFeed(
    {
      readAt: "2026-12-07T10:30:00",
      state: "ok",
      items: [
        meeting("bir", "2026-12-07T13:00", "2026-12-07T14:00"),
        meeting("iki", "2026-12-07T13:00", "2026-12-07T13:30"),
        meeting("üç", "2026-12-07T15:00", "2026-12-07T16:00"),
      ],
    },
    now,
  );
  assert.deepEqual(
    { ...meetingTimeline(twin, now) },
    { bir: "next", iki: "next" },
  );
  const memory = new Map();
  const storage = {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, String(value)),
  };
  const [bir, iki] = twin.items;
  assert.equal(setMeetingSkipped(storage, bir, true, now), true);
  assert.equal(setMeetingSkipped(storage, iki, true, now), true);
  const skipped = readSkippedMeetings(storage, now);
  assert.deepEqual([...skipped].sort(), ["bir", "iki"]);
  assert.deepEqual(
    { ...meetingTimeline(twin, now, skipped) },
    {
      bir: "skipped",
      iki: "skipped",
      üç: "next",
    },
  );
  setMeetingSkipped(storage, iki, false, now);
  assert.deepEqual([...readSkippedMeetings(storage, now)], ["bir"]);
  // Marks older than two weeks are forgotten.
  assert.equal(readSkippedMeetings(storage, new Date(2026, 11, 30)).size, 0);
  storage.setItem("is-takip-v1-outlook-skipped", "bozuk");
  assert.equal(readSkippedMeetings(storage, now).size, 0);
});

test("a meeting moved in Outlook stays the same ODAK meeting", async () => {
  const { outlookLinker, sameOutlookMeeting } =
    await import("../src/outlook-meetings.js");
  const single = { id: "G-1", date: "2026-12-08" };
  const occurrence = { id: "G-2|2026-12-08", date: "2026-12-08" };
  // Saved by 1.19 with the start time, or now with the key alone.
  assert.equal(sameOutlookMeeting("G-1|2026-12-07T10:00", single), true);
  assert.equal(sameOutlookMeeting("G-1", single), true);
  assert.equal(sameOutlookMeeting("G-2|2026-12-08T09:00", occurrence), true);
  assert.equal(sameOutlookMeeting("G-2|2026-12-09T09:00", occurrence), false);
  assert.equal(sameOutlookMeeting("G-3", single), false);
  assert.equal(sameOutlookMeeting("", single), false);
  const old = createRecord({
    type: "meeting",
    title: "Eski kayıt",
    outlookId: "G-1|2026-12-07T10:00",
  });
  const exact = createRecord({
    type: "meeting",
    title: "Yeni",
    outlookId: "G-1",
  });
  const linked = outlookLinker([old, exact]);
  assert.equal(linked(single), exact);
  assert.equal(outlookLinker([old])(single), old);
  assert.equal(linked({ id: "G-9", date: "2026-12-08" }), null);
});

test("an Outlook file with impossible dates or read in the future is not used", () => {
  const feed = normalizeOutlookFeed(
    {
      readAt: "2026-12-07T10:30:00",
      state: "ok",
      items: [
        meeting("şubat", "2026-02-30T10:00", "2026-02-30T11:00"),
        meeting("iyi", "2026-12-07T10:00", "2026-12-07T11:00"),
      ],
    },
    now,
  );
  assert.deepEqual(
    feed.items.map((item) => item.id),
    ["iyi"],
  );
  assert.equal(
    normalizeOutlookFeed(
      { readAt: "2026-12-07T10:40:00", state: "ok", items: [] },
      now,
    ).state,
    "none",
  );
  assert.equal(
    normalizeOutlookFeed(
      { readAt: "2026-12-07T10:30:30", state: "ok", items: [] },
      now,
    ).state,
    "ok",
  );
});
