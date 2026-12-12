import { statusLabel, statusForDisplay } from "./model.js";
import { renderDeadlineChip } from "./deadline-presentation.js";
import {
  linkedActions,
  meetingActionCandidates,
  resolveActionSource,
} from "./action-links.js";
import { createRecordPanelHandoff } from "./record-panel-handoff.js";
import {
  addMeetingItem,
  carryOver,
  decisionDone,
  isLive,
  liveDuration,
  editMeetingItem,
  meetingItemsOf,
  removeMeetingItem,
  setMeetingItemKind,
  toggleMeetingItem,
} from "./meeting-items.js";

const CLOSED = new Set(["completed", "cancelled", "transferred"]);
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
const plusIcon =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const checkIcon =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
const workIcon =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h16v11H4zM9 8V5h6v3M4 13h16"/></svg>';
const waitIcon =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9"/></svg>';
const swapIcon =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h13l-3-3M20 16H7l3 3"/></svg>';
const trashIcon =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
const liveIcon =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/></svg>';

/** Keep the original decision and the real linked work in one read-only panel. */
export function createMeetingRecordPanel({
  root = document.querySelector("#app"),
  getRecords,
  formatDate = (value) => value,
  renderStatus = null,
  onEdit = () => {},
  onRoute = () => {},
  onLinkAction = null,
  onUnlinkAction = null,
  renderComplete = () => "",
  renderWork = () => "",
  renderJournal = () => "",
  renderNote = () => "",
  renderTargetStatus = null,
  renderDateControl = null,
  onChangeMeeting = null,
  onItemAction = null,
  onLive = null,
  // Takes the previous meeting's open decisions into this one.
  onCarry = null,
  // Pictures pasted in the panel are kept with the meeting.
  renderImages = null,
  onImagePaste = null,
  readPastedImage = () => null,
  onError = () => {},
} = {}) {
  if (!root || typeof getRecords !== "function")
    throw new TypeError("Toplantı ayrıntıları için kayıt listesi gereklidir.");
  const document = root.ownerDocument;
  const owner = document.defaultView;
  const panel = document.createElement("dialog");
  panel.id = "meeting-record-panel";
  panel.className = "modal meeting-record-panel";
  panel.setAttribute("aria-label", "Toplantı ayrıntıları");
  root.append(panel);
  let selectedId = null;
  let previousTrigger = null;
  let renderKey = "";
  let destroyed = false;
  let linking = null;
  const linkDraftIds = { daily: "", waiting: "" };
  const linkErrors = { daily: "", waiting: "" };
  // The minutes being written: the new item's kind and text, and the item
  // being edited in place.
  let itemKind = "decision";
  let itemDraft = "";
  let editingItemId = null;
  let editDraft = "";
  let liveTimer = null;
  const find = (id) => getRecords().find((record) => record.id === id);
  const handoff = createRecordPanelHandoff({
    document,
    panel,
    getId: () => selectedId,
    bodySelector: ".meeting-record-body",
    onRefresh: refresh,
    onError,
  });

  function canActivate() {
    return !destroyed && !handoff.isBusy() && !linking;
  }

  function canOpen(id) {
    return canActivate() && find(id)?.type === "meeting";
  }

  function close({ restoreFocus = true } = {}) {
    const trigger = previousTrigger;
    const recordId = selectedId;
    handoff.clear();
    selectedId = null;
    previousTrigger = null;
    renderKey = "";
    for (const type of ["daily", "waiting"]) {
      linkDraftIds[type] = "";
      linkErrors[type] = "";
    }
    resetItems();
    delete panel.dataset.recordId;
    if (panel.open) panel.close();
    if (restoreFocus) {
      // A redrawn list has a new title button; it is preferred to its row.
      const controls = [
        ...root.querySelectorAll('[data-action="meeting-record-details"]'),
      ].filter((control) => control.dataset.id === recordId);
      const target = trigger?.isConnected
        ? trigger
        : controls.find((control) => control.tagName === "BUTTON") ||
          controls[0];
      target?.focus({ preventScroll: true });
    }
  }

  function resetItems() {
    itemKind = "decision";
    itemDraft = "";
    editingItemId = null;
    editDraft = "";
    owner.clearInterval(liveTimer);
    liveTimer = null;
    delete panel.dataset.live;
  }

  /**
   * The minutes: decisions with a tick, notes as plain lines. A decision can
   * become a work or a follow-up; it then shows that record and counts done
   * once the record closes.
   */
  function itemsMarkup(record, records, targets) {
    const items = meetingItemsOf(record);
    const open = !CLOSED.has(record.status);
    const live = isLive(record);
    const decisions = items.filter((item) => item.kind === "decision");
    const done = decisions.filter((item) => decisionDone(item, records)).length;
    const row = (item) => {
      const decision = item.kind === "decision";
      const ticked = decision && decisionDone(item, records);
      const target = item.targetId
        ? targets.find((entry) => entry.id === item.targetId)
        : null;
      const lockedTick = ticked && !item.done;
      const check = decision
        ? `<button type="button" class="meeting-item-check" role="checkbox" aria-checked="${ticked}" data-action="meeting-item-toggle" data-item-id="${esc(item.id)}" aria-label="${esc(item.text)}: ${ticked ? "yapıldı" : "yapılmadı"}"${lockedTick ? ` disabled title="${item.carriedTo ? "Sonraki toplantıya taşındı" : "Bağlı kayıt kapandığı için yapıldı sayılıyor"}"` : ""}>${checkIcon}</button>`
        : `<span class="meeting-item-bullet" aria-hidden="true"></span>`;
      const text =
        editingItemId === item.id
          ? `<textarea id="meeting-item-edit" class="meeting-item-edit" data-item-id="${esc(item.id)}" rows="1" maxlength="2000" aria-label="Maddeyi düzenle">${esc(editDraft)}</textarea>`
          : `<button type="button" class="meeting-item-text" data-action="meeting-item-edit" data-item-id="${esc(item.id)}" aria-label="${decision ? "Karar" : "Not"}: ${esc(item.text)}. Düzenle">${esc(item.text)}</button>`;
      const linked = target
        ? `<button type="button" class="meeting-item-target" data-action="meeting-record-route" data-id="${esc(record.id)}" data-route="${esc(target.type)}" data-target-id="${esc(target.id)}" aria-label="${esc(target.title)}: aç">${target.type === "waiting" ? waitIcon : workIcon}<span>${esc(target.title === item.text ? (target.type === "waiting" ? "Takip" : "Günlük iş") : target.title)}</span><small>${esc(statusLabel(target.type, target.status))}</small></button>`
        : "";
      const make =
        decision &&
        open &&
        !target &&
        !ticked &&
        typeof onItemAction === "function"
          ? `<button type="button" class="meeting-item-tool" data-action="meeting-item-work" data-item-id="${esc(item.id)}" aria-label="${esc(item.text)}: günlük iş yap" data-record-link-tooltip="İş yap">${workIcon}</button><button type="button" class="meeting-item-tool" data-action="meeting-item-followup" data-item-id="${esc(item.id)}" aria-label="${esc(item.text)}: takip aç" data-record-link-tooltip="Takip aç">${waitIcon}</button>`
          : "";
      return `<li class="meeting-item is-${item.kind}${ticked ? " is-done" : ""}" data-item-id="${esc(item.id)}">${check}<div class="meeting-item-main">${text}${linked}</div><div class="meeting-item-tools">${make}<button type="button" class="meeting-item-tool" data-action="meeting-item-kind" data-item-id="${esc(item.id)}" aria-label="${esc(item.text)}: ${decision ? "nota çevir" : "karara çevir"}" data-record-link-tooltip="${decision ? "Nota çevir" : "Karara çevir"}">${swapIcon}</button><button type="button" class="meeting-item-tool" data-action="meeting-item-delete" data-item-id="${esc(item.id)}" aria-label="${esc(item.text)}: sil" data-record-link-tooltip="Sil">${trashIcon}</button></div></li>`;
    };
    // Decisions and notes are written on one line but read as two groups.
    const notes = items.filter((item) => item.kind === "note");
    const group = (kind, list, count) =>
      list.length
        ? `<div class="meeting-item-group" data-kind="${kind}"><h4 class="meeting-item-group-heading">${kind === "decision" ? "Kararlar" : "Notlar"} ${count}</h4><ol class="meeting-item-list">${list.map(row).join("")}</ol></div>`
        : "";
    // A closed meeting keeps its items; new ones are written while it is
    // open, and while it goes on even if its last decision just closed it.
    const form =
      typeof onChangeMeeting === "function" && (open || live)
        ? `<form id="meeting-item-form" class="meeting-item-form"><button type="button" class="meeting-item-kind-toggle is-${itemKind}" data-action="meeting-item-draft-kind" aria-label="Madde türü: ${itemKind === "decision" ? "karar" : "not"}. Değiştir" title="Karar ya da not (↑ ↓)">${itemKind === "decision" ? "Karar" : "Not"}</button><input id="meeting-item-input" name="text" type="text" maxlength="2000" autocomplete="off" placeholder="${itemKind === "decision" ? "Karar yaz, Enter ile ekle" : "Not yaz, Enter ile ekle"}" aria-label="${itemKind === "decision" ? "Yeni karar" : "Yeni not"}"><button type="submit" class="btn meeting-item-add">Ekle</button></form>`
        : "";
    const decisionCount = `<small aria-label="${done} / ${decisions.length} karar yapıldı">${done}/${decisions.length}</small>`;
    // The previous meeting of the series, with what it left open.
    const carry =
      typeof onCarry === "function" && (open || live)
        ? carryOver(record, records)
        : { previous: null, items: [] };
    const carryMarkup = carry.items.length
      ? `<div class="meeting-carry" role="group" aria-label="Geçen toplantıdan açık kalanlar"><div class="meeting-carry-head"><h4>Geçen toplantıdan açık kalanlar <small>${esc(carry.previous.sourceDate ? formatDate(carry.previous.sourceDate) : carry.previous.title)}</small></h4><button type="button" class="text-btn" data-action="meeting-carry-all" data-previous-id="${esc(carry.previous.id)}">Hepsini al</button></div><ul>${carry.items
          .map(
            (item) =>
              `<li><span class="meeting-carry-text">${esc(item.text)}</span><button type="button" class="meeting-item-tool meeting-carry-take" data-action="meeting-carry" data-previous-id="${esc(carry.previous.id)}" data-item-id="${esc(item.id)}" aria-label="${esc(item.text)}: bu toplantıya al" data-record-link-tooltip="Bu toplantıya al">${plusIcon}</button></li>`,
          )
          .join("")}</ul></div>`
      : "";
    const noteCount = `<small aria-label="${notes.length} not">${notes.length}</small>`;
    return `<section class="meeting-items${live ? " is-live" : ""}"><div class="meeting-record-section-heading"><h3 tabindex="-1" data-meeting-section-heading="items">Kararlar ve notlar</h3></div>${carryMarkup}${items.length ? `${group("decision", decisions, decisionCount)}${group("note", notes, noteCount)}` : `<p class="meeting-record-muted meeting-record-empty">Henüz karar veya not yok.</p>`}${form}</section>`;
  }

  function imagesMarkup(record) {
    const strip =
      typeof renderImages === "function" ? renderImages(record) || "" : "";
    if (!strip) return "";
    const count = Array.isArray(record.images) ? record.images.length : 0;
    return `<section class="meeting-record-images"><div class="meeting-record-section-heading"><h3>Resimler <small aria-label="${count} resim">${count}</small></h3></div>${strip}</section>`;
  }

  function onPaste(event) {
    if (!panel.open || !selectedId || typeof onImagePaste !== "function")
      return;
    const file = readPastedImage(event);
    if (!file) return;
    event.preventDefault();
    onImagePaste(selectedId, file);
  }

  function liveMarkup(record) {
    if (typeof onLive !== "function") return "";
    const live = isLive(record);
    if (!live && CLOSED.has(record.status)) return "";
    return live
      ? `<span class="meeting-live-badge"><span class="meeting-live-dot" aria-hidden="true"></span>Toplantıda · <time class="meeting-live-time" datetime="${esc(record.liveSince)}">${esc(liveDuration(record.liveSince))}</time></span><button type="button" class="btn meeting-live-toggle" data-action="meeting-live" data-live="end">Toplantıyı bitir</button>`
      : `<button type="button" class="btn meeting-live-toggle" data-action="meeting-live" data-live="start">${liveIcon}<span>Toplantıyı başlat</span></button>`;
  }

  function syncLiveTimer(record) {
    const live = isLive(record);
    if (live) panel.dataset.live = "true";
    else delete panel.dataset.live;
    if (live && !liveTimer)
      liveTimer = owner.setInterval(() => {
        // A meeting left running ends by itself; redraw without it.
        if (!isLive(find(selectedId))) {
          renderKey = "";
          refresh();
          return;
        }
        const time = panel.querySelector(".meeting-live-time");
        if (time) time.textContent = liveDuration(time.dateTime);
      }, 30000);
    if (!live && liveTimer) {
      owner.clearInterval(liveTimer);
      liveTimer = null;
    }
  }

  function statusMarkup(record) {
    if (typeof renderStatus === "function") return renderStatus(record);
    return `<span class="badge status-${esc(statusForDisplay(record.status, record.type))}"><span class="dot"></span>${esc(statusLabel(record.type, record.status))}</span>`;
  }

  /**
   * One section per route: every linked work (or follow-up) as a row with its
   * status, date, Aç and Kaldır; adding a new one or linking an existing one
   * stays possible while the meeting is open.
   */
  function routeMarkup(record, type, targets, candidates) {
    const linked = targets.filter((item) => item.type === type);
    const open = !CLOSED.has(record.status);
    if (!linked.length && !open) return "";
    const daily = type === "daily";
    const openLabel = daily ? "İşi aç" : "Takibi aç";
    const createLabel = daily ? "Yeni adım ekle" : "Yeni takip ekle";
    const caption = daily ? "Mevcut günlük işi bağla" : "Mevcut takibi bağla";
    const attach =
      open && typeof onLinkAction === "function"
        ? `<form id="meeting-link-${type}-form" class="goal-link-child-form" data-id="${esc(record.id)}" data-route="${type}"><label for="meeting-link-${type}">${caption}</label><div class="goal-link-child-controls"><select id="meeting-link-${type}" name="childId" data-route="${type}" aria-label="${caption}"${candidates.length ? "" : " disabled"}><option value="">${candidates.length ? "Kayıt seç" : daily ? "Uygun günlük iş yok" : "Uygun takip yok"}</option>${candidates.map((child) => `<option value="${esc(child.id)}"${child.id === linkDraftIds[type] ? " selected" : ""}>${esc(child.title)}</option>`).join("")}</select><button type="submit" class="btn"${linkDraftIds[type] ? "" : " disabled"}>Bağla</button></div><p id="meeting-link-${type}-error" class="meeting-record-link-error" role="alert"${linkErrors[type] ? "" : " hidden"}>${esc(linkErrors[type])}</p></form>`
        : "";
    // Each linked record is a row like a goal's daily works: tick, name that
    // opens it, status and date, and on the right unlink and (works) start.
    const unlinkIcon =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 15-1 1a4 4 0 0 1-6-6l3-3a4 4 0 0 1 6 0m2 2 1-1a4 4 0 0 1 6 6l-3 3a4 4 0 0 1-6 0M3 21 21 3"/></svg>';
    const rows = linked
      .map((target) => {
        const dateValue = daily ? target.dueDate : target.nextFollowUpDate;
        // Like a goal's daily works: the editable date while open, the same
        // date tag (or "Tarih yok") once closed.
        const date =
          (typeof renderDateControl === "function" &&
            renderDateControl(target)) ||
          renderDeadlineChip(target, {
            label: dateValue ? formatDate(dateValue) : "Tarih yok",
            className: "goal-child-date",
          });
        const titleClass = ["completed", "cancelled"].includes(target.status)
          ? ` ${target.status}`
          : "";
        const status =
          typeof renderTargetStatus === "function"
            ? renderTargetStatus(target, record)
            : statusMarkup(target);
        const unlink =
          typeof onUnlinkAction === "function"
            ? `<button type="button" class="goal-child-unlink meeting-record-unlink" data-action="meeting-record-unlink" data-id="${esc(record.id)}" data-route="${type}" data-target-id="${esc(target.id)}" aria-label="${esc(target.title)}: toplantı bağını kaldır" data-record-link-tooltip="Toplantı bağını kaldır">${unlinkIcon}</button>`
            : "";
        return `<li class="goal-child-row meeting-record-linked-row" data-id="${esc(target.id)}" data-target-id="${esc(target.id)}"><span class="waiting-record-child-complete">${renderComplete(target)}</span><div class="goal-child-main"><div class="goal-child-title-line"><button type="button" class="goal-child-title meeting-record-open meeting-record-linked-title${titleClass}" data-action="meeting-record-route" data-id="${esc(record.id)}" data-route="${type}" data-target-id="${esc(target.id)}" aria-label="${esc(target.title)}: ${openLabel.toLocaleLowerCase("tr-TR")}">${esc(target.title)}</button>${renderNote(target)}</div><div class="goal-child-meta">${status}${date}${daily ? renderJournal(target) : ""}</div></div><div class="goal-child-action goal-child-actions">${unlink}${daily ? renderWork(target) : ""}</div></li>`;
      })
      .join("");
    return `<section class="meeting-record-route" data-meeting-route="${type}"><div class="meeting-record-section-heading"><h3 tabindex="-1" data-meeting-section-heading="${type}">${daily ? "Bağlı günlük işler" : "Bağlı takipler"} <small aria-label="${linked.length} kayıt">${linked.length}</small></h3>${open ? `<button type="button" class="text-btn meeting-record-create" data-action="meeting-record-route" data-id="${esc(record.id)}" data-route="${type}">${plusIcon}<span>${createLabel}</span></button>` : ""}</div>${linked.length ? `<ul class="goal-child-list meeting-record-linked-list">${rows}</ul>` : `<p class="meeting-record-muted meeting-record-empty">${daily ? "Henüz bağlı günlük iş yok." : "Henüz bağlı takip yok."}</p>`}${attach}</section>`;
  }

  function updateBusyState() {
    for (const control of panel.querySelectorAll(
      "[data-meeting-link-disabled]",
    )) {
      control.disabled = false;
      delete control.dataset.meetingLinkDisabled;
    }
    for (const type of ["daily", "waiting"]) {
      const select = panel.querySelector(`#meeting-link-${type}`);
      const submit = panel.querySelector(
        `#meeting-link-${type}-form button[type="submit"]`,
      );
      if (select)
        select.disabled = !meetingActionCandidates(
          getRecords(),
          selectedId,
          type,
        ).length;
      if (submit) submit.disabled = !linkDraftIds[type];
    }
    if (linking)
      for (const control of panel.querySelectorAll("button, select")) {
        if (!control.disabled) control.dataset.meetingLinkDisabled = "true";
        control.disabled = true;
      }
    panel.setAttribute("aria-busy", String(Boolean(linking)));
  }

  function render(record, { resetScroll = false } = {}) {
    const records = getRecords();
    const targets = linkedActions(record.id, records);
    record = resolveActionSource(record, records);
    const candidates = Object.fromEntries(
      ["daily", "waiting"].map((type) => [
        type,
        meetingActionCandidates(records, record.id, type),
      ]),
    );
    for (const type of ["daily", "waiting"])
      if (!candidates[type].some((item) => item.id === linkDraftIds[type]))
        linkDraftIds[type] = "";
    const nextKey = JSON.stringify([
      record,
      targets,
      candidates,
      linkDraftIds,
      linkErrors,
      linking,
      itemKind,
      editingItemId,
    ]);
    if (renderKey === nextKey) return;
    const scrollTop = resetScroll
      ? 0
      : panel.querySelector(".meeting-record-body")?.scrollTop || 0;
    const active = document.activeElement;
    const action = panel.contains(active) ? active.dataset.action : null;
    const route = panel.contains(active) ? active.dataset.route : null;
    const targetId = panel.contains(active)
      ? active.dataset.targetId || null
      : null;
    const elementId = panel.contains(active) ? active.id : null;
    const itemId = panel.contains(active)
      ? active.dataset.itemId || null
      : null;
    // Text being typed survives a redraw, with its caret.
    const typing = panel.contains(active) && active.matches("input, textarea");
    const caret = typing ? [active.selectionStart, active.selectionEnd] : null;
    const input = panel.querySelector("#meeting-item-input");
    if (input) itemDraft = input.value;
    const edit = panel.querySelector("#meeting-item-edit");
    if (edit) editDraft = edit.value;
    const bodyFocused = active?.classList?.contains("meeting-record-body");
    const routes = ["daily", "waiting"]
      .map((type) => routeMarkup(record, type, targets, candidates[type]))
      .join("");
    panel.dataset.recordId = record.id;
    panel.innerHTML = `<div class="modal-header"><div class="meeting-record-heading"><p>Toplantı${record.sourceDate ? ` · <time datetime="${esc(record.sourceDate)}">${esc(formatDate(record.sourceDate))}</time>` : ""}</p><h2 class="meeting-record-title">${esc(record.title)}</h2><div class="meeting-record-summary">${statusMarkup(record)}${liveMarkup(record)}</div></div><button type="button" class="close-modal" data-action="meeting-record-close" aria-label="Pencereyi kapat">${closeIcon}</button></div><div class="modal-body meeting-record-body" tabindex="0" aria-label="Maddeler ve bağlantılar">${itemsMarkup(record, records, targets)}${imagesMarkup(record)}${routes ? `<div class="meeting-record-routes">${routes}</div>` : ""}${String(record.description || "").trim() ? `<section class="meeting-record-note"><h3>Notlar</h3><p>${esc(record.description)}</p></section>` : ""}</div><div class="modal-footer"><button type="button" class="btn" data-action="meeting-record-edit" data-id="${esc(record.id)}">Kaydı düzenle</button><button type="button" class="btn primary" data-action="meeting-record-close">Kapat</button></div>`;
    const body = panel.querySelector(".meeting-record-body");
    body.scrollTop = scrollTop;
    renderKey = nextKey;
    syncLiveTimer(record);
    const newInput = panel.querySelector("#meeting-item-input");
    if (newInput) newInput.value = itemDraft;
    const newEdit = panel.querySelector("#meeting-item-edit");
    if (newEdit) {
      newEdit.value = editDraft;
      fitEdit(newEdit);
    }
    updateBusyState();
    if (action || elementId) {
      const control =
        (elementId && panel.querySelector(`#${elementId}`)) ||
        [...panel.querySelectorAll("[data-action]")].find(
          (candidate) =>
            candidate.dataset.action === action &&
            (candidate.dataset.route || null) === route &&
            (candidate.dataset.targetId || null) === targetId &&
            (candidate.dataset.itemId || null) === itemId,
        );
      (control || panel.querySelector(".close-modal"))?.focus({
        preventScroll: true,
      });
      if (caret && control?.matches?.("input, textarea"))
        control.setSelectionRange(...caret);
    } else if (bodyFocused) body.focus({ preventScroll: true });
  }

  function open(id, { trigger = null, section = null } = {}) {
    if (!canActivate()) return;
    try {
      const record = find(id);
      if (record?.type !== "meeting") {
        close();
        onError("Bu toplantı artık bulunamıyor.");
        return;
      }
      const sameRecord = panel.open && selectedId === id;
      if (!sameRecord) {
        previousTrigger = trigger?.isConnected
          ? trigger
          : document.activeElement;
        selectedId = id;
        renderKey = "";
        // Another meeting starts with an empty line: what was half typed
        // for the previous one does not follow it.
        resetItems();
        for (const field of panel.querySelectorAll(
          "#meeting-item-input, #meeting-item-edit",
        ))
          field.value = "";
        for (const type of ["daily", "waiting"]) {
          linkDraftIds[type] = "";
          linkErrors[type] = "";
        }
      }
      render(record, { resetScroll: !sameRecord });
      if (!panel.open) {
        panel.show();
        panel.querySelector(".close-modal")?.focus({ preventScroll: true });
      }
      // Opened from a list summary: that route's section comes into view.
      const heading =
        section &&
        panel.querySelector(`[data-meeting-section-heading="${section}"]`);
      if (heading) {
        heading.scrollIntoView({ block: "start" });
        heading.focus({ preventScroll: true });
      }
    } catch (error) {
      close();
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  function refresh() {
    if (destroyed || !panel.open) return;
    try {
      const record = find(selectedId);
      if (record?.type !== "meeting") close();
      else render(record);
    } catch (error) {
      close();
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  async function linkAction(type, childId) {
    if (!canActivate() || typeof onLinkAction !== "function") return;
    const record = find(selectedId);
    if (record?.type !== "meeting") return;
    if (
      !meetingActionCandidates(getRecords(), record.id, type).some(
        (candidate) => candidate.id === childId,
      )
    ) {
      linkErrors[type] =
        "Bu kayıt artık bağlanmaya uygun değil. Listeyi yeniden kontrol et.";
      renderKey = "";
      refresh();
      onError(linkErrors[type]);
      return;
    }
    linking = type;
    linkErrors[type] = "";
    updateBusyState();
    let saved = false;
    try {
      saved = (await onLinkAction(record.id, childId, type)) === true;
      if (saved) linkDraftIds[type] = "";
      else linkErrors[type] = "Bağlantı kaydedilemedi. Yeniden deneyebilirsin.";
    } catch (error) {
      linkErrors[type] =
        (error instanceof Error ? error.message : String(error)) ||
        "Bağlantı kaydedilemedi. Yeniden deneyebilirsin.";
    } finally {
      linking = null;
      renderKey = "";
      if (!destroyed && panel.open && selectedId === record.id) {
        refresh();
        const target = saved
          ? [...panel.querySelectorAll(".meeting-record-open")].find(
              (control) => control.dataset.targetId === childId,
            )
          : panel.querySelector(`#meeting-link-${type}`);
        (
          target ||
          panel.querySelector(`[data-meeting-section-heading="${type}"]`) ||
          panel.querySelector(".close-modal")
        )?.focus({ preventScroll: true });
        if (!saved)
          panel
            .querySelector(`#meeting-link-${type}-error`)
            ?.scrollIntoView({ block: "nearest" });
      }
    }
  }

  function onLinkDraft(event) {
    const select = event.target;
    if (
      !select.matches?.("#meeting-link-daily, #meeting-link-waiting") ||
      !canActivate()
    )
      return;
    const type = select.dataset.route;
    linkDraftIds[type] = select.value;
    linkErrors[type] = "";
    const error = panel.querySelector(`#meeting-link-${type}-error`);
    if (error) {
      error.textContent = "";
      error.hidden = true;
    }
    updateBusyState();
  }

  function fitEdit(area) {
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight}px`;
  }

  /** Save one change to the open meeting; the panel redraws from the store. */
  function changeMeeting(change, label) {
    if (typeof onChangeMeeting !== "function") return false;
    const record = find(selectedId);
    if (record?.type !== "meeting") {
      refresh();
      return false;
    }
    try {
      return onChangeMeeting(record.id, change, label) === true;
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  function addItem() {
    const input = panel.querySelector("#meeting-item-input");
    const text = input?.value.trim() || "";
    if (!text) {
      input?.focus({ preventScroll: true });
      return;
    }
    const kind = itemKind;
    itemDraft = "";
    if (input) input.value = "";
    const saved = changeMeeting(
      (record) => addMeetingItem(record, { kind, text }),
      kind === "decision" ? "Toplantı kararı ekleme" : "Toplantı notu ekleme",
    );
    if (!saved) {
      itemDraft = text;
      const current = panel.querySelector("#meeting-item-input");
      if (current) current.value = text;
    }
    renderKey = "";
    refresh();
    const current = panel.querySelector("#meeting-item-input");
    current?.focus({ preventScroll: true });
    // The newest item stays in view in its own group.
    if (saved)
      panel
        .querySelector(
          `.meeting-item-group[data-kind="${kind}"] .meeting-item-list > li:last-child`,
        )
        ?.scrollIntoView({ block: "nearest" });
  }

  function finishEdit({ save = true, focus = true } = {}) {
    const id = editingItemId;
    if (!id) return;
    const area = panel.querySelector("#meeting-item-edit");
    const typed = area?.value ?? editDraft;
    const text = typed.trim();
    editingItemId = null;
    editDraft = "";
    const saved = !save
      ? true
      : text
        ? changeMeeting(
            (record) => editMeetingItem(record, id, text),
            "Toplantı maddesini düzenleme",
          )
        : changeMeeting(
            (record) => removeMeetingItem(record, id),
            "Toplantı maddesini silme",
          );
    // A save that did not go through keeps the words, while the item is
    // still there (another window may have taken it away).
    if (
      !saved &&
      meetingItemsOf(find(selectedId)).some((item) => item.id === id)
    ) {
      editingItemId = id;
      editDraft = typed;
    }
    renderKey = "";
    refresh();
    if (!focus) return;
    const control = [
      ...panel.querySelectorAll('[data-action="meeting-item-edit"]'),
    ].find((element) => element.dataset.itemId === id);
    (control || panel.querySelector("#meeting-item-input"))?.focus({
      preventScroll: true,
    });
  }

  function onKeydown(event) {
    const target = event.target;
    if (target.id === "meeting-item-input") {
      // Escape first clears what is being written.
      if (event.key === "Escape" && target.value) {
        event.preventDefault();
        event.stopPropagation();
        target.value = "";
        itemDraft = "";
        return;
      }
      if (
        (event.key === "ArrowUp" || event.key === "ArrowDown") &&
        !event.isComposing
      ) {
        event.preventDefault();
        itemKind = itemKind === "decision" ? "note" : "decision";
        renderKey = "";
        refresh();
      }
      return;
    }
    if (target.id !== "meeting-item-edit") return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finishEdit({ save: false });
    } else if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      finishEdit();
    }
  }

  function onInput(event) {
    if (event.target.id === "meeting-item-edit") {
      editDraft = event.target.value;
      fitEdit(event.target);
    } else if (event.target.id === "meeting-item-input")
      itemDraft = event.target.value;
    else onLinkDraft(event);
  }

  // A press inside the panel: leaving an edit for it saves after its click.
  let pressing = false;
  function onPointerDown() {
    pressing = true;
    owner.setTimeout(() => {
      pressing = false;
    }, 800);
  }

  function onFocusOut(event) {
    if (event.target.id !== "meeting-item-edit" || !editingItemId) return;
    // Leaving the edited item saves it, unless focus stays on its row.
    const next = event.relatedTarget;
    if (next && event.target.closest("li")?.contains(next)) return;
    // Clicked another control here: saving now would redraw the panel
    // under the pressed button and lose the click, so it waits for it.
    if (pressing && next && panel.contains(next)) {
      let timer = 0;
      const finish = () => {
        owner.clearTimeout(timer);
        panel.removeEventListener("click", afterClick);
        if (editingItemId && !panel.querySelector("#meeting-item-edit:focus"))
          finishEdit({ focus: false });
      };
      const afterClick = () => owner.setTimeout(finish, 0);
      panel.addEventListener("click", afterClick, { once: true });
      timer = owner.setTimeout(finish, 1000);
      return;
    }
    owner.setTimeout(() => {
      if (editingItemId && !panel.querySelector("#meeting-item-edit:focus"))
        finishEdit();
    }, 0);
  }

  function itemControl(control) {
    const action = control.dataset.action;
    const id = control.dataset.itemId;
    if (action === "meeting-item-draft-kind") {
      itemKind = itemKind === "decision" ? "note" : "decision";
      renderKey = "";
      refresh();
      panel
        .querySelector("#meeting-item-input")
        ?.focus({ preventScroll: true });
      return;
    }
    if (action === "meeting-live") {
      if (typeof onLive === "function")
        onLive(selectedId, control.dataset.live === "start");
      renderKey = "";
      refresh();
      const next = panel.querySelector(
        control.dataset.live === "start"
          ? "#meeting-item-input"
          : '[data-action="meeting-live"]',
      );
      next?.focus({ preventScroll: true });
      return;
    }
    if (action === "meeting-item-edit") {
      if (editingItemId && editingItemId !== id) finishEdit();
      const item = meetingItemsOf(find(selectedId)).find(
        (entry) => entry.id === id,
      );
      if (!item) return;
      editingItemId = id;
      editDraft = item.text;
      renderKey = "";
      refresh();
      const area = panel.querySelector("#meeting-item-edit");
      area?.focus({ preventScroll: true });
      area?.setSelectionRange(area.value.length, area.value.length);
      return;
    }
    if (action === "meeting-item-toggle")
      changeMeeting(
        (record) => toggleMeetingItem(record, id),
        "Toplantı kararını tikleme",
      );
    else if (action === "meeting-item-kind")
      changeMeeting((record) => {
        const item = meetingItemsOf(record).find((entry) => entry.id === id);
        return setMeetingItemKind(
          record,
          id,
          item?.kind === "decision" ? "note" : "decision",
        );
      }, "Toplantı maddesinin türü");
    else if (action === "meeting-item-delete") {
      const ids = meetingItemsOf(find(selectedId)).map((entry) => entry.id);
      const neighbour = ids[ids.indexOf(id) + 1] || ids[ids.indexOf(id) - 1];
      if (
        changeMeeting(
          (record) => removeMeetingItem(record, id),
          "Toplantı maddesini silme",
        )
      ) {
        renderKey = "";
        refresh();
        (
          [
            ...panel.querySelectorAll('[data-action="meeting-item-delete"]'),
          ].find((element) => element.dataset.itemId === neighbour) ||
          panel.querySelector("#meeting-item-input")
        )?.focus({ preventScroll: true });
        return;
      }
    } else if (
      (action === "meeting-item-work" || action === "meeting-item-followup") &&
      typeof onItemAction === "function"
    ) {
      const record = find(selectedId);
      handoff.run(control, () =>
        onItemAction(
          record.id,
          id,
          action === "meeting-item-work" ? "daily" : "waiting",
        ),
      );
      return;
    }
    renderKey = "";
    refresh();
  }

  function onSubmit(event) {
    if (event.target.matches?.("#meeting-item-form")) {
      event.preventDefault();
      event.stopPropagation();
      if (canActivate()) addItem();
      return;
    }
    if (
      !event.target.matches?.(
        "#meeting-link-daily-form, #meeting-link-waiting-form",
      )
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (event.target.dataset.id !== selectedId) return;
    void linkAction(
      event.target.dataset.route,
      event.target.elements.childId.value,
    ).catch((error) =>
      onError(error instanceof Error ? error.message : String(error)),
    );
  }

  function onClick(event) {
    const control = event.target.closest?.("[data-action]");
    if (!control || !panel.contains(control)) return;
    const action = control.dataset.action;
    if (
      ![
        "meeting-record-close",
        "meeting-record-edit",
        "meeting-record-route",
        "meeting-record-unlink",
        "meeting-item-toggle",
        "meeting-item-edit",
        "meeting-item-kind",
        "meeting-item-delete",
        "meeting-item-work",
        "meeting-item-followup",
        "meeting-item-draft-kind",
        "meeting-live",
        "meeting-carry",
        "meeting-carry-all",
      ].includes(action)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (!canActivate()) return;
    if (action === "meeting-record-close") {
      close();
      return;
    }
    if (action === "meeting-carry" || action === "meeting-carry-all") {
      const record = find(selectedId);
      const previousId = control.dataset.previousId;
      const ids =
        action === "meeting-carry"
          ? [control.dataset.itemId]
          : carryOver(record, getRecords()).items.map((item) => item.id);
      if (onCarry?.(selectedId, previousId, ids)) {
        renderKey = "";
        refresh();
        panel.querySelector("#meeting-item-input")?.focus({
          preventScroll: true,
        });
      }
      return;
    }
    if (action.startsWith("meeting-item-") || action === "meeting-live") {
      itemControl(control);
      return;
    }
    const record = find(selectedId);
    if (record?.type !== "meeting") {
      refresh();
      return;
    }
    if (action === "meeting-record-edit") {
      handoff.run(control, () => onEdit(record.id));
      return;
    }
    const type = control.dataset.route;
    if (!["daily", "waiting"].includes(type)) return;
    const targetId = control.dataset.targetId || "";
    const target = targetId
      ? linkedActions(record.id, getRecords()).find(
          (item) => item.id === targetId,
        )
      : null;
    if (action === "meeting-record-unlink") {
      if (target) void unlinkAction(type, target.id);
      else refresh();
      return;
    }
    if (targetId && !target) {
      refresh();
      return;
    }
    if (
      !target &&
      CLOSED.has(resolveActionSource(record, getRecords()).status)
    ) {
      refresh();
      return;
    }
    handoff.run(control, () =>
      onRoute(
        record.id,
        type,
        target ? { targetId: target.id } : { create: true },
      ),
    );
  }

  /** Detach one linked record; both records stay and Undo brings it back. */
  async function unlinkAction(type, targetId) {
    if (!canActivate() || typeof onUnlinkAction !== "function") return;
    const record = find(selectedId);
    if (record?.type !== "meeting") return;
    const ids = linkedActions(record.id, getRecords())
      .filter((item) => item.type === type)
      .map((item) => item.id);
    const neighbour =
      ids[ids.indexOf(targetId) + 1] || ids[ids.indexOf(targetId) - 1];
    linking = type;
    updateBusyState();
    try {
      await onUnlinkAction(record.id, targetId);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      linking = null;
      renderKey = "";
      if (!destroyed && panel.open && selectedId === record.id) {
        refresh();
        (
          [...panel.querySelectorAll(".meeting-record-open")].find(
            (control) => control.dataset.targetId === neighbour,
          ) ||
          panel.querySelector(`[data-meeting-section-heading="${type}"]`) ||
          panel.querySelector(".close-modal")
        )?.focus({ preventScroll: true });
      }
    }
  }

  function onEscape(event) {
    if (event.key !== "Escape" || event.defaultPrevented || !panel.open) return;
    if (document.querySelector("dialog:modal, :popover-open")) return;
    if (!canActivate()) return;
    event.preventDefault();
    close();
  }

  function onCancel(event) {
    event.preventDefault();
    if (canActivate()) close();
  }

  function onClose() {
    if (panel.open) return;
    handoff.clear();
    selectedId = null;
    previousTrigger = null;
    renderKey = "";
    for (const type of ["daily", "waiting"]) {
      linkDraftIds[type] = "";
      linkErrors[type] = "";
    }
    resetItems();
    delete panel.dataset.recordId;
  }

  function destroy() {
    if (destroyed) return;
    close({ restoreFocus: false });
    destroyed = true;
    panel.removeEventListener("click", onClick);
    panel.removeEventListener("submit", onSubmit);
    panel.removeEventListener("input", onInput);
    panel.removeEventListener("keydown", onKeydown);
    panel.removeEventListener("focusout", onFocusOut);
    panel.removeEventListener("pointerdown", onPointerDown, true);
    panel.removeEventListener("change", onLinkDraft);
    panel.removeEventListener("cancel", onCancel);
    panel.removeEventListener("close", onClose);
    owner.removeEventListener("keydown", onEscape);
    owner.removeEventListener("pagehide", destroy);
    panel.remove();
  }

  panel.addEventListener("click", onClick);
  panel.addEventListener("paste", onPaste);
  panel.addEventListener("submit", onSubmit);
  panel.addEventListener("input", onInput);
  panel.addEventListener("keydown", onKeydown);
  panel.addEventListener("focusout", onFocusOut);
  panel.addEventListener("pointerdown", onPointerDown, true);
  panel.addEventListener("change", onLinkDraft);
  panel.addEventListener("cancel", onCancel);
  panel.addEventListener("close", onClose);
  owner.addEventListener("keydown", onEscape);
  owner.addEventListener("pagehide", destroy, { once: true });
  return { open, canOpen, canActivate, close, refresh, destroy };
}
