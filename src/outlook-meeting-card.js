/*
 * An Outlook meeting not yet in ODAK: clicking it shows its time and place
 * without making a record. The record is made only when the meeting is
 * started; decisions and notes are written once it is going on.
 */
import { outlookTimeRange } from "./outlook-meetings.js";

const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ],
  );
const dayFormat = new Intl.DateTimeFormat("tr-TR", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});
const closeIcon =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';

export function createOutlookMeetingCard({
  root,
  onStart = () => {},
  isSkipped = () => false,
  onSkip = () => false,
}) {
  const document = root.ownerDocument;
  const dialog = document.createElement("dialog");
  dialog.id = "outlook-meeting-card";
  dialog.className = "modal outlook-meeting-card";
  dialog.setAttribute("aria-labelledby", "outlook-meeting-card-title");
  root.append(dialog);
  let item = null;
  let trigger = null;

  function paint() {
    const day = dayFormat.format(new Date(`${item.date}T12:00:00Z`));
    const when = [day, outlookTimeRange(item), item.location]
      .filter(Boolean)
      .join(" · ");
    // A meeting already over is not started.
    const now = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    const clock = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const over = item.end <= clock;
    // One the user will not go to is marked so; it is then not started.
    const skipped = isSkipped(item.id);
    const skip = over
      ? ""
      : `<button type="button" class="btn outlook-meeting-card-skip" data-card="${skipped ? "attend" : "skip"}">${skipped ? "Gireceğim" : "Girmeyeceğim"}</button>`;
    dialog.innerHTML = `<div class="modal-header"><div><p class="outlook-meeting-card-kicker">Outlook toplantısı${skipped ? " · girmeyeceğim" : ""}</p><h2 id="outlook-meeting-card-title">${esc(item.title)}</h2><p class="outlook-meeting-card-when">${esc(when)}</p></div><button type="button" class="close-modal" data-card="close" aria-label="Pencereyi kapat">${closeIcon}</button></div><div class="modal-footer">${skip}<span class="outlook-meeting-card-spacer"></span><button type="button" class="btn" data-card="close">Kapat</button>${over || skipped ? "" : '<button type="button" class="btn primary" data-card="start">Toplantıyı başlat</button>'}</div>`;
  }

  function open(meeting, { from = null } = {}) {
    if (!meeting) return false;
    item = meeting;
    trigger = from;
    paint();
    if (!dialog.open) dialog.showModal();
    (
      dialog.querySelector('[data-card="start"]') ||
      dialog.querySelector('.modal-footer [data-card="close"]')
    )?.focus({ preventScroll: true });
    return true;
  }

  function close({ restore = true } = {}) {
    if (dialog.open) dialog.close();
    if (restore && trigger?.isConnected) trigger.focus({ preventScroll: true });
    item = null;
    trigger = null;
  }

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("click", (event) => {
    const control = event.target.closest?.("[data-card]");
    if (!control || !item) return;
    if (control.dataset.card === "close") close();
    else if (["skip", "attend"].includes(control.dataset.card)) {
      if (onSkip(item, control.dataset.card === "skip")) close();
    } else if (control.dataset.card === "start") {
      const id = item.id;
      close({ restore: false });
      onStart(id);
    }
  });

  return { open, close, isOpen: () => dialog.open };
}
