/**
 * The meetings page's Outlook part: today's and the next days' Outlook
 * meetings, read by the Windows package (see outlook-meetings.js). A meeting
 * not yet in ODAK opens as a new ODAK meeting from its title, or starts right
 * away from its symbol; one already in ODAK opens that meeting.
 */
import { localDate } from "./model.js";
import { outlookTimeRange } from "./outlook-meetings.js";

export const OUTLOOK_PANEL_DAYS = 7;

const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ],
  );
const dayName = new Intl.DateTimeFormat("tr-TR", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});
const START_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/></svg>';

function addDays(date, amount) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
}

/** "Bugün", "Yarın" or the weekday and date. */
export function outlookDayLabel(date, today) {
  if (date === today) return "Bugün";
  if (date === addDays(today, 1)) return "Yarın";
  return dayName.format(new Date(`${date}T12:00:00Z`));
}

/**
 * The days the panel lists, from today on, each with its meetings and the
 * ODAK meeting each one already is, if any.
 */
export function outlookPanelDays(feed, records, now = new Date()) {
  const today = localDate(now);
  const last = addDays(today, OUTLOOK_PANEL_DAYS - 1);
  const clock = `${today}T${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const byOutlook = new Map(
    (records || [])
      .filter((record) => record?.type === "meeting" && record.outlookId)
      .map((record) => [record.outlookId, record]),
  );
  const days = new Map();
  for (const item of feed?.items || []) {
    if (item.date < today || item.date > last) continue;
    if (!days.has(item.date)) days.set(item.date, []);
    days.get(item.date).push({
      item,
      record: byOutlook.get(item.id) || null,
      phase: item.end <= clock ? "over" : item.start <= clock ? "now" : "later",
    });
  }
  return [...days.entries()]
    .sort(([first], [second]) => first.localeCompare(second))
    .map(([date, meetings]) => ({
      date,
      label: outlookDayLabel(date, today),
      meetings,
    }));
}

const STATUS = {
  none: "Outlook okunmuyor.",
  closed: "Outlook açık değil.",
  new: "Yeni Outlook okunamıyor; klasik Outlook gerekir.",
  error: "Outlook okunamadı.",
};

export function createOutlookMeetingsPanel({
  root,
  getFeed = () => ({ state: "off", items: [] }),
  getRecords = () => [],
  now = () => new Date(),
  onOpen = () => {},
  onStart = () => {},
}) {
  function row({ item, record, phase }, today) {
    const title = record?.title || item.title;
    const meta = [
      phase === "now" && item.date === today
        ? '<b class="outlook-panel-now">Şimdi</b>'
        : "",
      item.location ? `<span>${esc(item.location)}</span>` : "",
      record ? '<span class="outlook-panel-linked">ODAK’ta</span>' : "",
    ]
      .filter(Boolean)
      .join("");
    const open = record
      ? `${title}: toplantıyı aç`
      : `${title}: ODAK’ta toplantı kaydı aç`;
    const canStart = item.date === today && phase !== "over";
    return `<li class="outlook-panel-row${phase === "over" && item.date === today ? " is-over" : ""}" data-outlook-id="${esc(item.id)}"><time class="outlook-panel-time" datetime="${esc(item.start)}">${esc(outlookTimeRange(item))}</time><button type="button" class="outlook-panel-title" data-outlook-action="open" data-outlook-id="${esc(item.id)}" aria-label="${esc(open)}" title="${esc(open)}">${esc(title)}</button><span class="outlook-panel-meta">${meta}</span>${canStart ? `<button type="button" class="row-icon-action outlook-panel-start" data-outlook-action="start" data-outlook-id="${esc(item.id)}" aria-label="${esc(title)}: toplantıyı başlat" title="Toplantıyı başlat">${START_ICON}</button>` : '<span class="outlook-panel-start-space" aria-hidden="true"></span>'}</li>`;
  }

  function render() {
    const feed = getFeed();
    if (!feed || ["off", "waiting"].includes(feed.state)) return "";
    const at = now();
    const today = localDate(at);
    const days =
      feed.state === "ok" ? outlookPanelDays(feed, getRecords(), at) : [];
    const status =
      STATUS[feed.state] ||
      (days.length ? "" : "Önümüzdeki 7 günde Outlook toplantısı yok.");
    const count = days.reduce((sum, day) => sum + day.meetings.length, 0);
    return `<section class="panel outlook-panel" data-outlook-panel aria-labelledby="outlook-panel-title"><header class="outlook-panel-head"><h2 id="outlook-panel-title">Outlook toplantıları</h2>${count ? `<span class="count">${count}</span>` : ""}<span class="outlook-panel-range">Bugün ve sonraki ${OUTLOOK_PANEL_DAYS - 1} gün</span></header>${
      status
        ? `<p class="outlook-panel-status"${feed.message ? ` title="${esc(feed.message)}"` : ""}>${esc(status)}</p>`
        : `<div class="outlook-panel-days">${days
            .map(
              (day) =>
                `<section class="outlook-panel-day${day.date === today ? " is-today" : ""}" aria-label="${esc(day.label)}"><h3>${esc(day.label)}</h3><ul>${day.meetings.map((meeting) => row(meeting, today)).join("")}</ul></section>`,
            )
            .join("")}</div>`
    }</section>`;
  }

  function refresh() {
    const current = root.querySelector("[data-outlook-panel]");
    if (!current) return;
    const focused = root.ownerDocument.activeElement;
    const key = current.contains(focused)
      ? `${focused.dataset.outlookAction}:${focused.dataset.outlookId}`
      : "";
    const days = current.querySelector(".outlook-panel-days");
    const scroll = days?.scrollTop || 0;
    const markup = render();
    if (!markup) {
      current.remove();
      return;
    }
    if (current.outerHTML === markup) return;
    current.outerHTML = markup;
    const next = root.querySelector("[data-outlook-panel]");
    const list = next?.querySelector(".outlook-panel-days");
    if (list && scroll) list.scrollTop = scroll;
    if (key)
      [...(next?.querySelectorAll("[data-outlook-action]") || [])]
        .find(
          (control) =>
            `${control.dataset.outlookAction}:${control.dataset.outlookId}` ===
            key,
        )
        ?.focus({ preventScroll: true });
  }

  function onClick(event) {
    const control = event.target.closest?.("[data-outlook-action]");
    if (!control || !root.contains(control)) return;
    event.preventDefault();
    const id = control.dataset.outlookId;
    if (control.dataset.outlookAction === "start") onStart(id, control);
    else onOpen(id, control);
  }

  root.addEventListener("click", onClick);
  return {
    render,
    refresh,
    destroy() {
      root.removeEventListener("click", onClick);
    },
  };
}
