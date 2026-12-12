import { matchesDashboardQuery } from "./dashboard-model.js";
import { makePlanningPeriod } from "./planning-periods.js";
import { outlookLinker } from "./outlook-meetings.js";

const CLOSED = new Set(["completed", "cancelled", "transferred"]);
const PRIORITY = { urgent: 0, high: 1, normal: 2, low: 3 };
const DUE_TYPES = new Set(["daily", "weekly", "monthly"]);

function calendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new Error("Geçerli bir takvim tarihi seçin.");
  makePlanningPeriod("monthly", value);
  const [year, month, day] = value.split("-").map(Number);
  const result = new Date(0);
  result.setUTCHours(12, 0, 0, 0);
  result.setUTCFullYear(year, month - 1, day);
  return result;
}

function validDate(value) {
  try {
    calendarDate(value);
    return value;
  } catch {
    return null;
  }
}

function dateKey(value) {
  const year = value.getUTCFullYear();
  if (year < 1 || year > 9999) return null;
  return `${String(year).padStart(4, "0")}-${String(value.getUTCMonth() + 1).padStart(2, "0")}-${String(value.getUTCDate()).padStart(2, "0")}`;
}

function daysFrom(start, count) {
  return Array.from({ length: count }, (_, index) => {
    const day = new Date(start);
    day.setUTCDate(day.getUTCDate() + index);
    return dateKey(day);
  });
}

const KIND_ORDER = { meeting: 0, due: 1, followup: 2 };
const folded = (value) =>
  String(value || "")
    .normalize("NFC")
    .toLocaleLowerCase("tr-TR");

/**
 * Meetings on the calendar: open ODAK meetings on their date, and Outlook
 * meetings (see outlook-meetings.js) with their times. An Outlook meeting
 * started in ODAK shows once, as that record with the Outlook time.
 */
function meetingEntries(records, outlook, query) {
  const linked = outlookLinker(records);
  const shown = new Set();
  const words = folded(query).trim();
  const fromOutlook = (Array.isArray(outlook) ? outlook : []).flatMap(
    (item) => {
      const date = validDate(item?.date);
      if (!date) return [];
      const record = linked(item);
      if (record) shown.add(record.id);
      // Found by the record's words or by what Outlook says (title, place).
      const matches =
        !words ||
        folded(item.title).includes(words) ||
        folded(item.location).includes(words) ||
        Boolean(record && matchesDashboardQuery(record, query));
      return matches
        ? [
            {
              record,
              outlook: item,
              date,
              kind: "meeting",
              time: item.start.slice(11),
            },
          ]
        : [];
    },
  );
  const own = records
    .filter(
      (record) =>
        record.type === "meeting" &&
        !shown.has(record.id) &&
        !CLOSED.has(record.status) &&
        matchesDashboardQuery(record, query),
    )
    .flatMap((record) => {
      const date = validDate(record.sourceDate);
      return date
        ? [{ record, outlook: null, date, kind: "meeting", time: "" }]
        : [];
    });
  return [...fromOutlook, ...own];
}

const entryTitle = (entry) => entry.record?.title ?? entry.outlook?.title ?? "";

/**
 * The calendar uses saved deadlines and follow-up plans, never inferred dates;
 * with `meetings`, also meetings (ODAK's and, given `outlook`, Outlook's).
 */
export function calendarEntries(
  records,
  { query = "", meetings = false, outlook = [] } = {},
) {
  if (!Array.isArray(records))
    throw new TypeError("Takvim için kayıt listesi gereklidir.");
  return records
    .filter(
      (record) =>
        !CLOSED.has(record.status) && matchesDashboardQuery(record, query),
    )
    .flatMap((record) => {
      if (record.type === "waiting") {
        const date = validDate(record.nextFollowUpDate);
        return date ? [{ record, date, kind: "followup" }] : [];
      }
      if (!DUE_TYPES.has(record.type)) return [];
      const date = validDate(record.dueDate);
      return date ? [{ record, date, kind: "due" }] : [];
    })
    .concat(meetings ? meetingEntries(records, outlook, query) : [])
    .sort(
      (first, second) =>
        first.date.localeCompare(second.date) ||
        KIND_ORDER[first.kind] - KIND_ORDER[second.kind] ||
        // Timed meetings by their time; untimed ones after them.
        (first.kind === "meeting"
          ? Number(!first.time) - Number(!second.time) ||
            first.time.localeCompare(second.time)
          : 0) ||
        (PRIORITY[first.record?.priority] ?? 2) -
          (PRIORITY[second.record?.priority] ?? 2) ||
        entryTitle(first).localeCompare(entryTitle(second), "tr-TR") ||
        String(first.record?.id ?? first.outlook?.id).localeCompare(
          String(second.record?.id ?? second.outlook?.id),
        ),
    );
}

/** Monday-first month grids include adjacent dates to fill complete weeks. */
export function buildCalendarMonth(date) {
  calendarDate(date);
  const period = makePlanningPeriod("monthly", date);
  const first = calendarDate(period.start);
  const offset = (first.getUTCDay() + 6) % 7;
  const count =
    Math.ceil((offset + calendarDate(period.end).getUTCDate()) / 7) * 7;
  first.setUTCDate(first.getUTCDate() - offset);
  return { period, days: daysFrom(first, count) };
}

/** Week calculations use local calendar keys with UTC arithmetic across DST. */
export function buildCalendarWeek(date) {
  const first = calendarDate(date);
  const period = makePlanningPeriod("weekly", date);
  first.setUTCDate(first.getUTCDate() - ((first.getUTCDay() + 6) % 7));
  return { period, days: daysFrom(first, 7) };
}
