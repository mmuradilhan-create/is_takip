/**
 * Meetings read from the classic Outlook on this PC. The Windows package's
 * reader writes them beside TAKIP.html as ODAK-Outlook.js; the page loads
 * that file now and then. ODAK only shows them: an Outlook meeting becomes a
 * record only when it is started here, and it then remembers its Outlook id.
 */
import { localDate } from "./model.js";

export const OUTLOOK_FEED_FILE = "ODAK-Outlook.js";
/** A file not rewritten for this long is left over from an earlier day. */
export const OUTLOOK_STALE_MINUTES = 10;
const MAX_ITEMS = 1000;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

const text = (value, limit) =>
  typeof value === "string" ? value.trim().slice(0, limit) : "";

const localTime = (value) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

/** A date and time that exists as written (no 30 February rolled over). */
const realStamp = (value) => {
  const parsed = localTime(value);
  return Boolean(parsed) && localDate(parsed) === value.slice(0, 10);
};

const clockOf = (now) =>
  `${localDate(now)}T${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

/**
 * Outlook ids are "key" for a single meeting, so it keeps its id when moved,
 * and "key|date" for one occurrence of a series. Records saved by 1.19 hold
 * "key|dateTtime"; they still match on the key and the day.
 */
function outlookParts(id) {
  const value = String(id || "");
  const bar = value.indexOf("|");
  return bar < 0
    ? [value, ""]
    : [value.slice(0, bar), value.slice(bar + 1, bar + 11)];
}

export function sameOutlookMeeting(storedId, item) {
  if (!storedId || !item?.id) return false;
  if (storedId === item.id) return true;
  const [key, day] = outlookParts(storedId);
  const [itemKey, itemDay] = outlookParts(item.id);
  return (
    Boolean(key) && key === itemKey && (!itemDay || !day || day === itemDay)
  );
}

/** Finds, for an Outlook meeting, the ODAK meeting started from it. */
export function outlookLinker(records) {
  const byKey = new Map();
  for (const record of records || []) {
    if (record?.type !== "meeting" || !record.outlookId) continue;
    const [key] = outlookParts(record.outlookId);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(record);
  }
  return (item) => {
    const candidates = byKey.get(outlookParts(item?.id)[0]) || [];
    return (
      candidates.find((record) => record.outlookId === item.id) ||
      candidates.find((record) => sameOutlookMeeting(record.outlookId, item)) ||
      null
    );
  };
}

/** What the page may use of a feed: a state and well-formed meetings. */
export function normalizeOutlookFeed(raw, now = new Date()) {
  if (!raw || typeof raw !== "object") return { state: "none", items: [] };
  const readAt = localTime(String(raw.readAt || ""));
  const age = readAt ? now.getTime() - readAt.getTime() : NaN;
  // Too old, or "read" more than a minute from now (a clock change): stale.
  if (!(age <= OUTLOOK_STALE_MINUTES * 60000 && age >= -60000))
    return { state: "none", items: [] };
  const state = ["ok", "closed", "new", "error"].includes(raw.state)
    ? raw.state
    : "none";
  if (state === "error")
    return { state, items: [], message: text(raw.message, 300) };
  if (state !== "ok") return { state, items: [] };
  const seen = new Set();
  const items = [];
  for (const entry of Array.isArray(raw.items) ? raw.items : []) {
    if (items.length >= MAX_ITEMS) break;
    const id = text(entry?.id, 300);
    const title = text(entry?.title, 300);
    const start = text(entry?.start, 16);
    const end = text(entry?.end, 16);
    if (!id || !title || seen.has(id)) continue;
    if (!STAMP.test(start) || !STAMP.test(end) || end <= start) continue;
    if (!realStamp(start) || !realStamp(end)) continue;
    seen.add(id);
    items.push({
      id,
      title,
      start,
      end,
      date: start.slice(0, 10),
      location: text(entry?.location, 200),
    });
  }
  items.sort((a, b) => a.start.localeCompare(b.start));
  return { state, items };
}

/** "10:00–11:00" */
export function outlookTimeRange(item) {
  return `${item.start.slice(11)}–${item.end.slice(11)}`;
}

/**
 * Today's Outlook meetings not yet started in ODAK, each with where it stands
 * now: over, going on, or still to come.
 */
export function todaysOutlookMeetings(
  feed,
  records,
  now = new Date(),
  skipped = new Set(),
) {
  const today = localDate(now);
  const linked = outlookLinker(records);
  const clock = clockOf(now);
  return (feed?.items || [])
    .filter((item) => item.date === today && !linked(item))
    .map((item) => ({
      ...item,
      phase: item.end <= clock ? "over" : item.start <= clock ? "now" : "later",
      skipped: skipped.has(item.id),
    }));
}

/**
 * What the widget says about Outlook when it lists none of today's meetings:
 * nothing outside the Windows package or while still looking.
 */
export function outlookStatusText(feed, now = new Date()) {
  const today = localDate(now);
  switch (feed?.state) {
    case "none":
      return "Outlook okunmuyor.";
    case "closed":
      return "Outlook açık değil.";
    case "new":
      return "Yeni Outlook okunamıyor; klasik Outlook gerekir.";
    case "error":
      return "Outlook okunamadı.";
    case "ok":
      return feed.items.some((item) => item.date === today)
        ? ""
        : "Bugün Outlook’ta toplantı yok.";
    default:
      return "";
  }
}

/** Where the Outlook meetings the user will not go to are kept, by id. */
export const OUTLOOK_SKIPPED_KEY = "is-takip-v1-outlook-skipped";
const SKIP_KEEP_DAYS = 14;

function readSkipMap(storage) {
  try {
    const parsed = JSON.parse(storage?.getItem(OUTLOOK_SKIPPED_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

function skipFrom(now) {
  const oldest = new Date(now);
  oldest.setDate(oldest.getDate() - SKIP_KEEP_DAYS);
  return localDate(oldest);
}

/** The ids of the Outlook meetings marked "not going", of the last days. */
export function readSkippedMeetings(storage, now = new Date()) {
  const from = skipFrom(now);
  return new Set(
    Object.entries(readSkipMap(storage))
      .filter(([, date]) => typeof date === "string" && date >= from)
      .map(([id]) => id),
  );
}

/** Marks an Outlook meeting "not going", or takes the mark back. */
export function setMeetingSkipped(storage, item, skipped, now = new Date()) {
  if (!item?.id) return false;
  const from = skipFrom(now);
  const map = Object.fromEntries(
    Object.entries(readSkipMap(storage)).filter(
      ([id, date]) =>
        typeof date === "string" && date >= from && id !== item.id,
    ),
  );
  if (skipped) map[item.id] = item.date || localDate(now);
  try {
    storage.setItem(OUTLOOK_SKIPPED_KEY, JSON.stringify(map));
    return true;
  } catch {
    return false;
  }
}

/**
 * Today's meeting going on now (the one that started last), else the next
 * one still to come today; meetings marked "not going" are passed over.
 */
export function nextOutlookMeeting(
  feed,
  now = new Date(),
  skipped = new Set(),
) {
  const today = localDate(now);
  const clock = clockOf(now);
  const ahead = (feed?.items || []).filter(
    (item) => item.date === today && item.end > clock && !skipped.has(item.id),
  );
  const going = ahead.filter((item) => item.start <= clock);
  if (going.length) return { item: going[going.length - 1], phase: "now" };
  return ahead.length ? { item: ahead[0], phase: "later" } : null;
}

/**
 * Today's Outlook meetings by id: "past" once over, "skipped" when marked
 * "not going", "now" for every one going on, else "next" for every one that
 * starts next.
 */
export function meetingTimeline(feed, now = new Date(), skipped = new Set()) {
  const today = localDate(now);
  const clock = clockOf(now);
  const timeline = {};
  const coming = [];
  for (const item of feed?.items || []) {
    if (item.date !== today) continue;
    if (skipped.has(item.id)) timeline[item.id] = "skipped";
    else if (item.end <= clock) timeline[item.id] = "past";
    else coming.push(item);
  }
  const going = coming.filter((item) => item.start <= clock);
  if (going.length) for (const item of going) timeline[item.id] = "now";
  else if (coming.length) {
    const first = coming.reduce(
      (soonest, item) => (item.start < soonest ? item.start : soonest),
      coming[0].start,
    );
    for (const item of coming)
      if (item.start === first) timeline[item.id] = "next";
  }
  return timeline;
}

/** The Outlook meeting a record was started from, when it is in the feed. */
export function outlookMeetingOf(record, feed) {
  if (!record?.outlookId) return null;
  const items = feed?.items || [];
  return (
    items.find((item) => item.id === record.outlookId) ||
    items.find((item) => sameOutlookMeeting(record.outlookId, item)) ||
    null
  );
}

/**
 * Loads ODAK-Outlook.js now, every minute and whenever the window comes back
 * into view. Only the Windows package (file://) has the reader; elsewhere
 * nothing is loaded unless asked for (?outlook, used by the tests).
 */
export function watchOutlookFeed({
  onChange,
  win = window,
  intervalMs = 60000,
} = {}) {
  const enabled =
    win.location.protocol === "file:" ||
    new URLSearchParams(win.location.search).has("outlook");
  if (!enabled) return { feed: () => ({ state: "off", items: [] }), stop() {} };
  // Only the Windows package (its window helper starts the reader) can say
  // anything about Outlook; elsewhere a missing file means nothing.
  const params = new URLSearchParams(win.location.search);
  const reader =
    params.get("windowSizing") === "native" ||
    params.has("outlook") ||
    /Windows/i.test(win.navigator?.userAgent || "");
  // Until the file is first looked for, nothing is said about Outlook.
  let current = { state: "waiting", items: [] };
  let loading = null;
  const settle = () => {
    const raw = win.ODAK_OUTLOOK;
    try {
      delete win.ODAK_OUTLOOK;
    } catch {
      win.ODAK_OUTLOOK = undefined;
    }
    current = normalizeOutlookFeed(raw, new Date());
    if (current.state === "none" && !reader)
      current = { state: "off", items: [] };
    // Called after every load: what is "now" changes with the clock too.
    onChange?.(current);
  };
  const load = () => {
    if (loading) return;
    const script = win.document.createElement("script");
    script.src = `${OUTLOOK_FEED_FILE}?t=${Date.now()}`;
    script.charset = "utf-8";
    script.async = true;
    loading = script;
    const done = () => {
      if (loading !== script) return;
      win.clearTimeout(giveUp);
      script.remove();
      loading = null;
      settle();
    };
    // A file that never answers must not stop later reads.
    const giveUp = win.setTimeout(done, 15000);
    script.addEventListener("load", done);
    script.addEventListener("error", done);
    win.document.head.append(script);
  };
  const onVisible = () => {
    if (win.document.visibilityState === "visible") load();
  };
  load();
  const timer = win.setInterval(load, intervalMs);
  win.document.addEventListener("visibilitychange", onVisible);
  win.addEventListener("focus", load);
  return {
    feed: () => current,
    stop() {
      win.clearInterval(timer);
      win.document.removeEventListener("visibilitychange", onVisible);
      win.removeEventListener("focus", load);
    },
  };
}
