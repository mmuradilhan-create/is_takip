/**
 * A meeting's minutes as items: decisions (ticked when done) and notes
 * (plain lines). The legacy `decision` text stays in step with the decision
 * items, so search, export and older views keep working.
 */

export const MAX_MEETING_ITEMS = 300;
export const MAX_MEETING_ITEM_LENGTH = 2000;
const KINDS = new Set(["decision", "note"]);
const CLOSED = new Set(["completed", "cancelled", "transferred"]);
const ISO =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

function newId() {
  return (
    globalThis.crypto?.randomUUID?.() ||
    `item-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}

function stamp(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime()))
    return value.toISOString();
  if (typeof value === "string" && ISO.test(value)) return value;
  return new Date().toISOString();
}

function itemText(value) {
  const text = String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!text) throw new Error("Madde boş bırakılamaz.");
  if (text.length > MAX_MEETING_ITEM_LENGTH)
    throw new Error(
      `Bir madde en fazla ${MAX_MEETING_ITEM_LENGTH} karakter olabilir.`,
    );
  return text;
}

/** Saved items, checked; unknown fields are dropped. */
export function normalizeMeetingItems(value) {
  if (value == null) return [];
  if (!Array.isArray(value))
    throw new Error("Toplantı maddeleri bir liste olmalıdır.");
  if (value.length > MAX_MEETING_ITEMS)
    throw new Error(
      `Bir toplantıda en fazla ${MAX_MEETING_ITEMS} madde tutulabilir.`,
    );
  const seen = new Set();
  return value.map((input) => {
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new Error("Toplantı maddesi geçersiz.");
    const id = String(input.id ?? "").trim();
    if (!id || seen.has(id))
      throw new Error("Toplantı maddesinin kimliği geçersiz.");
    seen.add(id);
    const kind = KINDS.has(input.kind) ? input.kind : "decision";
    const item = { id, kind, text: itemText(input.text) };
    if (kind === "decision") {
      item.done = input.done === true;
      if (
        item.done &&
        typeof input.doneAt === "string" &&
        ISO.test(input.doneAt)
      )
        item.doneAt = input.doneAt;
    }
    if (typeof input.targetId === "string" && input.targetId.trim())
      item.targetId = input.targetId.trim();
    // A decision taken on to the next meeting of its series, and the copy
    // there, remember each other (also while turned into a note).
    for (const key of ["carriedTo", "carriedFrom"])
      if (typeof input[key] === "string" && input[key].trim())
        item[key] = input[key].trim().slice(0, 400);
    return item;
  });
}

const PREFIX = /^\s*(?:\[([ xX✓])\]\s*|\d{1,3}\s*[).:-]\s*|[-–•*·]\s+)/;

/**
 * Turn decision text into decision items: each line is an item; numbering,
 * bullets and "[x]" marks are removed, "[x]" ticks it. One paragraph stays
 * one item.
 */
export function itemsFromDecisionText(text, makeId = newId) {
  return String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      const match = line.match(PREFIX);
      const done = Boolean(match?.[1] && match[1] !== " ");
      const clean = (match ? line.slice(match[0].length) : line).trim();
      return clean ? { clean, done } : null;
    })
    .filter(Boolean)
    .map(({ clean, done }) => ({
      id: makeId(),
      kind: "decision",
      text: clean.slice(0, MAX_MEETING_ITEM_LENGTH),
      done,
    }));
}

export function decisionTextFromItems(items) {
  return items
    .filter((item) => item.kind === "decision")
    .map((item) => item.text)
    .join("\n");
}

/**
 * A meeting's items. A meeting saved before items reads its decision text as
 * items that follow the meeting: ticked once the meeting is closed.
 */
export function meetingItemsOf(record) {
  if (record?.type !== "meeting") return [];
  if (Array.isArray(record.meetingItems))
    return normalizeMeetingItems(record.meetingItems);
  const closed = CLOSED.has(record.status);
  let counter = 0;
  return itemsFromDecisionText(
    record.decision,
    () => `${record.id}:decision:${counter++}`,
  ).map((item) => ({ ...item, done: closed || item.done }));
}

/** Only decisions kept as items hold a meeting open. */
export function openDecisions(record, records = []) {
  if (record?.type !== "meeting" || !Array.isArray(record.meetingItems))
    return [];
  return meetingItemsOf(record).filter(
    (item) => item.kind === "decision" && !decisionDone(item, records),
  );
}

/**
 * A decision counts as done when ticked, or when the work or follow-up made
 * from it is closed.
 */
export function decisionDone(item, records = []) {
  if (item.kind !== "decision") return false;
  if (item.done) return true;
  // Taken on by a later meeting: done while that meeting is still there.
  if (item.carriedTo) {
    const known = records instanceof Map ? records.size : records?.length;
    if (!known) return true;
    const taker = (meetingId) =>
      records instanceof Map
        ? records.get(meetingId)
        : records.find((record) => record.id === meetingId);
    if (taker(item.carriedTo)) return true;
  }
  if (!item.targetId) return false;
  const target =
    records instanceof Map
      ? records.get(item.targetId)
      : records.find((record) => record.id === item.targetId);
  return Boolean(target && CLOSED.has(target.status));
}

export function decisionProgress(record, records = []) {
  const decisions = meetingItemsOf(record).filter(
    (item) => item.kind === "decision",
  );
  return {
    total: decisions.length,
    done: decisions.filter((item) => decisionDone(item, records)).length,
  };
}

function withItems(record, items, now) {
  return {
    ...record,
    meetingItems: items,
    decision: decisionTextFromItems(items),
    updatedAt: stamp(now),
  };
}

function requireMeeting(record) {
  if (record?.type !== "meeting")
    throw new Error("Maddeler yalnızca toplantı kayıtlarında tutulur.");
  return meetingItemsOf(record);
}

function requireItem(items, id) {
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) throw new Error("Bu madde artık bulunamıyor.");
  return index;
}

export function addMeetingItem(
  record,
  { kind = "decision", text, id = newId() } = {},
  { now = new Date() } = {},
) {
  const items = requireMeeting(record);
  if (items.length >= MAX_MEETING_ITEMS)
    throw new Error(
      `Bir toplantıda en fazla ${MAX_MEETING_ITEMS} madde tutulabilir.`,
    );
  const item = {
    id,
    kind: KINDS.has(kind) ? kind : "decision",
    text: itemText(text),
  };
  if (item.kind === "decision") item.done = false;
  return withItems(record, normalizeMeetingItems([...items, item]), now);
}

export function toggleMeetingItem(record, id, { now = new Date() } = {}) {
  const items = requireMeeting(record);
  const index = requireItem(items, id);
  const item = items[index];
  if (item.kind !== "decision") throw new Error("Notlar tiklenmez.");
  const done = !item.done;
  const next = { ...item, done };
  if (done) next.doneAt = stamp(now);
  else delete next.doneAt;
  return withItems(
    record,
    items.map((entry, at) => (at === index ? next : entry)),
    now,
  );
}

export function editMeetingItem(record, id, text, { now = new Date() } = {}) {
  const items = requireMeeting(record);
  const index = requireItem(items, id);
  const clean = itemText(text);
  if (items[index].text === clean) return record;
  return withItems(
    record,
    items.map((entry, at) =>
      at === index ? { ...entry, text: clean } : entry,
    ),
    now,
  );
}

export function setMeetingItemKind(
  record,
  id,
  kind,
  { now = new Date() } = {},
) {
  const items = requireMeeting(record);
  const index = requireItem(items, id);
  if (!KINDS.has(kind)) throw new Error("Madde türü geçersiz.");
  const item = items[index];
  if (item.kind === kind) return record;
  const next = { id: item.id, kind, text: item.text };
  if (kind === "decision") next.done = false;
  if (item.targetId) next.targetId = item.targetId;
  // Where it was carried from and to stays: turning it into a note and back
  // never offers it again to the next meeting.
  if (item.carriedTo) next.carriedTo = item.carriedTo;
  if (item.carriedFrom) next.carriedFrom = item.carriedFrom;
  return withItems(
    record,
    items.map((entry, at) => (at === index ? next : entry)),
    now,
  );
}

export function removeMeetingItem(record, id, { now = new Date() } = {}) {
  const items = requireMeeting(record);
  const index = requireItem(items, id);
  return withItems(
    record,
    items.filter((_, at) => at !== index),
    now,
  );
}

/** Remember the work or follow-up made from a decision. */
export function linkMeetingItem(
  record,
  id,
  targetId,
  { now = new Date() } = {},
) {
  const items = requireMeeting(record);
  const index = requireItem(items, id);
  return withItems(
    record,
    items.map((entry, at) =>
      at === index ? { ...entry, targetId: String(targetId) } : entry,
    ),
    now,
  );
}

/** A decision's words without numbering, bullets or ticks around them. */
function plainDecision(text) {
  return String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      const match = line.match(PREFIX);
      return (match ? line.slice(match[0].length) : line).trim();
    })
    .filter(Boolean)
    .join("\n");
}

/**
 * The record form edits decisions as text: lines that kept their text keep
 * their tick and their linked work; notes stay as they were. Numbering and
 * bullets do not count, and a decision written over several lines is found
 * again as one.
 */
export function itemsWithDecisionText(record, text, makeId = newId) {
  const items = meetingItemsOf(record);
  const previous = items.filter((item) => item.kind === "decision");
  const used = new Set();
  const take = (plain) => {
    const match = previous.find(
      (old) => !used.has(old.id) && plainDecision(old.text) === plain,
    );
    if (match) used.add(match.id);
    return match;
  };
  const lines = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const decisions = [];
  for (let at = 0; at < lines.length; ) {
    // An earlier decision of several lines, written out as it was.
    const several = previous.find((old) => {
      if (used.has(old.id)) return false;
      const height = String(old.text).split("\n").length;
      return (
        height > 1 &&
        plainDecision(lines.slice(at, at + height).join("\n")) ===
          plainDecision(old.text)
      );
    });
    if (several) {
      used.add(several.id);
      decisions.push({ ...several });
      at += String(several.text).split("\n").length;
      continue;
    }
    const [item] = itemsFromDecisionText(lines[at], makeId);
    at += 1;
    if (!item) continue;
    const match = take(plainDecision(item.text));
    decisions.push(match ? { ...match } : item);
  }
  // A carried decision whose text was only corrected keeps where it was
  // carried, when the lines left over pair up one to one.
  const leftOld = previous.filter(
    (old) => !used.has(old.id) && (old.carriedTo || old.carriedFrom),
  );
  const fresh = decisions.filter(
    (item) => !previous.some((old) => old.id === item.id),
  );
  const unusedCount = previous.filter((old) => !used.has(old.id)).length;
  if (leftOld.length && unusedCount === fresh.length)
    previous
      .filter((old) => !used.has(old.id))
      .forEach((old, index) => {
        if (old.carriedTo) fresh[index].carriedTo = old.carriedTo;
        if (old.carriedFrom) fresh[index].carriedFrom = old.carriedFrom;
      });
  const notes = items.filter((item) => item.kind === "note");
  return normalizeMeetingItems([...decisions, ...notes]);
}

/**
 * Meetings of one series: the same Outlook series (its key, without the
 * day), or else the same name.
 */
export function meetingSeriesKey(record) {
  if (record?.type !== "meeting") return "";
  if (record.outlookId) return `outlook:${record.outlookId.split("|")[0]}`;
  const name = meetingName(record);
  return name ? `name:${name}` : "";
}

const meetingName = (record) =>
  String(record?.title || "")
    .trim()
    .toLocaleLowerCase("tr-TR")
    .replace(/\s+/g, " ");

/**
 * Two meetings of one series: two Outlook meetings by their Outlook series,
 * otherwise (one or both made by hand) by the same name.
 */
export function sameMeetingSeries(a, b) {
  if (a?.type !== "meeting" || b?.type !== "meeting") return false;
  if (a.outlookId && b.outlookId)
    return meetingSeriesKey(a) === meetingSeriesKey(b);
  const name = meetingName(a);
  return Boolean(name) && name === meetingName(b);
}

const NAME_SERIES_DAYS = 45;

const meetingWhen = (record) =>
  `${record.sourceDate || String(record.createdAt || "").slice(0, 10)}|${record.createdAt || ""}`;

/**
 * The meeting of the same series held before this one, and its decisions
 * still open (not done, not made into a closed work, not taken on yet).
 */
export function carryOver(meeting, records = []) {
  if (!meetingSeriesKey(meeting)) return { previous: null, items: [] };
  const when = meetingWhen(meeting);
  // Found by name only, a meeting is the same series when it was held in the
  // last weeks: two unrelated meetings both called "Toplantı" months apart
  // are not.
  const day = (record) => Date.parse(meetingWhen(record).slice(0, 10));
  const recent = (record) =>
    (meeting.outlookId && record.outlookId) ||
    !(day(meeting) - day(record) > NAME_SERIES_DAYS * 86400000);
  const previous = records
    .filter(
      (record) =>
        record.id !== meeting.id &&
        sameMeetingSeries(meeting, record) &&
        meetingWhen(record) < when &&
        recent(record),
    )
    .sort((a, b) => meetingWhen(b).localeCompare(meetingWhen(a)))[0];
  if (!previous) return { previous: null, items: [] };
  return { previous, items: openDecisions(previous, records) };
}

/**
 * Takes the previous meeting's open decisions (by id) into this meeting:
 * each comes as a decision here, with its work if it had one, and counts as
 * taken on in the previous meeting.
 */
export function carryDecisions(
  records,
  meetingId,
  previousId,
  itemIds,
  { now = new Date() } = {},
) {
  const meeting = records.find((record) => record.id === meetingId);
  const previous = records.find((record) => record.id === previousId);
  if (meeting?.type !== "meeting" || previous?.type !== "meeting")
    throw new Error("Toplantı artık bulunamıyor.");
  const wanted = new Set(itemIds);
  const taken = openDecisions(previous, records).filter((item) =>
    wanted.has(item.id),
  );
  if (!taken.length) return records;
  const at = stamp(now);
  const copies = taken.map((item) => ({
    id: newId(),
    kind: "decision",
    text: item.text,
    done: false,
    ...(item.targetId ? { targetId: item.targetId } : {}),
    carriedFrom: `${previous.id}:${item.id}`,
  }));
  const takenIds = new Set(taken.map((item) => item.id));
  return records.map((record) => {
    if (record.id === meeting.id)
      return withItems(record, [...meetingItemsOf(record), ...copies], at);
    if (record.id === previous.id)
      return withItems(
        record,
        meetingItemsOf(record).map((item) =>
          takenIds.has(item.id) ? { ...item, carriedTo: meeting.id } : item,
        ),
        at,
      );
    return record;
  });
}

/** Meetings in progress: at most one is live at a time. */
/** A meeting left running is over by the next day or after this long. */
export const MAX_LIVE_HOURS = 8;

function localDay(date) {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/**
 * Whether a meeting is going on now. One started on an earlier day, or more
 * than MAX_LIVE_HOURS ago, was forgotten and counts as ended.
 */
export function isLive(record, now = new Date()) {
  if (record?.type !== "meeting" || typeof record.liveSince !== "string")
    return false;
  const since = new Date(record.liveSince);
  if (Number.isNaN(since.getTime())) return false;
  return (
    localDay(since) === localDay(now) &&
    now.getTime() - since.getTime() < MAX_LIVE_HOURS * 3600000
  );
}

export function liveMeeting(records, now = new Date()) {
  return records.find((record) => isLive(record, now)) || null;
}

/** "12 dk", "1 sa 5 dk" since a meeting went live. */
export function liveDuration(since, now = new Date()) {
  const minutes = Math.max(
    0,
    Math.floor((now.getTime() - new Date(since).getTime()) / 60000),
  );
  if (minutes < 60) return `${minutes} dk`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} sa${rest ? ` ${rest} dk` : ""}`;
}
