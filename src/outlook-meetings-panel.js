/**
 * The meetings page's Outlook strip: today's Outlook meetings, read by the
 * Windows package (see outlook-meetings.js), in the quiet bar the overview
 * uses for "Planını netleştir". A meeting opens in ODAK from its chip (a new
 * ODAK meeting the first time); one not over yet also starts from its symbol.
 * The coming days are on the calendar.
 */
import { localDate } from "./model.js";
import {
  outlookLinker,
  outlookStatusText,
  outlookTimeRange,
} from "./outlook-meetings.js";

const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ],
  );
const START_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/></svg>';
const ARROW_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>';

/**
 * Today's Outlook meetings in time order, each with where it stands now and
 * the ODAK meeting it already is, if any.
 */
export function outlookStripMeetings(
  feed,
  records,
  now = new Date(),
  skipped = new Set(),
) {
  const today = localDate(now);
  const clock = `${today}T${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const linked = outlookLinker(records);
  return (feed?.items || [])
    .filter((item) => item.date === today)
    .map((item) => {
      const record = linked(item);
      return {
        item,
        record,
        phase:
          item.end <= clock ? "over" : item.start <= clock ? "now" : "later",
        // Only one not started in ODAK can be marked "not going".
        skipped: !record && skipped.has(item.id),
      };
    });
}

export function createOutlookMeetingsPanel({
  root,
  getFeed = () => ({ state: "off", items: [] }),
  getRecords = () => [],
  getSkipped = () => new Set(),
  now = () => new Date(),
  onOpen = () => {},
  onStart = () => {},
}) {
  function chip({ item, record, phase, skipped }) {
    const title = record?.title || item.title;
    const detail = `${outlookTimeRange(item)}${item.location ? ` · ${item.location}` : ""}`;
    const open = record
      ? `${title} (${detail}): toplantıyı aç`
      : `${title} (${detail})${skipped ? ", girmeyeceğim" : ""}: Outlook toplantısını aç`;
    const shown = skipped ? "skipped" : phase;
    return `<span class="outlook-chip${shown === "over" ? " is-over" : ""}${shown === "now" ? " is-now" : ""}${skipped ? " is-skipped" : ""}" data-outlook-id="${esc(item.id)}"><button type="button" class="planning-prompt outlook-chip-open" data-outlook-action="open" data-outlook-id="${esc(item.id)}" aria-label="${esc(open)}" title="${esc(open)}"><time datetime="${esc(item.start)}">${esc(item.start.slice(11))}</time><span class="outlook-chip-title">${esc(title)}</span>${shown === "now" ? '<b class="outlook-chip-now">Şimdi</b>' : ""}${record ? '<span class="planning-prompt-count">ODAK’ta</span>' : ""}</button>${shown === "over" || shown === "skipped" ? "" : `<button type="button" class="planning-prompt outlook-chip-start" data-outlook-action="start" data-outlook-id="${esc(item.id)}" aria-label="${esc(title)}: toplantıyı başlat" title="Toplantıyı başlat">${START_ICON}</button>`}</span>`;
  }

  // What was drawn last: the page writes markup back differently (SVG,
  // quotes), so it is compared with this, not with the page.
  let drawn = "";

  function render() {
    drawn = markup();
    return drawn;
  }

  function markup() {
    const feed = getFeed();
    if (!feed || ["off", "waiting"].includes(feed.state)) return "";
    const at = now();
    const meetings =
      feed.state === "ok"
        ? outlookStripMeetings(feed, getRecords(), at, getSkipped())
        : [];
    const status = meetings.length ? "" : outlookStatusText(feed, at);
    // The list's top row, like the period row of the plan pages.
    return `<div class="planning-periodbar outlook-strip" data-outlook-panel role="group" aria-label="Bugün Outlook’ta"><div class="outlook-strip-main"><h2>Bugün Outlook’ta</h2><div class="planning-prompt-actions">${
      status
        ? `<span class="outlook-strip-status"${feed.message || feed.state === "none" ? ` title="${esc(feed.message || "Outlook yalnız ODAK, ODAK.cmd ya da ODAK-Widget.cmd ile açılınca okunur.")}"` : ""}>${esc(status.replace(/^Bugün Outlook’ta toplantı yok\.$/, "Toplantı yok."))}</span>`
        : meetings.map(chip).join("")
    }</div></div><button type="button" class="planning-prompt outlook-strip-calendar" data-action="open-calendar" aria-label="Takvimi aç" title="Sonraki günler takvimde">Takvim${ARROW_ICON}</button></div>`;
  }

  function refresh() {
    const current = root.querySelector("[data-outlook-panel]");
    if (!current) return;
    const next = markup();
    if (next === drawn) return;
    drawn = next;
    if (!next) {
      current.remove();
      return;
    }
    const focused = root.ownerDocument.activeElement;
    const key = current.contains(focused)
      ? `${focused.dataset.outlookAction || focused.dataset.action}:${focused.dataset.outlookId || ""}`
      : "";
    current.outerHTML = next;
    if (!key) return;
    const strip = root.querySelector("[data-outlook-panel]");
    [...(strip?.querySelectorAll("[data-outlook-action], [data-action]") || [])]
      .find(
        (control) =>
          `${control.dataset.outlookAction || control.dataset.action}:${control.dataset.outlookId || ""}` ===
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
