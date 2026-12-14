/*
 * An Outlook meeting not yet in ODAK: clicking it shows its time and place
 * without making a record. The record is made only when the first decision
 * or note is written here, or when the meeting is started.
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
  onAdd = () => false,
  onStart = () => {},
}) {
  const document = root.ownerDocument;
  const dialog = document.createElement("dialog");
  dialog.id = "outlook-meeting-card";
  dialog.className = "modal outlook-meeting-card";
  dialog.setAttribute("aria-labelledby", "outlook-meeting-card-title");
  root.append(dialog);
  let item = null;
  let kind = "decision";
  let trigger = null;

  function paint() {
    const day = dayFormat.format(new Date(`${item.date}T12:00:00Z`));
    const when = [day, outlookTimeRange(item), item.location]
      .filter(Boolean)
      .join(" · ");
    const decision = kind === "decision";
    // A meeting already over is written up, not started.
    const now = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    const clock = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const over = item.end <= clock;
    dialog.innerHTML = `<div class="modal-header"><div><p class="outlook-meeting-card-kicker">Outlook toplantısı</p><h2 id="outlook-meeting-card-title">${esc(item.title)}</h2><p class="outlook-meeting-card-when">${esc(when)}</p></div><button type="button" class="close-modal" data-card="close" aria-label="Pencereyi kapat">${closeIcon}</button></div><div class="modal-body"><form class="meeting-item-form outlook-meeting-card-form"><button type="button" class="meeting-item-kind-toggle is-${kind}" data-card="kind" aria-label="Madde türü: ${decision ? "karar" : "not"}. Değiştir" title="Karar ya da not (↑ ↓)">${decision ? "Karar" : "Not"}</button><input id="outlook-meeting-card-input" type="text" maxlength="2000" autocomplete="off" placeholder="${decision ? "Karar yaz, Enter ile ekle" : "Not yaz, Enter ile ekle"}" aria-label="${decision ? "Yeni karar" : "Yeni not"}"><button type="submit" class="btn meeting-item-add">Ekle</button></form></div><div class="modal-footer"><button type="button" class="btn" data-card="close">Kapat</button>${over ? "" : '<button type="button" class="btn primary" data-card="start">Toplantıyı başlat</button>'}</div>`;
  }

  function focusInput() {
    dialog
      .querySelector("#outlook-meeting-card-input")
      ?.focus({ preventScroll: true });
  }

  function open(meeting, { from = null } = {}) {
    if (!meeting) return false;
    item = meeting;
    kind = "decision";
    trigger = from;
    paint();
    if (!dialog.open) dialog.showModal();
    focusInput();
    return true;
  }

  function close({ restore = true } = {}) {
    if (dialog.open) dialog.close();
    if (restore && trigger?.isConnected) trigger.focus({ preventScroll: true });
    item = null;
    trigger = null;
  }

  function switchKind() {
    const text = dialog.querySelector("#outlook-meeting-card-input")?.value;
    kind = kind === "decision" ? "note" : "decision";
    paint();
    const input = dialog.querySelector("#outlook-meeting-card-input");
    input.value = text || "";
    focusInput();
  }

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("click", (event) => {
    const control = event.target.closest?.("[data-card]");
    if (!control || !item) return;
    const action = control.dataset.card;
    if (action === "close") close();
    else if (action === "kind") switchKind();
    else if (action === "start") {
      const id = item.id;
      close({ restore: false });
      onStart(id);
    }
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.target.id !== "outlook-meeting-card-input") return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    switchKind();
  });
  dialog.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!item) return;
    const input = dialog.querySelector("#outlook-meeting-card-input");
    const text = input.value.trim();
    if (!text) {
      focusInput();
      return;
    }
    const id = item.id;
    if (onAdd(id, { text, kind })) close({ restore: false });
    else focusInput();
  });

  return { open, close, isOpen: () => dialog.open };
}
