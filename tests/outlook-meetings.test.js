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
