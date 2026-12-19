/*
 * Keeping the records safe. With Kalıcı depolama the browser never clears
 * ODAK's data when the disk runs low; Chrome seldom gives it to a page opened
 * from a file (ODAK.cmd), so there the daily backup folder is what keeps the
 * records. On opening, ODAK asks the browser for Kalıcı depolama silently;
 * when it is not given and the daily backup cannot be written either (no
 * folder yet, or Chrome asks for the folder again after a restart), a window
 * offers the one click that fixes it. Work goes on only after a choice; "not
 * now" is asked again the next day.
 */
import "./app-confirm.css";

export const PERSIST_LATER_KEY = "is-takip-v1-persist-later";

/** What to say when the browser does not keep the data. */
export function refusedText() {
  return "Tarayıcı kalıcı depolamaya izin vermedi. Günlük yedek klasörü kayıtları korur.";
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

// What the window says and offers for each state of the daily backup.
const OFFERS = {
  none: {
    message:
      "Tarayıcı kalıcı depolamaya izin vermiyor; disk dolarsa kayıtlar silinebilir. Kayıtlar her gün bir klasöre (ör. OneDrive) yedeklensin.",
    action: "choose",
    label: "Yedek klasörü seç",
  },
  prompt: {
    message:
      "Günlük yedek “{name}” klasörüne yazılamıyor: Chrome klasör iznini yeniden istiyor.",
    action: "allow",
    label: "İzin ver",
  },
  // Opened by ODAK.cmd, but its backup helper does not answer.
  "helper-missing": {
    message:
      "Yedek yardımcısı (ODAK-Yedek.ps1) çalışmıyor, günlük yedek alınamıyor. ODAK’ı kapatıp ODAK.cmd ile yeniden aç; dosya TAKIP.html ile aynı klasörde olmalı.",
    action: "retry",
    label: "Yeniden dene",
  },
  unsupported: {
    message:
      "Tarayıcı kalıcı depolamaya izin vermiyor; disk dolarsa kayıtlar silinebilir. Günün yedeği her gün İndirilenler’e insin.",
    action: "downloads-on",
    label: "Günlük yedeği aç",
  },
};

export function createPersistGate({
  root,
  nav = globalThis.navigator,
  storage = globalThis.localStorage,
  today = () => new Date().toISOString().slice(0, 10),
  // { state: "ok" | "none" | "prompt" | "unsupported", name }
  checkBackup = async () => ({ state: "none" }),
  onBackupAction = async () => {},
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

  /** Opens the window when the records are not kept safe; resolves once
   * chosen. */
  async function run() {
    // Automated browsers (the tests) are not asked.
    if (nav?.webdriver) return "skipped";
    const state = await nav?.storage?.persisted?.().catch(() => null);
    // A browser without the question has nothing to choose.
    if (state !== false) return state ? "kept" : "skipped";
    if (await keepStorage(nav)) {
      onKept();
      return "kept";
    }
    const backup = await checkBackup().catch(() => ({ state: "none" }));
    if (!OFFERS[backup?.state]) return "backup";
    if (laterToday()) return "later";
    return ask(backup);
  }

  function ask(backup) {
    let offer = OFFERS[backup.state];
    const dialog = document.createElement("dialog");
    dialog.id = "persist-gate";
    dialog.className = "modal app-confirm-dialog persist-gate";
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-labelledby", "persist-gate-title");
    dialog.setAttribute("aria-describedby", "persist-gate-message");
    dialog.innerHTML = `<div class="modal-header"><h2 id="persist-gate-title">Kayıtların korunması</h2></div><div class="modal-body"><p id="persist-gate-message"></p><p class="persist-gate-status" role="status"></p></div><div class="modal-footer"><button type="button" class="btn" data-persist="later">Şimdilik devam et</button><button type="button" class="btn primary" data-persist="act"></button></div>`;
    root.append(dialog);
    const message = dialog.querySelector("#persist-gate-message");
    const status = dialog.querySelector(".persist-gate-status");
    const act = dialog.querySelector('[data-persist="act"]');
    const paint = (current) => {
      offer = OFFERS[current.state];
      message.textContent = offer.message.replace(
        "{name}",
        current.name || "yedek",
      );
      act.textContent = offer.label;
    };
    paint(backup);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (choice) => {
        settled = true;
        clearInterval(watch);
        if (dialog.open) dialog.close();
        dialog.remove();
        resolve(choice);
      };
      // Neither Escape nor a click outside closes it: a choice is needed.
      // Where the browser closes it anyway (an Escape before any click),
      // it opens again.
      dialog.addEventListener("cancel", (event) => event.preventDefault());
      // While it is open the backup may start working by itself (the helper
      // answers late, after its first-run folder picker): it then closes.
      const watch = setInterval(async () => {
        if (settled || act.disabled) return;
        const now = await checkBackup().catch(() => null);
        if (!settled && now && !OFFERS[now.state]) finish("backup");
      }, 3000);
      dialog.addEventListener("close", () => {
        if (settled || !dialog.isConnected) return;
        dialog.showModal();
        act.focus({ preventScroll: true });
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
        // The click itself lets Chrome show its folder picker or prompt.
        act.disabled = true;
        await Promise.resolve(onBackupAction(offer.action)).catch(() => {});
        const now = await checkBackup().catch(() => ({ state: "none" }));
        act.disabled = false;
        if (!OFFERS[now?.state]) {
          finish("backup");
          return;
        }
        paint(now);
        status.textContent = "Olmadı; yeniden dene.";
        act.focus({ preventScroll: true });
      });
      dialog.showModal();
      act.focus({ preventScroll: true });
    });
  }

  return { run, ask };
}
