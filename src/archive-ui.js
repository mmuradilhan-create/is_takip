/*
 * Two small windows of the archive: choosing how old closed records must be
 * to go there, and reading, searching and bringing back archived records.
 */
import { statusLabel, TYPES } from "./model.js";

const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ],
  );
const closeIcon =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';
const dateFormat = new Intl.DateTimeFormat("tr-TR", {
  day: "numeric",
  month: "short",
  year: "numeric",
});
export const ARCHIVE_AGES = [
  [6, "6 aydan önce"],
  [12, "1 yıldan önce"],
  [24, "2 yıldan önce"],
];
const folded = (value) =>
  String(value || "")
    .normalize("NFC")
    .toLocaleLowerCase("tr-TR");

export function createArchiveDialogs({
  root,
  readArchive,
  countFor = () => 0,
  onArchive = async () => false,
  onRestore = async () => false,
}) {
  const document = root.ownerDocument;
  // On close, focus goes back to the Settings button that opened the window
  // (it may have been redrawn), not to the Settings window itself.
  const make = (id, label, opener) => {
    const dialog = document.createElement("dialog");
    dialog.id = id;
    dialog.className = "modal archive-dialog";
    dialog.setAttribute("aria-label", label);
    root.append(dialog);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      dialog.close();
    });
    dialog.addEventListener("close", () => {
      const button =
        root.querySelector(`[data-action="${opener}"]`) ||
        root.querySelector('[data-action="archive-choose"]');
      button?.focus({ preventScroll: true });
    });
    return dialog;
  };
  const chooser = make(
    "archive-chooser",
    "Eski kayıtları arşivle",
    "archive-choose",
  );
  const browser = make("archive-browser", "Arşiv", "archive-open");
  let months = 12;
  let archived = [];
  let query = "";

  function paintChooser() {
    const count = countFor(months);
    chooser.innerHTML = `<div class="modal-header"><h2>Eski kayıtları arşivle</h2><button type="button" class="close-modal" data-archive="close" aria-label="Pencereyi kapat">${closeIcon}</button></div><div class="modal-body archive-chooser-body"><label class="archive-age"><span>Kapanmış ve son değişikliği</span><select id="archive-age">${ARCHIVE_AGES.map(([value, label]) => `<option value="${value}"${value === months ? " selected" : ""}>${label}</option>`).join("")}</select></label><p class="archive-count" role="status">${count ? `${count} kayıt arşive gider.` : "Arşive gidecek kayıt yok."}</p></div><div class="modal-footer"><button type="button" class="btn" data-archive="close">Vazgeç</button><button type="button" class="btn primary" data-archive="go"${count ? "" : " disabled"}>Arşivle</button></div>`;
  }

  function rows() {
    const words = folded(query).trim();
    const shown = archived
      .filter(
        (record) =>
          !words ||
          folded(record.title).includes(words) ||
          folded(record.description).includes(words),
      )
      .sort((a, b) =>
        String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")),
      );
    if (!shown.length)
      return `<p class="archive-empty">${archived.length ? "Aramanla eşleşen arşiv kaydı yok." : "Arşiv boş."}</p>`;
    return `<ul class="archive-list">${shown
      .map((record) => {
        const when = Date.parse(record.updatedAt || record.createdAt || "");
        const meta = [
          TYPES[record.type]?.label || record.type,
          statusLabel(record.type, record.status),
          Number.isNaN(when) ? "" : dateFormat.format(new Date(when)),
        ]
          .filter(Boolean)
          .join(" · ");
        return `<li><div class="archive-row-copy"><strong>${esc(record.title)}</strong><small>${esc(meta)}</small>${record.description ? `<p>${esc(record.description)}</p>` : ""}</div><button type="button" class="btn small" data-archive="restore" data-id="${esc(record.id)}" aria-label="${esc(record.title)}: geri getir">Geri getir</button></li>`;
      })
      .join("")}</ul>`;
  }

  function paintBrowser({ keepSearch = false } = {}) {
    if (keepSearch && browser.querySelector(".archive-results")) {
      browser.querySelector(".archive-results").innerHTML = rows();
      browser.querySelector(".archive-total").textContent =
        `${archived.length} kayıt`;
      return;
    }
    browser.innerHTML = `<div class="modal-header"><h2>Arşiv <small class="archive-total">${archived.length} kayıt</small></h2><button type="button" class="close-modal" data-archive="close" aria-label="Pencereyi kapat">${closeIcon}</button></div><div class="modal-body archive-browser-body"><input type="search" id="archive-search" placeholder="Arşivde ara…" aria-label="Arşivde ara" autocomplete="off" value="${esc(query)}"><div class="archive-results">${rows()}</div></div><div class="modal-footer"><button type="button" class="btn primary" data-archive="close">Kapat</button></div>`;
  }

  async function openBrowser() {
    archived = await readArchive();
    query = "";
    paintBrowser();
    if (!browser.open) browser.showModal();
    browser.querySelector("#archive-search")?.focus({ preventScroll: true });
  }

  function openChooser() {
    paintChooser();
    if (!chooser.open) chooser.showModal();
    chooser.querySelector("#archive-age")?.focus({ preventScroll: true });
  }

  chooser.addEventListener("change", (event) => {
    if (event.target.id !== "archive-age") return;
    months = Number(event.target.value) || 12;
    paintChooser();
    chooser.querySelector("#archive-age")?.focus({ preventScroll: true });
  });
  chooser.addEventListener("click", async (event) => {
    const control = event.target.closest?.("[data-archive]");
    if (!control || control.disabled) return;
    if (control.dataset.archive === "close") chooser.close();
    else if (control.dataset.archive === "go") {
      control.disabled = true;
      if (await onArchive(months)) chooser.close();
      else paintChooser();
    }
  });
  browser.addEventListener("input", (event) => {
    if (event.target.id !== "archive-search") return;
    query = event.target.value;
    paintBrowser({ keepSearch: true });
  });
  browser.addEventListener("click", async (event) => {
    const control = event.target.closest?.("[data-archive]");
    if (!control || control.disabled) return;
    if (control.dataset.archive === "close") browser.close();
    else if (control.dataset.archive === "restore") {
      control.disabled = true;
      const buttons = [...browser.querySelectorAll('[data-archive="restore"]')];
      const at = buttons.indexOf(control);
      if (await onRestore(control.dataset.id)) {
        archived = await readArchive();
        paintBrowser({ keepSearch: true });
        // Focus stays in the list: the row now in its place, else the one
        // before, else the search.
        const left = [...browser.querySelectorAll('[data-archive="restore"]')];
        (
          left[Math.min(at, left.length - 1)] ||
          browser.querySelector("#archive-search")
        )?.focus({ preventScroll: true });
      } else control.disabled = false;
    }
  });

  return { openChooser, openBrowser };
}
