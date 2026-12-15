import { createRecord, localDate } from "./model.js";
import {
  outlookLinker,
  outlookMeetingOf,
  outlookStatusText,
  outlookTimeRange,
  todaysOutlookMeetings,
  readSkippedMeetings,
  OUTLOOK_SKIPPED_KEY,
  watchOutlookFeed,
} from "./outlook-meetings.js";
import { appendWorkLog } from "./work-journal.js";
import { createWorkSessionStore } from "./work-session-store.js";
import { createWorkspaceStore } from "./workspace-store.js";
import { resolveActionSource, syncActionLinks } from "./action-links.js";
import { stampWaitingClosures } from "./waiting-age.js";
import { cleanupMeetingContacts } from "./meeting-contact-cleanup.js";
import {
  dueReminders,
  formatReminder,
  snoozedMinute,
  withNoteReminder,
} from "./note-reminders.js";
import { createReminderBell } from "./reminder-bell.js";
import { pastedImage, saveImage } from "./image-store.js";
import { attachImage, recordImages } from "./record-images.js";
import {
  MAX_WORKSPACE_NOTE_LENGTH,
  normalizeNotes,
} from "./workspace-notes.js";
import {
  addMeetingItem,
  decisionDone,
  decisionProgress,
  isLive,
  editMeetingItem,
  liveMeeting,
  meetingItemsOf,
  liveDuration,
  removeMeetingItem,
  setMeetingItemKind,
  toggleMeetingItem,
} from "./meeting-items.js";

const CLOSED = new Set(["completed", "cancelled", "transferred"]);
const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };
const MAX_UPCOMING = 30;
const SAVE_DELAY = 500;

const escapeHtml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ],
  );
const icons = {
  chevron:
    '<svg class="wb-row-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
  journal:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5H6a2 2 0 0 0-2 2v13h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M8 3h8v4H8zM8 12h8M8 16h5"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
  resume:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m10 8 6 4-6 4z" fill="currentColor" stroke="none"/></svg>',
  pause:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>',
};
/** Open meetings older than this sink to the bottom of the list, faded. */
const OLD_MEETING_DAYS = 14;
const shortDate = new Intl.DateTimeFormat("tr-TR", {
  day: "numeric",
  month: "short",
});
const journalDate = new Intl.DateTimeFormat("tr-TR", {
  day: "numeric",
  month: "long",
  year: "numeric",
});
const savedLog = (record) =>
  Array.isArray(record?.workLog) ? record.workLog : [];

/**
 * A record's pictures as a symbol and count, like ODAK's. The widget is too
 * small to show them; a click opens the last one large in ODAK.
 */
function imageBadge(record) {
  const images = recordImages(record);
  if (!images.length) return "";
  return `<button type="button" class="wb-image-badge" data-wb="image-open" data-id="${escapeHtml(record.id)}" data-image-id="${escapeHtml(images.at(-1).id)}" aria-label="${images.length} resim; ODAK’ta büyük aç" title="${images.length} resim · ODAK’ta aç"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm0 11 5-5 4 4 2-2 5 5M15 9.5h.01"/></svg><span>${images.length}</span></button>`;
}

/** The same journal entry point as the daily list and the sidebar work card. */
function journalButton(record) {
  const count = savedLog(record).length;
  return `<button type="button" class="wb-journal-trigger${count ? " has-entries" : ""}" data-wb="journal" data-id="${escapeHtml(record.id)}" aria-label="${escapeHtml(record.title)}: çalışma geçmişini gör · ${count} kayıt" title="Çalışma geçmişi: ${count} kayıt">${icons.journal}</button>`;
}

const openDaily = (record) =>
  record?.type === "daily" &&
  typeof record.title === "string" &&
  !CLOSED.has(record.status);
const journaled = (record, sessionId) =>
  Array.isArray(record?.workLog) &&
  record.workLog.some((entry) => entry.id === sessionId);
const draftText = (entry) => entry?.draftNote ?? "";

/** Order open daily work the way a person picks the next job to start. */
export function upcomingWork(
  records,
  busyIds = new Set(),
  today = localDate(),
) {
  const dueRank = (record) =>
    !record.dueDate ? 2 : record.dueDate <= today ? 0 : 1;
  return records
    .filter((record) => openDaily(record) && !busyIds.has(record.id))
    .sort(
      (a, b) =>
        Number(b.focusDate === today) - Number(a.focusDate === today) ||
        Number(b.status === "in_progress") -
          Number(a.status === "in_progress") ||
        dueRank(a) - dueRank(b) ||
        (a.dueDate || "").localeCompare(b.dueDate || "") ||
        (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2) ||
        a.title.localeCompare(b.title, "tr"),
    )
    .slice(0, MAX_UPCOMING);
}

/**
 * The widget's work view: the selected work's note, its pause/resume/finish
 * controls, paused work and the next open daily work. Every write goes through
 * the same workspace and session stores as the main window, with the same
 * conflict checks, so both windows share one note and one undo history.
 */
