/*
 * When a meeting ends: its decisions still open and not made into anything
 * are listed once, each to become a daily work, a follow-up, or stay as it
 * is. Applying makes them all in one Undo-able step.
 */
import { openDecisions } from "./meeting-items.js";

const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ],
  );

const CLOSED = new Set(["completed", "cancelled", "transferred"]);

const CHOICES = [
  ["daily", "İş"],
  ["waiting", "Takip"],
  ["keep", "Kalsın"],
];

/** The decisions a meeting's end asks about: open, and not made into a work. */
export function decisionsToSettle(meeting, records = []) {
  return openDecisions(meeting, records).filter((item) => !item.targetId);
}

export function createMeetingWrapUp({
  root,
  getRecords = () => [],
  onApply = () => false,
}) {
  const document = root.ownerDocument;
  const dialog = document.createElement("dialog");
  dialog.id = "meeting-wrapup";
  dialog.className = "modal meeting-wrapup";
  dialog.setAttribute("aria-labelledby", "meeting-wrapup-title");
  root.append(dialog);
  let meetingId = null;
  let trigger = null;

  function render(meeting, items) {
    dialog.innerHTML = `<div class="modal-header"><div><p class="meeting-wrapup-kicker">Toplantı bitti</p><h2 id="meeting-wrapup-title">Kararları dağıt</h2><p class="meeting-wrapup-meeting">${esc(meeting.title)}</p></div><button type="button" class="close-modal" data-wrapup="close" aria-label="Pencereyi kapat"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div><div class="modal-body"><ol class="meeting-wrapup-list">${items
      .map(
        (item) =>
          `<li data-item-id="${esc(item.id)}"><span class="meeting-wrapup-text">${esc(item.text)}</span><span class="meeting-wrapup-choice" role="radiogroup" aria-label="${esc(item.text)}">${CHOICES.map(
            ([value, label]) =>
              `<label><input type="radio" name="wrapup-${esc(item.id)}" value="${value}"${value === "keep" ? " checked" : ""}><span>${label}</span></label>`,
          ).join("")}</span></li>`,
      )
      .join(
        "",
      )}</ol></div><div class="modal-footer"><button type="button" class="btn" data-wrapup="close">Sonra</button><button type="button" class="btn primary" data-wrapup="apply">Uygula</button></div>`;
  }

  function open(id, { from = null } = {}) {
    const records = getRecords();
    const meeting = records.find((record) => record.id === id);
    // A meeting closed by hand takes no new works.
    if (meeting?.type !== "meeting" || CLOSED.has(meeting.status)) return false;
    const items = decisionsToSettle(meeting, records);
    if (!items.length) return false;
    meetingId = id;
    trigger = from;
    render(meeting, items);
    if (!dialog.open) dialog.showModal();
    dialog
      .querySelector('.meeting-wrapup-list input[value="keep"]')
      ?.focus({ preventScroll: true });
    return true;
  }

  // `from` may be a control, or a way to find it again once the page that
  // ended the meeting has been redrawn.
  function close() {
    if (dialog.open) dialog.close();
    meetingId = null;
    const target = typeof trigger === "function" ? trigger() : trigger;
    if (target?.isConnected) target.focus({ preventScroll: true });
    trigger = null;
  }

  function choices() {
    return [...dialog.querySelectorAll(".meeting-wrapup-list > li")]
      .map((row) => ({
        itemId: row.dataset.itemId,
        type: row.querySelector("input:checked")?.value || "keep",
      }))
      .filter((choice) => choice.type !== "keep");
  }

  dialog.addEventListener("click", (event) => {
    const control = event.target.closest?.("[data-wrapup]");
    if (!control) return;
    if (control.dataset.wrapup === "close") close();
    else if (control.dataset.wrapup === "apply") {
      const chosen = choices();
      if (!chosen.length || onApply(meetingId, chosen)) close();
    }
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });

  return {
    open,
    close,
    get isOpen() {
      return dialog.open;
    },
  };
}
