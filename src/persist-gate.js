/*
 * Kalıcı depolama: without it the browser may clear ODAK's records and
 * pictures when the disk runs low. On opening, ODAK asks the browser for it;
 * when the browser does not give it, a window says so and work goes on only
 * after a choice: try again, or go on without it (asked again the next day).
 */
import "./app-confirm.css";

export const PERSIST_LATER_KEY = "is-takip-v1-persist-later";

/** What to say when the browser does not keep the data: a bookmark makes
 * Chrome and Edge keep it (⌘D on a Mac). */
export function refusedText(nav = globalThis.navigator) {
  const mac = /Mac/i.test(nav?.platform || nav?.userAgent || "");
  return `Tarayıcı izin vermedi. ODAK’ı yer imlerine ekle (${mac ? "⌘D" : "Ctrl+D"}), sonra yeniden dene.`;
}

/** Asks the browser to keep ODAK's data; true when it is kept. */
export async function keepStorage(nav = globalThis.navigator) {
  try {
    if (await nav?.storage?.persisted?.()) return true;
    return Boolean(await nav?.storage?.persist?.());
  } catch {
    return false;
  }
}

export function createPersistGate({
  root,
  nav = globalThis.navigator,
  storage = globalThis.localStorage,
  today = () => new Date().toISOString().slice(0, 10),
  onKept = () => {},
}) {
  const document = root.ownerDocument;

  const laterToday = () => {
    try {
      return (storage.getItem(PERSIST_LATER_KEY) || "") >= today();
    } catch {
      return false;
    }
  };

  /** Opens the window when the data is not kept; resolves once chosen. */
  async function run() {
    // Automated browsers (the tests) never get it; they are not asked.
    if (nav?.webdriver) return "skipped";
    const state = await nav?.storage?.persisted?.().catch(() => null);
    // A browser without the question has nothing to choose.
    if (state !== false) return state ? "kept" : "skipped";
    if (await keepStorage(nav)) {
      onKept();
      return "kept";
    }
    if (laterToday()) return "later";
    return ask();
  }

  function ask() {
    const dialog = document.createElement("dialog");
    dialog.id = "persist-gate";
    dialog.className = "modal app-confirm-dialog persist-gate";
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-labelledby", "persist-gate-title");
    dialog.setAttribute("aria-describedby", "persist-gate-message");
    dialog.innerHTML = `<div class="modal-header"><h2 id="persist-gate-title">Kalıcı depolama kapalı</h2></div><div class="modal-body"><p id="persist-gate-message">Bilgisayarın diski dolarsa tarayıcı ODAK’taki kayıtları ve resimleri silebilir. Kalıcı depolama bunu önler.</p><p class="persist-gate-status" role="status"></p></div><div class="modal-footer"><button type="button" class="btn" data-persist="later">Açmadan devam et</button><button type="button" class="btn primary" data-persist="keep">Kalıcı depolamayı aç</button></div>`;
    root.append(dialog);
    const status = dialog.querySelector(".persist-gate-status");
    const keep = dialog.querySelector('[data-persist="keep"]');
    return new Promise((resolve) => {
      let settled = false;
      const finish = (choice) => {
        settled = true;
        if (dialog.open) dialog.close();
        dialog.remove();
        resolve(choice);
      };
      // Neither Escape nor a click outside closes it: a choice is needed.
      // Where the browser closes it anyway (an Escape before any click),
      // it opens again.
      dialog.addEventListener("cancel", (event) => event.preventDefault());
      dialog.addEventListener("close", () => {
        if (settled || !dialog.isConnected) return;
        dialog.showModal();
        keep.focus({ preventScroll: true });
      });
      dialog.addEventListener("click", async (event) => {
        const button = event.target.closest?.("[data-persist]");
        if (!button || button.disabled) return;
        if (button.dataset.persist === "later") {
          try {
            storage.setItem(PERSIST_LATER_KEY, today());
          } catch {
            /* It is asked again next time. */
          }
          finish("later");
          return;
        }
        keep.disabled = true;
        const kept = await keepStorage(nav);
        keep.disabled = false;
        if (kept) {
          onKept();
          finish("kept");
          return;
        }
        status.textContent = refusedText(nav);
        keep.textContent = "Yeniden dene";
        keep.focus({ preventScroll: true });
      });
      dialog.showModal();
      keep.focus({ preventScroll: true });
    });
  }

  return { run, ask };
}