export function createWidgetWork({
  document,
  window,
  storageKey,
  preferencesKey,
  onOpenRecord = () => {},
  onMessage = () => {},
  onOwnSave = () => {},
  onMeeting = () => {},
}) {
  const root = document.getElementById("widget-workbench");
  const active = root.querySelector(".wb-active");
  const phase = root.querySelector(".wb-phase");
  const title = root.querySelector(".wb-title");
  const titleText = root.querySelector(".wb-title-text");
  const label = root.querySelector(".wb-note-label");
  const note = root.querySelector("#widget-work-note");
  const error = root.querySelector(".wb-error");
  const conflict = root.querySelector(".wb-conflict");
  const controls = root.querySelector(".wb-controls");
  const toggle = root.querySelector('[data-wb="toggle"]');
  const finishButton = root.querySelector('[data-wb="finish"]');
  const finishControls = root.querySelector(".wb-finish-controls");
  const saveButton = root.querySelector('[data-wb="finish-save"]');
  const idle = root.querySelector(".wb-idle");
  const pausedSection = root.querySelector(".wb-paused");
  const pausedList = root.querySelector("#wb-paused-list");
  const upcomingSection = root.querySelector(".wb-upcoming");
  const upcomingList = root.querySelector("#wb-upcoming-list");
  const headingJournal = root.querySelector(".wb-heading-journal");
  const journalPanel = root.querySelector(".wb-journal");
  const journalTitle = root.querySelector(".wb-journal-title");
  const journalList = root.querySelector(".wb-journal-list");
  const meeting = root.querySelector(".wb-meeting");
  const meetingTitle = root.querySelector(".wb-meeting-title");
  const meetingTime = root.querySelector(".wb-meeting-time");
  const meetingCount = root.querySelector(".wb-meeting-count");
  const meetingImages = root.querySelector(".wb-meeting-images");
  const meetingItems = root.querySelector(".wb-meeting-items");
  const meetingList = root.querySelector(".wb-meeting-list");
  const meetingListItems = root.querySelector("#wb-meeting-list");
  const meetingListHeading = meetingList?.querySelector("h2");
  // Today's Outlook meetings, read by the Windows package beside TAKIP.html.
  const outlook = watchOutlookFeed({ win: window, onChange: () => render() });
  const meetingForm = root.querySelector("#wb-meeting-form");
  const meetingInput = root.querySelector("#wb-meeting-input");
  const meetingKindButton = root.querySelector('[data-wb="meeting-kind"]');
  let meetingKind = "decision";
  let meetingSaving = false;
  // The widget's own last deletion, which its Geri al may take back while
  // nothing else has been saved since.
  const meetingUndoBar = root.querySelector(".wb-meeting-undo");
  let meetingUndoEntry = null;
  let meetingUndoTimer = null;
  // The item being written over in place, and what has been typed so far.
  let meetingEditId = null;
  let meetingEditDraft = "";
  // The text the edit box was drawn with: typing does not change the drawing,
  // so a redraw keeps the box, its caret and its own undo.
  let meetingEditSeed = "";
  const reminderStrip = document.getElementById("widget-reminders");
  const reminderList = document.getElementById("widget-reminder-list");
  let reminderSaving = false;
  let bell = null;
  const storage = window.localStorage;

  let workspace = null;
  let store = null;
  let records = [];
  let lastRaw;
  let unavailable = "";
  let editor = null;
  let finish = null;
  let finishing = false;
  let saveTimer = null;
  let destroyed = false;
  let journalId = null;
  const listMarkup = new WeakMap();

  function setup() {
    try {
      const raw = storage.getItem(storageKey);
      workspace = createWorkspaceStore({
        storage,
        key: storageKey,
        preferencesKey,
      });
      store = createWorkSessionStore({
        storage: workspace.sessionStorage,
        onChange: () => render(),
        onError: (message) => {
          if (editor) editor.error = message;
          onMessage(message, "error");
          render();
        },
      });
      lastRaw = raw;
      records = workspace.records;
      unavailable =
        raw === null
          ? "Çalışmaya başlamak için ODAK’ı bir kez açıp kayıtlarını kaydet."
          : workspace.readOnly
            ? "Kayıtlar okunamadığı için çalışma notu değiştirilemiyor."
            : "";
    } catch {
      unavailable = "Kayıtlar okunamadığı için çalışma notu değiştirilemiyor.";
    }
  }

  function synchronize() {
    if (!workspace || !store) return;
    try {
      const raw = storage.getItem(storageKey);
      if (raw !== lastRaw) {
        if (raw === null) {
          unavailable =
            "Çalışmaya başlamak için ODAK’ı bir kez açıp kayıtlarını kaydet.";
        } else {
          workspace.synchronize(raw);
          records = workspace.records;
          unavailable = workspace.readOnly
            ? "Kayıtlar okunamadığı için çalışma notu değiştirilemiyor."
            : "";
        }
        lastRaw = raw;
      }
      store.synchronize();
    } catch {
      unavailable = "Kayıtlar okunamadığı için çalışma notu değiştirilemiyor.";
    }
  }

  const find = (id) => records.find((record) => record.id === id);

  function selected() {
    if (!store) return null;
    const entry = store.current;
    if (!entry || !["running", "paused"].includes(entry.status)) return null;
    const record = find(entry.recordId);
    if (!openDaily(record) || journaled(record, entry.sessionId)) return null;
    return { entry, record };
  }

  /**
   * A work note that can no longer be saved with its work (finished or
   * changed in another window) is never dropped: it is kept among the Notes,
   * where it can be read and copied.
   */
  function rescueEditor() {
    const lost = editor;
    if (!lost?.dirty || lost.rescued || !lost.text.trim()) return;
    lost.rescued = true;
    lost.dirty = false;
    try {
      if (!workspace || unavailable) throw new Error("unavailable");
      const now = new Date().toISOString();
      const title = find(lost.recordId)?.title || "çalışma";
      workspace.saveNotes(
        [
          ...normalizeNotes(workspace.notes),
          {
            id: `kurtarilan-${now}`,
            text: `Kaydedilemeyen çalışma notu · ${title}\n${lost.text}`.slice(
              0,
              MAX_WORKSPACE_NOTE_LENGTH,
            ),
            createdAt: now,
            updatedAt: now,
          },
        ],
        "Çalışma notunu kurtarma",
      );
      lastRaw = storage.getItem(storageKey);
      onMessage("Kaydedilemeyen çalışma notu Notlar’a eklendi.", "info");
    } catch {
      lost.rescued = false;
      lost.dirty = true;
      onMessage(
        "Çalışma notu kaydedilemedi. Yazdıklarını kopyalayıp sakla.",
        "error",
      );
    }
  }

  function adoptEditor(entry) {
    if (
      editor &&
      editor.recordId === entry.recordId &&
      editor.sessionId === entry.sessionId
    ) {
      const remote = draftText(entry);
      if (!editor.dirty && !editor.conflict && remote !== editor.expected) {
        editor.text = remote;
        editor.expected = remote;
      }
      return;
    }
    if (editor?.dirty && !flush()) rescueEditor();
    if (editor?.dirty) return;
    editor = {
      recordId: entry.recordId,
      sessionId: entry.sessionId,
      text: draftText(entry),
      expected: draftText(entry),
      dirty: false,
      conflict: false,
      remote: null,
      error: "",
    };
    finish = null;
  }

  function flush() {
    window.clearTimeout(saveTimer);
    saveTimer = null;
    if (!editor?.dirty || !store) return true;
    if (editor.conflict) return false;
    store.synchronize();
    const latest = store.get(editor.recordId);
    if (
      !latest ||
      latest.sessionId !== editor.sessionId ||
      latest.status === "finished"
    ) {
      editor.conflict = true;
      editor.remote = draftText(latest);
      editor.error =
        "Bu çalışma artık değiştirilemiyor. Yazdıkların burada korunuyor.";
      render();
      return false;
    }
    const seen = storage.getItem(storageKey);
    const saved = store.saveDraft(
      editor.recordId,
      editor.sessionId,
      editor.text,
      editor.expected,
    );
    // This window's own note save changes only the work notes; when nothing
    // else had changed before it, it is not read back as another window's.
    if (saved && seen === lastRaw) {
      lastRaw = storage.getItem(storageKey);
      onOwnSave(seen, lastRaw);
    }
    const current = store.get(editor.recordId);
    if (saved && draftText(current) === editor.text) {
      const hadMessage = Boolean(editor.error);
      editor.expected = editor.text;
      editor.dirty = false;
      editor.error = "";
      // A routine save while typing changes nothing on screen; redrawing the
      // whole panel each time made typing stutter.
      if (!hadMessage) return true;
    } else if (draftText(current) !== editor.expected) {
      editor.conflict = true;
      editor.remote = draftText(current);
      editor.error =
        "Çalışma notu başka bir pencerede değişti. Yazdıkların korunuyor.";
    } else {
      editor.error =
        "Not kaydedilemedi. Yazdıkların burada korunuyor; yeniden dene.";
    }
    render();
    return saved && !editor.dirty;
  }

  function scheduleSave() {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      flush();
    }, SAVE_DELAY);
  }

  function start(recordId) {
    if (unavailable || finishing || !store) return;
    if (!flush() && editor?.dirty) {
      // A note that differs from another window's is settled first; one
      // whose work is gone is kept among the Notes.
      if (selected() && editor.conflict) {
        onMessage(
          "Önce çalışma notunu kaydet ya da güncel notu yükle.",
          "error",
        );
        return;
      }
      rescueEditor();
      if (editor?.dirty) return;
    }
    store.synchronize();
    if (!openDaily(find(recordId))) {
      onMessage("Bu iş artık açık değil. Güncel listeyi kontrol et.", "error");
      return;
    }
    finish = null;
    if (store.start(recordId, { trackTime: false })) {
      render();
      note.focus({ preventScroll: true });
    }
  }

  function toggleRunning() {
    const current = selected();
    if (!current || finish || finishing || unavailable) return;
    if (!flush() && editor?.dirty) return;
    if (current.entry.status === "running")
      store.pause(current.entry.recordId, current.entry.sessionId);
    else if (store.start(current.entry.recordId, { trackTime: false })) {
      render();
      note.focus({ preventScroll: true });
      return;
    }
    render();
  }

  function beginFinish() {
    const current = selected();
    if (!current || finish || finishing || unavailable) return;
    if (!flush() && editor?.dirty) return;
    store.synchronize();
    const entry = store.current;
    if (entry?.recordId !== current.entry.recordId) return;
    if (
      entry.status === "running" &&
      !store.pause(entry.recordId, entry.sessionId)
    )
      return;
    const paused = store.current;
    if (
      paused?.recordId !== entry.recordId ||
      paused.sessionId !== entry.sessionId ||
      paused.status !== "paused"
    )
      return;
    const ended = new Date();
    finish = {
      recordId: paused.recordId,
      sessionId: paused.sessionId,
      endedAt: ended.toISOString(),
      date: localDate(ended),
      durationMs: paused.elapsedMs,
    };
    if (editor) editor.error = "";
    render();
    note.focus({ preventScroll: true });
  }

  function cancelFinish() {
    if (finishing) return;
    finish = null;
    if (editor) editor.error = "";
    render();
  }

  function saveLog(pending) {
    const before = workspace.records;
    const record = before.find((item) => item.id === pending.recordId);
    if (!openDaily(record))
      throw new Error("Bu günlük iş kapanmış. Güncel kaydı kontrol et.");
    const updated = appendWorkLog(
      record,
      { ...pending, id: pending.sessionId },
      { updatedAt: new Date().toISOString() },
    );
    if (updated === record) return;
    const next = before.map((item) =>
      item.id === pending.recordId ? updated : item,
    );
    const linked = syncActionLinks(before, next);
    workspace.saveRecords(
      cleanupMeetingContacts(stampWaitingClosures(before, linked)),
      "İş günlüğü kaydı",
    );
    lastRaw = storage.getItem(storageKey);
    records = workspace.records;
  }

  function completeFinish() {
    if (!finish || finishing || !editor) return;
    const pending = { ...finish };
    const rawNote = editor.text;
    const result = rawNote.trim();
    if (!flush() && editor.dirty) return;
    synchronize();
    const record = find(pending.recordId);
    const existing = journaled(record, pending.sessionId);
    const latest = store.get(pending.recordId);
    if (
      !existing &&
      (!openDaily(record) ||
        latest?.sessionId !== pending.sessionId ||
        latest.status !== "paused" ||
        latest.elapsedMs !== pending.durationMs ||
        draftText(latest) !== rawNote ||
        store.current?.recordId !== pending.recordId)
    ) {
      editor.error =
        "Bu çalışma başka bir pencerede değişti. Notun korunuyor; güncel çalışmayı kontrol et.";
      render();
      return;
    }
    finishing = true;
    render();
    try {
      if (result && !existing) saveLog({ ...pending, note: result });
      if (
        !store.finish(pending.recordId, pending.sessionId, {
          expectedDraft: rawNote,
        })
      ) {
        editor.error =
          result || existing
            ? "Sonuç kaydedildi; çalışma kapatılamadı. Yeniden dene."
            : "Çalışma kapatılamadı. Yeniden dene.";
        return;
      }
      finish = null;
      editor = null;
      onMessage(
        result ? "Sonuç çalışma geçmişine kaydedildi." : "Çalışma bitirildi.",
        "info",
      );
    } catch (failure) {
      synchronize();
      editor.error =
        failure?.name === "WorkspaceConflictError"
          ? "Kayıtlar başka bir pencerede değişti. Notun korunuyor; yeniden kaydet."
          : `Sonuç kaydedilemedi: ${failure?.message || "Tarayıcı depolamasını kontrol et."}`;
    } finally {
      finishing = false;
      render();
    }
  }

  function setList(list, html) {
    if (listMarkup.get(list) === html) return;
    const focused = document.activeElement;
    const key =
      focused && list.contains(focused)
        ? `${focused.dataset.wb}:${focused.dataset.id}`
        : null;
    list.innerHTML = html;
    listMarkup.set(list, html);
    if (key)
      [...list.querySelectorAll("[data-wb]")]
        .find((item) => `${item.dataset.wb}:${item.dataset.id}` === key)
        ?.focus({ preventScroll: true });
  }

  /** Within the next three days: the same amber the lists use. */
  function dueSoon(record, today) {
    if (!record.dueDate || record.dueDate <= today) return false;
    const days =
      (Date.parse(`${record.dueDate}T12:00:00Z`) -
        Date.parse(`${today}T12:00:00Z`)) /
      86400000;
    return days <= 3;
  }
  function dueLabel(record, today) {
    if (!record.dueDate) return "";
    if (record.dueDate < today) return "Gecikti";
    if (record.dueDate === today) return "Bugün";
    return shortDate.format(new Date(`${record.dueDate}T12:00:00`));
  }

  /** What a row shows when its title is clicked, without leaving the widget. */
  function row(record, action, today, entry = null) {
    const due = dueLabel(record, today);
    const resume = action === "resume";
    // A title is only read here; its whole text shows on hover.
    return `<li class="wb-row" data-id="${escapeHtml(record.id)}"><span class="wb-row-title" title="${escapeHtml(record.title)}"><span>${escapeHtml(record.title)}</span></span>${due ? `<span class="wb-row-due${due === "Gecikti" ? " is-overdue" : due === "Bugün" ? " is-today" : dueSoon(record, today) ? " is-soon" : ""}">${escapeHtml(due)}</span>` : ""}${journalButton(record)}<button type="button" class="wb-row-start${resume ? " is-paused" : ""}" data-wb="${resume ? "resume" : "start"}" data-id="${escapeHtml(record.id)}" aria-label="${escapeHtml(record.title)}: ${resume ? "çalışmaya devam et" : "çalışmaya başla"}" title="${resume ? "Devam et" : "Çalışmaya başla"}"${unavailable || finishing ? " disabled" : ""}>${resume ? icons.resume : icons.play}</button></li>`;
  }

  function renderJournal() {
    const record = journalId ? find(journalId) : null;
    if (journalId && !record) journalId = null;
    root.dataset.journal = journalId ? "open" : "closed";
    journalPanel.hidden = !journalId;
    if (!record) return;
    journalTitle.textContent = record.title;
    journalTitle.title = record.title;
    const entries = [...savedLog(record)].sort(
      (a, b) =>
        String(b.date).localeCompare(String(a.date)) ||
        String(b.endedAt || "").localeCompare(String(a.endedAt || "")),
    );
    setList(
      journalList,
      entries.length
        ? entries
            .map(
              (entry) =>
                `<li class="wb-journal-entry"><time datetime="${escapeHtml(entry.date)}">${escapeHtml(journalDate.format(new Date(`${entry.date}T12:00:00`)))}</time><p>${entry.note?.trim() ? escapeHtml(entry.note) : '<span class="wb-journal-empty-note">Sonuç yazılmamış.</span>'}</p></li>`,
            )
            .join("")
        : '<li class="wb-journal-none">Bu iş için kayıtlı çalışma yok. Bitir ile yazdığın sonuçlar burada görünür.</li>',
    );
  }

  /** Due note reminders stay on top of both widget views until answered. */
  function renderReminders() {
    bell?.refresh();
    if (!reminderStrip || !reminderList) return;
    let due = [];
    try {
      due = workspace && !unavailable ? dueReminders(workspace.notes) : [];
    } catch {
      due = [];
    }
    reminderStrip.hidden = !due.length;
    setList(
      reminderList,
      due
        .slice(0, 3)
        .map(
          (note) =>
            `<li class="widget-reminder" data-note-id="${escapeHtml(note.id)}"><span class="widget-reminder-copy"><span class="widget-reminder-when">${escapeHtml(formatReminder(note.remindAt))}</span><span class="widget-reminder-text" title="${escapeHtml(note.text)}">${escapeHtml(note.text.split("\n")[0])}</span></span><span class="widget-reminder-actions" data-remind-at="${escapeHtml(note.remindAt || "")}"><button type="button" data-wb="reminder-done" data-id="${escapeHtml(note.id)}"${reminderSaving ? " disabled" : ""}>Tamam</button><button type="button" data-wb="reminder-hour" data-id="${escapeHtml(note.id)}" title="1 saat sonra, çeyrek saate yuvarlanarak yeniden hatırlat"${reminderSaving ? " disabled" : ""}>1 saat</button><button type="button" data-wb="reminder-tomorrow" data-id="${escapeHtml(note.id)}" title="Yarın 09:00’da yeniden hatırlat"${reminderSaving ? " disabled" : ""}>Yarın 09:00</button></span></li>`,
        )
        .join("") +
        (due.length > 3
          ? `<li class="widget-reminder-more">+${due.length - 3} hatırlatma daha · zilden görebilirsin</li>`
          : ""),
    );
  }

  function answerReminder(id, action, shownAt) {
    if (!workspace || unavailable || reminderSaving) return;
    synchronize();
    const expected = workspace.notes;
    // Snoozed or closed in another window since it was shown: that stands.
    const current = expected.find((note) => note.id === id);
    if (shownAt !== undefined && (current?.remindAt || "") !== shownAt) {
      onMessage("Bu hatırlatma başka bir pencerede değişti.", "info");
      render();
      return;
    }
    try {
      reminderSaving = true;
      const next = withNoteReminder(
        expected,
        id,
        action === "done" ? null : snoozedMinute(action),
        new Date().toISOString(),
      );
      workspace.saveNotes(
        next,
        action === "done" ? "Hatırlatmayı kapatma" : "Hatırlatmayı erteleme",
      );
      lastRaw = storage.getItem(storageKey);
    } catch (failure) {
      synchronize();
      onMessage(
        failure?.name === "WorkspaceConflictError"
          ? "Notlar başka bir pencerede değişti. Güncel hatırlatmalar yüklendi; yeniden deneyebilirsin."
          : failure?.message || "Hatırlatma kaydedilemedi.",
        "error",
      );
    } finally {
      reminderSaving = false;
      render();
    }
  }

  /** The bell's panel saves through the same workspace path as the strip. */
  async function saveBellNotes(next, expected, label) {
    synchronize();
    if (!workspace || unavailable)
      throw new Error(unavailable || "Hatırlatma kaydedilemedi.");
    const stale = () =>
      new Error(
        "Notlar başka bir pencerede değişti. Güncel hatırlatmalar yüklendi; yeniden deneyebilirsin.",
      );
    if (
      JSON.stringify(normalizeNotes(workspace.notes)) !==
      JSON.stringify(expected)
    )
      throw stale();
    try {
      workspace.saveNotes(next, label);
      lastRaw = storage.getItem(storageKey);
    } catch (failure) {
      synchronize();
      throw failure?.name === "WorkspaceConflictError" ? stale() : failure;
    } finally {
      render();
    }
    return true;
  }

  /**
   * Meeting mode: while a meeting is going on (started in ODAK), its newest
   * items show here and new decisions and notes are written straight in.
   */
  /** The open meetings, newest meeting date first, each ready to start. */
  function renderMeetingList() {
    if (!meetingListItems) return;
    const open = records
      .filter((record) => record.type === "meeting")
      .map((record) => {
        try {
          return resolveActionSource(record, records);
        } catch {
          return record;
        }
      })
      .filter((record) => !CLOSED.has(record.status));
    const today = localDate();
    const cutoff = new Date(`${today}T12:00:00`);
    cutoff.setDate(cutoff.getDate() - OLD_MEETING_DAYS);
    const oldBefore = localDate(cutoff);
    /* Today first, then what is coming (nearest first), then the last two
       weeks (newest first), then undated; older ones sink to the bottom. */
    const group = (date) =>
      !date
        ? 3
        : date === today
          ? 0
          : date > today
            ? 1
            : date >= oldBefore
              ? 2
              : 4;
    const newer = (a, b) =>
      String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    // Today's meetings from Outlook by their Outlook time, others after.
    const timeOf = (record) =>
      outlookMeetingOf(record, outlook.feed())?.start || "~";
    open.sort((a, b) => {
      const ga = group(a.sourceDate);
      const gb = group(b.sourceDate);
      if (ga !== gb) return ga - gb;
      if (ga === 0) return timeOf(a).localeCompare(timeOf(b)) || newer(a, b);
      if (ga === 1)
        return a.sourceDate.localeCompare(b.sourceDate) || newer(a, b);
      if (ga === 2 || ga === 4)
        return b.sourceDate.localeCompare(a.sourceDate) || newer(a, b);
      return newer(a, b);
    });
    const start =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/></svg>';
    const feed = outlook.feed();
    const fromOutlook =
      workspace && !unavailable
        ? todaysOutlookMeetings(feed, records, new Date(), skippedMeetings())
        : [];
    const outlookStatus = fromOutlook.length ? "" : outlookStatusText(feed);
    const grouped = fromOutlook.length > 0 || Boolean(outlookStatus);
    if (meetingListHeading) meetingListHeading.hidden = grouped;
    const outlookRows = fromOutlook
      .map((item) => {
        const meta = [
          item.phase === "now" && !item.skipped
            ? '<b class="wb-meeting-today">Şimdi</b>'
            : "",
          escapeHtml(outlookTimeRange(item)),
          escapeHtml(item.location),
        ]
          .filter(Boolean)
          .join(" · ");
        // One marked "not going" in ODAK is crossed out and not started.
        const startButton = item.skipped
          ? ""
          : `<button type="button" class="wb-row-start wb-meeting-start" data-wb="outlook-start" data-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.title)}: toplantıyı başlat" title="Toplantıyı başlat"${unavailable || meetingSaving ? " disabled" : ""}>${start}</button>`;
        return `<li class="wb-meeting-row wb-outlook-row${item.phase === "over" ? " is-old" : ""}${item.skipped ? " is-skipped" : ""}" data-outlook-id="${escapeHtml(item.id)}"><span class="wb-meeting-row-copy"><span class="wb-meeting-row-title" title="${escapeHtml(item.title)}${item.skipped ? " · girmeyeceğim" : ""}">${escapeHtml(item.title)}</span><span class="wb-meeting-row-meta">${meta}</span></span>${startButton}</li>`;
      })
      .join("");
    const head = grouped
      ? `<li class="wb-meeting-section">Bugün Outlook’ta</li>${
          outlookStatus
            ? `<li class="wb-meeting-empty wb-outlook-status"${feed.message ? ` title="${escapeHtml(feed.message)}"` : ""}>${escapeHtml(outlookStatus)}</li>`
            : ""
        }${outlookRows}<li class="wb-meeting-section">Açık toplantılar</li>`
      : "";
    setList(
      meetingListItems,
      head +
        (open.length
          ? open
              .map((record) => {
                const { total, done } = decisionProgress(record, records);
                const kind = group(record.sourceDate);
                const timed = outlookMeetingOf(record, feed);
                const day =
                  kind === 0
                    ? '<b class="wb-meeting-today">Bugün</b>'
                    : record.sourceDate
                      ? escapeHtml(
                          shortDate.format(
                            new Date(`${record.sourceDate}T12:00:00`),
                          ),
                        )
                      : "";
                const date =
                  timed && timed.date === record.sourceDate
                    ? `${day} ${escapeHtml(outlookTimeRange(timed))}`
                    : day;
                const meta = [date, total ? `${done}/${total} karar` : ""]
                  .filter(Boolean)
                  .join(" · ");
                return `<li class="wb-meeting-row${kind === 4 ? " is-old" : ""}" data-id="${escapeHtml(record.id)}"><span class="wb-meeting-row-copy"><span class="wb-meeting-row-title" title="${escapeHtml(record.title)}">${escapeHtml(record.title)}</span>${meta ? `<span class="wb-meeting-row-meta">${meta}</span>` : ""}</span><button type="button" class="wb-row-start wb-meeting-start" data-wb="meeting-start" data-id="${escapeHtml(record.id)}" aria-label="${escapeHtml(record.title)}: toplantıyı başlat" title="Toplantıyı başlat"${unavailable || meetingSaving ? " disabled" : ""}>${start}</button></li>`;
              })
              .join("")
          : '<li class="wb-meeting-empty">Açık toplantı yok.</li>'),
    );
  }

  /** Starts one meeting here; any other going on ends, as in ODAK. */
  function startMeeting(id, added = null) {
    if (!workspace || unavailable || meetingSaving) return;
    synchronize();
    const before = added ? [...workspace.records, added] : workspace.records;
    if (!before.some((record) => record.id === id)) {
      onMessage("Toplantı artık bulunamıyor.", "error");
      render();
      return;
    }
    const now = new Date().toISOString();
    const next = before.map((record) => {
      if (record.type !== "meeting") return record;
      if (record.id === id)
        return isLive(record)
          ? record
          : {
              ...record,
              // Starting a closed meeting opens it again, by hand.
              ...(CLOSED.has(record.status)
                ? { status: "in_progress", statusByHand: true }
                : {}),
              liveSince: now,
              updatedAt: now,
            };
      if (typeof record.liveSince !== "string") return record;
      const { liveSince: _, ...rest } = record;
      return { ...rest, updatedAt: now };
    });
    try {
      meetingSaving = true;
      workspace.saveRecords(next, "Toplantıyı başlatma");
      lastRaw = storage.getItem(storageKey);
      records = workspace.records;
    } catch (failure) {
      synchronize();
      onMessage(
        failure?.name === "WorkspaceConflictError"
          ? "Kayıtlar başka bir pencerede değişti; yeniden deneyebilirsin."
          : failure?.message || "Toplantı başlatılamadı.",
        "error",
      );
    } finally {
      meetingSaving = false;
      render();
    }
    meetingInput.focus({ preventScroll: true });
  }

  /** An Outlook meeting becomes an ODAK meeting when it starts here. */
  function startOutlookMeeting(outlookId) {
    if (!workspace || unavailable || meetingSaving) return;
    synchronize();
    const item = outlook.feed().items.find((entry) => entry.id === outlookId);
    const linked = item ? outlookLinker(workspace.records)(item) : null;
    if (linked) {
      startMeeting(linked.id);
      return;
    }
    if (!item) {
      onMessage("Outlook toplantısı artık bulunamıyor.", "error");
      render();
      return;
    }
    const now = new Date().toISOString();
    const record = createRecord({
      type: "meeting",
      title: item.title,
      sourceDate: item.date,
      outlookId: item.id,
      liveSince: now,
      createdAt: now,
      updatedAt: now,
    });
    startMeeting(record.id, record);
  }

  function renderMeeting() {
    if (!meeting) return;
    const live = workspace && !unavailable ? liveMeeting(records) : null;
    meeting.hidden = !live;
    if (meetingList) meetingList.hidden = Boolean(live);
    onMeeting(live ? live.id : null);
    if (!live) {
      setList(meetingItems, "");
      renderMeetingList();
      return;
    }
    meeting.dataset.id = live.id;
    meetingTitle.textContent = live.title;
    meetingTitle.title = live.title;
    meetingTime.dateTime = live.liveSince;
    meetingTime.textContent = liveDuration(live.liveSince);
    const items = meetingItemsOf(live);
    const decisions = items.filter((item) => item.kind === "decision");
    const done = decisions.filter((item) => decisionDone(item, records));
    if (meetingImages) setList(meetingImages, imageBadge(live));
    meetingCount.textContent = decisions.length
      ? `${done.length}/${decisions.length}`
      : "";
    meetingCount.title = decisions.length
      ? `${done.length} / ${decisions.length} karar yapıldı`
      : "";
    const check =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
    const line = (item) => {
      const decision = item.kind === "decision";
      const ticked = decision && decisionDone(item, records);
      const mark = decision
        ? `<button type="button" class="wb-meeting-check" role="checkbox" aria-checked="${ticked}" data-wb="meeting-toggle" data-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.text)}: ${ticked ? "yapıldı" : "yapılmadı"}"${(ticked && !item.done) || meetingSaving ? " disabled" : ""}>${check}</button>`
        : '<span class="wb-meeting-bullet" aria-hidden="true"></span>';
      const label = escapeHtml(item.text);
      const body =
        item.id === meetingEditId
          ? `<textarea id="wb-meeting-edit" class="wb-meeting-edit" data-wb="meeting-edit-field" data-id="${escapeHtml(item.id)}" rows="1" maxlength="2000" aria-label="Maddeyi düzenle">${escapeHtml(meetingEditSeed)}</textarea>`
          : `<button type="button" class="wb-meeting-text" data-wb="meeting-edit" data-id="${escapeHtml(item.id)}" title="Düzenle">${label}</button>`;
      const swap = `<button type="button" class="wb-meeting-swap" data-wb="meeting-swap" data-id="${escapeHtml(item.id)}" aria-label="${label}: ${decision ? "nota çevir" : "karara çevir"}" title="${decision ? "Nota çevir" : "Karara çevir"}"${meetingSaving ? " disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h13l-3-3M20 16H7l3 3"/></svg></button>`;
      const remove = `<button type="button" class="wb-meeting-delete" data-wb="meeting-delete" data-id="${escapeHtml(item.id)}" aria-label="${label}: sil" title="Sil"${meetingSaving ? " disabled" : ""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>`;
      return `<li class="wb-meeting-item is-${item.kind}${ticked ? " is-done" : ""}">${mark}${body}${swap}${remove}</li>`;
    };
    // Decisions, then notes, each under a small label; one writing line.
    const notes = items.filter((item) => item.kind === "note");
    // The decisions' progress is already in the card's head.
    const group = (label, list) =>
      list.length
        ? `<p class="wb-meeting-group">${label}</p><ol>${list.map(line).join("")}</ol>`
        : "";
    const editBefore = meetingItems.querySelector("#wb-meeting-edit");
    const caret =
      editBefore && document.activeElement === editBefore
        ? [editBefore.selectionStart, editBefore.selectionEnd]
        : null;
    setList(
      meetingItems,
      `${group("Kararlar", decisions)}${group("Notlar", notes)}`,
    );
    const edit = meetingItems.querySelector("#wb-meeting-edit");
    if (edit) {
      // Redrawn for another reason: what was typed and the caret come back.
      if (edit !== editBefore && editBefore) {
        edit.value = meetingEditDraft;
        if (caret && document.activeElement === edit)
          edit.setSelectionRange(caret[0], caret[1]);
      }
      fitMeetingEdit(edit);
    } else if (meetingEditId) {
      // The item went away elsewhere; there is nothing left to write over.
      meetingEditId = null;
      meetingEditDraft = "";
      meetingEditSeed = "";
    }
    if (!meetingEditId) meetingItems.scrollTop = meetingItems.scrollHeight;
    meetingKindButton.dataset.kind = meetingKind;
    meetingKindButton.textContent =
      meetingKind === "decision" ? "Karar" : "Not";
    meetingInput.placeholder =
      meetingKind === "decision"
        ? "Karar yaz, Enter ile ekle"
        : "Not yaz, Enter ile ekle";
    meetingInput.setAttribute(
      "aria-label",
      meetingKind === "decision" ? "Yeni karar" : "Yeni not",
    );
  }

  /** Save a change to one record the way the main window does. */
  function changeRecord(recordId, change, label) {
    if (!workspace || unavailable) return false;
    synchronize();
    const before = workspace.records;
    const record = before.find((item) => item.id === recordId);
    if (!record) {
      onMessage("Kayıt artık bulunamıyor.", "error");
      render();
      return false;
    }
    try {
      const updated = change(record);
      if (updated === record) return true;
      workspace.saveRecords(
        before.map((item) => (item.id === recordId ? updated : item)),
        label,
      );
      lastRaw = storage.getItem(storageKey);
      records = workspace.records;
      return true;
    } catch (failure) {
      synchronize();
      onMessage(
        failure?.name === "WorkspaceConflictError"
          ? "Kayıtlar başka bir pencerede değişti; yeniden deneyebilirsin."
          : failure?.message || "Kayıt kaydedilemedi.",
        "error",
      );
      return false;
    } finally {
      render();
    }
  }

  /** A picture pasted during a meeting is kept with the meeting. */
  async function onMeetingPaste(event) {
    const file = pastedImage(event);
    if (!file) return;
    event.preventDefault();
    const live = workspace && !unavailable ? liveMeeting(records) : null;
    if (!live) {
      onMessage("Resim, süren bir toplantıya eklenir.", "error");
      return;
    }
    let imageId;
    try {
      imageId = await saveImage(file);
    } catch (failure) {
      onMessage(failure?.message || "Resim eklenemedi.", "error");
      return;
    }
    // The picture belongs to the meeting it was pasted in, even if another
    // window ended or changed meetings meanwhile.
    changeRecord(
      live.id,
      (record) => attachImage(record, { id: imageId, from: "meeting" }),
      "Resim ekleme",
    );
  }

  /** A picture pasted into the work note is kept with the work. */
  async function onNotePaste(event) {
    const file = pastedImage(event);
    if (!file) return;
    event.preventDefault();
    const recordId = selected()?.entry.recordId;
    if (!recordId || !workspace || unavailable) {
      onMessage("Resim, çalışılan bir işe eklenir.", "error");
      return;
    }
    let imageId;
    try {
      imageId = await saveImage(file);
    } catch (failure) {
      onMessage(failure?.message || "Resim eklenemedi.", "error");
      return;
    }
    // The symbol beside the work counts it; ODAK shows the pictures.
    changeRecord(
      recordId,
      (record) => attachImage(record, { id: imageId, from: "work" }),
      "Resim ekleme",
    );
  }

  /** Save a change to the live meeting the way the main window does. */
  function changeLiveMeeting(change, label) {
    if (!workspace || unavailable || meetingSaving) return false;
    synchronize();
    const before = workspace.records;
    const live = liveMeeting(before);
    if (!live) {
      onMessage("Toplantı ODAK’ta bitirilmiş.", "error");
      render();
      return false;
    }
    try {
      meetingSaving = true;
      const updated = change(live);
      if (updated === live) return true;
      const next = before.map((item) => (item.id === live.id ? updated : item));
      const linked = syncActionLinks(before, next);
      workspace.saveRecords(
        cleanupMeetingContacts(stampWaitingClosures(before, linked)),
        label,
      );
      lastRaw = storage.getItem(storageKey);
      records = workspace.records;
      // A later change is not taken back by an earlier deletion's Geri al.
      hideMeetingUndo();
      return true;
    } catch (failure) {
      synchronize();
      onMessage(
        failure?.name === "WorkspaceConflictError"
          ? "Kayıtlar başka bir pencerede değişti. Güncel toplantı yüklendi; yeniden deneyebilirsin."
          : failure?.message || "Toplantı maddesi kaydedilemedi.",
        "error",
      );
      return false;
    } finally {
      meetingSaving = false;
      render();
    }
  }

  function fitMeetingEdit(edit) {
    edit.style.height = "auto";
    edit.style.height = `${edit.scrollHeight}px`;
  }

  function startMeetingEdit(id) {
    const item = meetingItemsOf(liveMeeting(records) || {}).find(
      (entry) => entry.id === id,
    );
    if (!item) return;
    meetingEditId = id;
    meetingEditDraft = item.text;
    meetingEditSeed = item.text;
    render();
    const edit = meetingItems.querySelector("#wb-meeting-edit");
    edit?.focus({ preventScroll: true });
    edit?.setSelectionRange(edit.value.length, edit.value.length);
  }

  /** Enter or leaving the box keeps the new words; Escape keeps the old. */
  function finishMeetingEdit(keep) {
    if (!meetingEditId) return;
    const id = meetingEditId;
    const text = meetingEditDraft.trim();
    meetingEditId = null;
    meetingEditDraft = "";
    const item = meetingItemsOf(liveMeeting(records) || {}).find(
      (entry) => entry.id === id,
    );
    if (keep && item && text && text !== item.text)
      changeLiveMeeting(
        (record) => editMeetingItem(record, id, text),
        "Toplantı maddesini düzenleme",
      );
    else render();
    [...meetingItems.querySelectorAll('[data-wb="meeting-edit"]')]
      .find((button) => button.dataset.id === id)
      ?.focus({ preventScroll: true });
  }

  function onMeetingEditKeydown(event) {
    if (event.target.id !== "wb-meeting-edit") return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      finishMeetingEdit(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finishMeetingEdit(false);
    }
  }

  function onMeetingEditInput(event) {
    if (event.target.id !== "wb-meeting-edit") return;
    meetingEditDraft = event.target.value;
    fitMeetingEdit(event.target);
  }

  function onMeetingEditFocusOut(event) {
    if (event.target.id !== "wb-meeting-edit" || !event.target.isConnected)
      return;
    // A redraw that keeps the box open keeps writing; leaving it saves.
    window.setTimeout(() => {
      if (document.activeElement?.id !== "wb-meeting-edit")
        finishMeetingEdit(true);
    }, 0);
  }

  function hideMeetingUndo() {
    window.clearTimeout(meetingUndoTimer);
    meetingUndoTimer = null;
    meetingUndoEntry = null;
    if (meetingUndoBar) meetingUndoBar.hidden = true;
  }

  function offerMeetingUndo() {
    if (!meetingUndoBar) return;
    window.clearTimeout(meetingUndoTimer);
    meetingUndoEntry = JSON.stringify(workspace.history.at(-1) ?? null);
    meetingUndoBar.hidden = false;
    meetingUndoTimer = window.setTimeout(hideMeetingUndo, 8000);
  }

  /** Takes back the widget's own deletion, and nothing saved after it. */
  function undoMeetingDelete() {
    const expected = meetingUndoEntry;
    hideMeetingUndo();
    if (!workspace || unavailable || !expected) return;
    synchronize();
    if (JSON.stringify(workspace.history.at(-1) ?? null) !== expected) {
      onMessage(
        "Silmeden sonra başka bir değişiklik kaydedildi; geri almak için ODAK’taki Geri al’ı kullan.",
        "error",
      );
      render();
      return;
    }
    try {
      workspace.undo();
      lastRaw = storage.getItem(storageKey);
      records = workspace.records;
    } catch (failure) {
      synchronize();
      onMessage(
        failure?.message || "Silinen madde geri getirilemedi.",
        "error",
      );
    }
    render();
    meetingInput.focus({ preventScroll: true });
  }

  function onMeetingSubmit(event) {
    event.preventDefault();
    const text = meetingInput.value.trim();
    if (!text) return;
    const kind = meetingKind;
    if (
      changeLiveMeeting(
        (record) => addMeetingItem(record, { kind, text }),
        kind === "decision" ? "Toplantı kararı ekleme" : "Toplantı notu ekleme",
      )
    )
      meetingInput.value = "";
    meetingInput.focus({ preventScroll: true });
  }

  function render() {
    if (destroyed) return;
    renderMeeting();
    renderReminders();
    renderJournal();
    const today = localDate();
    const current = unavailable ? null : selected();
    if (current) adoptEditor(current.entry);
    else if (!finishing) {
      // Its work finished or changed elsewhere: unsaved words go to Notes.
      if (editor?.dirty && workspace && !unavailable) rescueEditor();
      if (!editor?.dirty) {
        editor = null;
        finish = null;
      }
    }
    const working = Boolean(current && editor);
    root.dataset.mode = working ? "working" : "idle";
    // A paused work folds to a compact summary, like the sidebar work card.
    root.dataset.phase = working
      ? finish
        ? "finish"
        : current.entry.status
      : "idle";
    active.hidden = !working;
    idle.hidden = working;
    if (working) {
      const running = current.entry.status === "running";
      const finishingDraft = Boolean(finish);
      phase.textContent = finishingDraft
        ? "Sonuç kaydı"
        : running
          ? "Çalışıyor"
          : "Duraklatıldı";
      phase.dataset.phase = finishingDraft ? "finish" : current.entry.status;
      titleText.textContent = current.record.title;
      title.title = current.record.title;
      title.dataset.id = current.record.id;
      setList(
        headingJournal,
        `${journalButton(current.record)}${imageBadge(current.record)}`,
      );
      label.textContent = finishingDraft
        ? "Sonuç (isteğe bağlı)"
        : "Çalışma notu";
      note.placeholder = finishingDraft
        ? "Bu çalışmanın sonucunu yaz…"
        : "Çalışırken notlarını buraya yaz…";
      if (note.value !== editor.text) note.value = editor.text;
      note.disabled = finishing;
      error.textContent = editor.error;
      error.hidden = !editor.error;
      conflict.hidden = !editor.conflict;
      controls.hidden = finishingDraft;
      finishControls.hidden = !finishingDraft;
      toggle.dataset.state = running ? "running" : "paused";
      // Rewrite controls only when their state changes: replacing a pressed
      // button's content between mousedown and mouseup drops the click.
      if (toggle.dataset.rendered !== toggle.dataset.state) {
        toggle.innerHTML = `${running ? icons.pause : icons.resume}<span>${running ? "Duraklat" : "Devam et"}</span>`;
        toggle.dataset.rendered = toggle.dataset.state;
      }
      toggle.disabled = finishing;
      finishButton.disabled = finishing;
      saveButton.disabled = finishing || editor.conflict;
      const saveText = finishing ? "Kaydediliyor…" : "Kaydet ve bitir";
      if (saveButton.textContent !== saveText)
        saveButton.textContent = saveText;
    } else {
      idle.querySelector(".wb-idle-text").textContent =
        unavailable || "Şu an çalışılan iş yok. Aşağıdan birini başlat.";
    }
    const entries = store && !unavailable ? store.snapshot.entries : [];
    const busy = new Set(
      entries
        .filter((entry) => entry.status !== "finished")
        .map((entry) => entry.recordId),
    );
    const paused = entries
      .filter(
        (entry) =>
          entry.status === "paused" &&
          entry.recordId !== current?.entry.recordId &&
          openDaily(find(entry.recordId)) &&
          !journaled(find(entry.recordId), entry.sessionId),
      )
      .sort(
        (a, b) =>
          b.updatedAt - a.updatedAt || a.recordId.localeCompare(b.recordId),
      );
    pausedSection.hidden = !paused.length;
    setList(
      pausedList,
      paused
        .map((entry) => row(find(entry.recordId), "resume", today, entry))
        .join(""),
    );
    // While a work runs the note gets the room; once paused, another can start.
    const browsing = !working || current.entry.status !== "running";
    const upcoming =
      browsing && !finish ? upcomingWork(records, busy, today) : [];
    upcomingSection.hidden = !upcoming.length;
    setList(
      upcomingList,
      upcoming.map((record) => row(record, "start", today)).join(""),
    );
  }

  function refresh() {
    if (destroyed) return;
    synchronize();
    render();
  }

  function onReminderClick(event) {
    const control = event.target.closest?.("[data-wb]");
    if (!control || !reminderStrip?.contains(control) || control.disabled)
      return;
    const action = {
      "reminder-done": "done",
      "reminder-hour": "hour",
      "reminder-tomorrow": "tomorrow",
    }[control.dataset.wb];
    if (action)
      answerReminder(
        control.dataset.id,
        action,
        control.closest("[data-remind-at]")?.dataset.remindAt,
      );
  }

  function onClick(event) {
    const control = event.target.closest?.("[data-wb]");
    if (!control || !root.contains(control) || control.disabled) return;
    const action = control.dataset.wb;
    if (action === "meeting-start") {
      startMeeting(control.dataset.id);
      return;
    }
    if (action === "outlook-start") {
      startOutlookMeeting(control.dataset.id);
      return;
    }
    if (action === "image-open") {
      // ODAK opens the picture large; the widget stays as it is.
      onOpenRecord(`image:${control.dataset.id}:${control.dataset.imageId}`);
      return;
    }
    if (action === "meeting-kind") {
      meetingKind = meetingKind === "decision" ? "note" : "decision";
      render();
      meetingInput.focus({ preventScroll: true });
      return;
    }
    if (action === "meeting-toggle") {
      changeLiveMeeting(
        (record) => toggleMeetingItem(record, control.dataset.id),
        "Toplantı kararını tikleme",
      );
      [...meetingItems.querySelectorAll('[data-wb="meeting-toggle"]')]
        .find((item) => item.dataset.id === control.dataset.id)
        ?.focus({ preventScroll: true });
      return;
    }
    if (action === "meeting-edit") {
      if (meetingEditId && meetingEditId !== control.dataset.id)
        finishMeetingEdit(true);
      startMeetingEdit(control.dataset.id);
      return;
    }
    if (action === "meeting-swap") {
      // A decision becomes a note and back; it moves to the other group.
      const id = control.dataset.id;
      if (meetingEditId === id) finishMeetingEdit(true);
      const live = liveMeeting(records);
      const item = meetingItemsOf(live).find((entry) => entry.id === id);
      if (!item) return;
      const kind = item.kind === "decision" ? "note" : "decision";
      changeLiveMeeting(
        (record) => setMeetingItemKind(record, id, kind),
        kind === "note" ? "Kararı nota çevirme" : "Notu karara çevirme",
      );
      [...meetingItems.querySelectorAll('[data-wb="meeting-swap"]')]
        .find((button) => button.dataset.id === id)
        ?.focus({ preventScroll: true });
      return;
    }
    if (action === "meeting-delete") {
      const id = control.dataset.id;
      if (meetingEditId === id) {
        meetingEditId = null;
        meetingEditDraft = "";
      }
      if (
        changeLiveMeeting(
          (record) => removeMeetingItem(record, id),
          "Toplantı maddesini silme",
        )
      )
        offerMeetingUndo();
      meetingInput.focus({ preventScroll: true });
      return;
    }
    if (action === "meeting-undo") {
      undoMeetingDelete();
      return;
    }
    if (action === "meeting-end") {
      changeLiveMeeting((record) => {
        const { liveSince: _, ...rest } = record;
        return { ...rest, updatedAt: new Date().toISOString() };
      }, "Toplantıyı bitirme");
      return;
    }
    if (action === "open" || action === "edit")
      onOpenRecord(control.dataset.id);
    else if (action === "journal") {
      journalId = control.dataset.id;
      render();
      root
        .querySelector('[data-wb="journal-close"]')
        .focus({ preventScroll: true });
    } else if (action === "journal-close") {
      const id = journalId;
      journalId = null;
      render();
      [...root.querySelectorAll('[data-wb="journal"]')]
        .find((item) => item.dataset.id === id)
        ?.focus({ preventScroll: true });
    } else if (action === "start" || action === "resume")
      start(control.dataset.id);
    else if (action === "toggle") toggleRunning();
    else if (action === "finish") beginFinish();
    else if (action === "finish-cancel") cancelFinish();
    else if (action === "finish-save") completeFinish();
    else if (action === "use-current" && editor) {
      store.synchronize();
      const latest = store.get(editor.recordId);
      editor.text = draftText(latest);
      editor.expected = editor.text;
      editor.dirty = false;
      editor.conflict = false;
      editor.remote = null;
      editor.error = "";
      render();
    } else if (action === "save-local" && editor) {
      store.synchronize();
      editor.expected = draftText(store.get(editor.recordId));
      editor.conflict = false;
      editor.dirty = true;
      flush();
    }
  }

  function onInput(event) {
    if (event.target !== note || !editor || finishing) return;
    editor.text = note.value;
    editor.dirty = editor.text !== editor.expected;
    if (editor.dirty) scheduleSave();
  }

  function onKeydown(event) {
    if (destroyed || root.hidden || event.defaultPrevented) return;
    // In the meeting's writing line ↑ and ↓ switch decision and note.
    if (
      event.target === meetingInput &&
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.isComposing
    ) {
      event.preventDefault();
      meetingKind = meetingKind === "decision" ? "note" : "decision";
      render();
      return;
    }
    // The work keys act only where the work is shown, not in the agenda or
    // in a meeting's lines.
    const view = root.closest(".widget-shell")?.dataset.view;
    if (view && view !== "work") return;
    const key = event.key.toLowerCase();
    const plain = !event.shiftKey && !event.altKey && !event.metaKey;
    if (event.ctrlKey && plain && key === "p") {
      event.preventDefault();
      toggleRunning();
      return;
    }
    if (event.ctrlKey && plain && event.key === "Enter") {
      event.preventDefault();
      if (finish) completeFinish();
      else beginFinish();
      return;
    }
    if (journalId && event.key === "Escape") {
      event.preventDefault();
      journalId = null;
      render();
      return;
    }
    if (event.target !== note || event.isComposing || event.keyCode === 229)
      return;
    if (finish && event.key === "Escape") {
      event.preventDefault();
      cancelFinish();
    } else if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      // Like the main note: Enter never sends; Shift+Enter adds a line.
      event.preventDefault();
      if (finish) completeFinish();
    }
  }

  function onBlur(event) {
    if (event.target === note) flush();
  }

  // The Outlook meetings marked "not going" in ODAK's main window.
  function skippedMeetings() {
    try {
      return readSkippedMeetings(window.localStorage);
    } catch {
      return new Set();
    }
  }

  function onSkippedStorage(event) {
    if (event.key === OUTLOOK_SKIPPED_KEY && !destroyed) render();
  }

  function destroy() {
    if (destroyed) return;
    window.clearTimeout(meetingUndoTimer);
    // Closing the widget never loses words that could not be saved.
    if (!flush() && editor?.dirty) rescueEditor();
    try {
      store?.stopOwner();
    } catch {
      /* The saved context stays as it is. */
    }
    destroyed = true;
    window.clearTimeout(saveTimer);
    root.removeEventListener("click", onClick);
    meetingForm?.removeEventListener("submit", onMeetingSubmit);
    window.clearInterval(meetingTimer);
    reminderStrip?.removeEventListener("click", onReminderClick);
    note.removeEventListener("input", onInput);
    note.removeEventListener("blur", onBlur);
    document.removeEventListener("keydown", onKeydown, true);
    window.removeEventListener("storage", onSkippedStorage);
    outlook.stop();
    bell?.destroy();
  }

  setup();
  const bellButton = document.getElementById("widget-reminder-button");
  if (bellButton)
    try {
      // Due ones are answered here; ones set for later are edited in ODAK.
      bell = createReminderBell({
        root: document.body,
        button: bellButton,
        getNotes: () => (workspace && !unavailable ? workspace.notes : []),
        onSaveNotes: saveBellNotes,
        onError: (message) => onMessage(message, "error"),
      });
    } catch {
      bellButton.hidden = true;
    }
  root.addEventListener("click", onClick);
  meetingForm?.addEventListener("submit", onMeetingSubmit);
  meeting?.addEventListener("paste", onMeetingPaste);
  meetingItems?.addEventListener("keydown", onMeetingEditKeydown);
  meetingItems?.addEventListener("input", onMeetingEditInput);
  meetingItems?.addEventListener("focusout", onMeetingEditFocusOut);
  const meetingTimer = window.setInterval(() => {
    if (!meeting || meeting.hidden) return;
    // A meeting left running ends by itself; the widget goes back to work.
    if (!liveMeeting(records)) render();
    else if (meetingTime.dateTime)
      meetingTime.textContent = liveDuration(meetingTime.dateTime);
  }, 30000);
  reminderStrip?.addEventListener("click", onReminderClick);
  note.addEventListener("paste", onNotePaste);
  note.addEventListener("input", onInput);
  note.addEventListener("blur", onBlur);
  document.addEventListener("keydown", onKeydown, true);
  window.addEventListener("storage", onSkippedStorage);
  render();
  return {
    refresh,
    destroy,
    get working() {
      return root.dataset.mode === "working";
    },
    /** Pause or resume the current work (the folded strip's button). */
    toggle: () => toggleRunning(),
  };
}
