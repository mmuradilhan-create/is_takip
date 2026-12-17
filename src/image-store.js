/*
 * The browser side of record pictures: a store in IndexedDB (much larger
 * than localStorage and shared by the main window and the widget), reading a
 * pasted picture, small pictures that fill in by themselves, a viewer to look
 * at, copy, download or take away a picture, and the backup's copy of them.
 */
import { newImageId, recordImages, validImageId } from "./record-images.js";

const DB_NAME = "odak-images";
const STORE = "images";
// A picture larger than this is scaled down before it is kept.
const MAX_BYTES = 2.5 * 1024 * 1024;
const MAX_SIDE = 2560;
// One that stays larger than this (it could not be scaled) is refused.
const MAX_KEPT_BYTES = 20 * 1024 * 1024;
// Pictures the browser shows as they are; others (e.g. SVG) are refused.
const KINDS = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
]);

let opening = null;
const urls = new Map();

function openStore(owner = globalThis) {
  if (!owner.indexedDB)
    return Promise.reject(new Error("Bu tarayıcı resimleri saklayamıyor."));
  if (opening) return opening;
  const pending = new Promise((resolve, reject) => {
    const request = owner.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE))
        request.result.createObjectStore(STORE, { keyPath: "id" });
    };
    request.onsuccess = () => {
      const db = request.result;
      // Chrome may close the store (site data cleared, low disk); the next
      // use opens it again instead of failing until a reload.
      const forget = () => {
        if (opening === pending) opening = null;
      };
      db.onclose = forget;
      db.onversionchange = () => {
        db.close();
        forget();
      };
      resolve(db);
    };
    request.onerror = () => {
      if (opening === pending) opening = null;
      reject(request.error || new Error("Resim deposu açılamadı."));
    };
  });
  opening = pending;
  return pending;
}

/** The browser's own (English) storage errors, said in Turkish. */
function storeError(error, fallback) {
  if (error?.name === "QuotaExceededError")
    return new Error(
      "Resim deposu dolu. Bazı resimleri kaldırıp yeniden dene.",
    );
  if (error?.name === "InvalidStateError")
    return new Error("Resim deposu kapandı; yeniden dene.");
  return error instanceof Error ? error : new Error(fallback);
}

function run(mode, work, retried = false) {
  return openStore().then((db) => {
    let transaction;
    try {
      transaction = db.transaction(STORE, mode);
    } catch (error) {
      // A store closed behind our back: open it again, once.
      if (error?.name === "InvalidStateError" && !retried) {
        opening = null;
        return run(mode, work, true);
      }
      throw storeError(error, "Resim deposu açılamadı.");
    }
    return new Promise((resolve, reject) => {
      const store = transaction.objectStore(STORE);
      let result;
      Promise.resolve(work(store, (value) => (result = value))).catch(reject);
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () =>
        reject(storeError(transaction.error, "Resim deposu yazılamadı."));
      transaction.onabort = () =>
        reject(storeError(transaction.error, "Resim deposu yazılamadı."));
    });
  });
}

const request = (operation) =>
  new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });

/** A large screenshot is scaled to fit MAX_SIDE and kept as JPEG. */
async function prepare(blob) {
  if (blob.size <= MAX_BYTES || typeof createImageBitmap !== "function")
    return blob;
  try {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();
    const smaller = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.9),
    );
    return smaller && smaller.size < blob.size ? smaller : blob;
  } catch {
    return blob;
  }
}

/** Keeps a picture and gives its new id. */
export async function saveImage(blob) {
  if (!(blob instanceof Blob) || !KINDS.has(blob.type))
    throw new Error("Yalnız PNG, JPEG, GIF, WebP ya da BMP resim eklenebilir.");
  const kept = await prepare(blob);
  if (kept.size > MAX_KEPT_BYTES)
    throw new Error("Resim çok büyük; en fazla 20 MB olabilir.");
  const id = newImageId();
  await run("readwrite", (store) =>
    store.put({
      id,
      blob: kept,
      type: kept.type || "image/png",
      size: kept.size,
      createdAt: new Date().toISOString(),
    }),
  );
  return id;
}

// Where a picture the browser no longer has can be read back from (the
// daily backup's folder); set by the main window.
let recover = null;
export function setImageRecovery(read) {
  recover = typeof read === "function" ? read : null;
}

function readStored(id) {
  return run("readonly", (store, done) =>
    request(store.get(id)).then((entry) => done(entry || null)),
  );
}

/** A kept picture; one the browser lost comes back from the backup folder
 * when that folder can be read, and is kept again. */
export async function readImage(id) {
  const entry = await readStored(id);
  if (entry || !recover) return entry;
  const found = await Promise.resolve(recover(id)).catch(() => null);
  if (!found?.blob) return null;
  await storeImages([found]).catch(() => {});
  return found;
}

/** The ids among these the browser does not keep. */
export function missingImageIds(ids) {
  const wanted = [...new Set(ids)];
  if (!wanted.length) return Promise.resolve([]);
  return run("readonly", (store, done) =>
    Promise.all(wanted.map((id) => request(store.getKey(id)))).then((keys) =>
      done(wanted.filter((_, index) => keys[index] === undefined)),
    ),
  );
}

export async function imageUrl(id) {
  if (urls.has(id)) return urls.get(id);
  const entry = await readImage(id);
  if (!entry?.blob) throw new Error("Resim bulunamadı.");
  const url = URL.createObjectURL(entry.blob);
  urls.set(id, url);
  return url;
}

/**
 * The first picture in a paste, or null when it holds none. A paste that
 * also carries text (Excel cells, Word) is text: it pastes as usual.
 */
export function pastedImage(event) {
  const data = event?.clipboardData;
  const items = data?.items;
  if (!items) return null;
  if (String(data.getData?.("text/plain") || "").trim()) return null;
  for (const item of items)
    if (item.kind === "file" && item.type.startsWith("image/"))
      return item.getAsFile();
  return null;
}

/** Fills every not yet shown <img data-odak-image> under root. */
export function hydrateImages(root) {
  for (const image of root.querySelectorAll(
    "img[data-odak-image]:not([data-loaded])",
  )) {
    image.dataset.loaded = "pending";
    imageUrl(image.dataset.odakImage)
      .then((url) => {
        image.src = url;
        image.dataset.loaded = "true";
      })
      .catch(() => {
        image.dataset.loaded = "missing";
        image.closest("[data-image-tile]")?.classList.add("is-missing");
      });
  }
}

/** Fills pictures as they appear anywhere under root. */
export function watchImages(root) {
  hydrateImages(root);
  const observer = new MutationObserver(() => hydrateImages(root));
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}

/** A row of small pictures that open the viewer. */
export function imageStripMarkup(record, { label = "Resimler" } = {}) {
  const images = recordImages(record);
  if (!images.length) return "";
  const esc = (value) =>
    String(value).replace(
      /[&<>"']/g,
      (character) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[character],
    );
  return `<div class="record-image-strip" role="group" aria-label="${esc(label)}">${images
    .map(
      (entry, index) =>
        `<button type="button" class="record-image-tile" data-image-tile data-action="image-view" data-id="${esc(record.id)}" data-image-id="${esc(entry.id)}" aria-label="${esc(label)}: ${index + 1}. resmi aç"><img data-odak-image="${esc(entry.id)}" alt=""></button>`,
    )
    .join("")}</div>`;
}

const toBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/**
 * The pictures the backup carries: those its records point to. Each comes
 * back as its own JSON text, so a large backup is never one huge string;
 * `missing` counts those that could not be read.
 */
export async function exportImages(ids) {
  const images = [];
  let missing = 0;
  let size = 0;
  for (const id of new Set(ids)) {
    const entry = await readImage(id).catch(() => null);
    if (!entry?.blob) {
      missing++;
      continue;
    }
    const text = JSON.stringify({
      id,
      type: entry.type || entry.blob.type || "image/png",
      createdAt: entry.createdAt,
      data: await toBase64(entry.blob),
    });
    size += text.length;
    images.push(text);
  }
  return { images, missing, size };
}

/** Reads a backup's pictures; throws before anything is stored. */
export function imagesFromBackup(value) {
  if (value == null) return [];
  if (!Array.isArray(value))
    throw new Error("Yedekteki resimler geçersiz. Kayıtlar değiştirilmedi.");
  return value.map((entry) => {
    if (
      !entry ||
      !validImageId(entry.id) ||
      typeof entry.data !== "string" ||
      typeof entry.type !== "string" ||
      !entry.type.startsWith("image/")
    )
      throw new Error("Yedekteki resimler geçersiz. Kayıtlar değiştirilmedi.");
    const bytes = Uint8Array.from(atob(entry.data), (char) =>
      char.charCodeAt(0),
    );
    return {
      id: entry.id,
      blob: new Blob([bytes], { type: entry.type }),
      type: entry.type,
      size: bytes.length,
      // Kept as of now: the day's grace then covers a restore while another
      // window clears unused pictures.
      createdAt: new Date().toISOString(),
    };
  });
}

export function storeImages(entries) {
  if (!entries.length) return Promise.resolve();
  return run("readwrite", (store) => {
    for (const entry of entries) store.put(entry);
  });
}

/**
 * Takes away stored pictures nothing points to any more: not a record, not
 * an Undo step. A day's grace keeps a picture another window just added.
 */
export async function forgetUnusedImages(
  keep,
  { olderThanMs = 86400000 } = {},
) {
  const limit = Date.now() - olderThanMs;
  return run("readwrite", (store, done) =>
    request(store.getAll()).then((entries) => {
      let removed = 0;
      for (const entry of entries)
        if (!keep.has(entry.id) && Date.parse(entry.createdAt) < limit) {
          store.delete(entry.id);
          removed++;
        }
      done(removed);
    }),
  );
}

/** How many pictures are kept, and how much room they take. */
export function imageUsage(only = null) {
  // One entry at a time: thousands of pictures are never held at once.
  // With `only`, just those pictures (the ones the records use) count.
  return run("readonly", (store, done) => {
    let count = 0;
    let bytes = 0;
    const cursor = store.openCursor();
    return new Promise((resolve, reject) => {
      cursor.onsuccess = () => {
        const current = cursor.result;
        if (!current) {
          done({ count, bytes });
          resolve();
          return;
        }
        if (!only || only.has(current.value?.id)) {
          count++;
          bytes +=
            Number(current.value?.size) || current.value?.blob?.size || 0;
        }
        current.continue();
      };
      cursor.onerror = () => reject(cursor.error);
    });
  });
}

/** Puts a picture on the clipboard; the clipboard takes PNG. */
async function copyToClipboard(id) {
  const entry = await readImage(id);
  if (!entry?.blob) throw new Error("Resim bulunamadı.");
  let blob = entry.blob;
  if (blob.type !== "image/png") {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d").drawImage(bitmap, 0, 0);
    blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

async function download(id, name) {
  const entry = await readImage(id);
  if (!entry?.blob) throw new Error("Resim bulunamadı.");
  const extension = (entry.type.split("/")[1] || "png").replace("jpeg", "jpg");
  const url = URL.createObjectURL(entry.blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}.${extension}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const closeIcon =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>';

/**
 * One viewer for every window: a record's pictures one at a time, with
 * ← → between them, Kopyala, İndir and Kaldır (which Undo brings back).
 */
export function createImageViewer({
  root,
  getRecords,
  onRemove = () => false,
  onMessage = () => {},
}) {
  const document = root.ownerDocument;
  const dialog = document.createElement("dialog");
  dialog.id = "image-viewer";
  dialog.className = "modal image-viewer";
  dialog.setAttribute("aria-label", "Resim");
  root.append(dialog);
  let recordId = null;
  let imageId = null;
  let trigger = null;
  let triggerKey = "";

  const record = () => getRecords().find((item) => item.id === recordId);

  function render() {
    const current = record();
    const images = recordImages(current);
    const index = images.findIndex((entry) => entry.id === imageId);
    if (!current || index < 0) {
      close();
      return;
    }
    const entry = images[index];
    const when = new Date(entry.addedAt).toLocaleString("tr-TR", {
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
    });
    const from = { work: "Çalışırken", note: "Notta", meeting: "Toplantıda" }[
      entry.from
    ];
    const esc = (value) =>
      String(value).replace(
        /[&<>"']/g,
        (character) =>
          ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
          })[character],
      );
    // With several pictures: big steps on the picture's edges and a strip
    // of all of them below, the open one marked; a click opens another.
    const several = images.length > 1;
    const steps = several
      ? `<button type="button" class="image-viewer-step is-previous" data-viewer="previous" aria-label="Önceki resim"${index === 0 ? " disabled" : ""}>‹</button><button type="button" class="image-viewer-step is-next" data-viewer="next" aria-label="Sonraki resim"${index === images.length - 1 ? " disabled" : ""}>›</button>`
      : "";
    const film = several
      ? `<div class="image-viewer-film"><span class="image-viewer-count" aria-live="polite">${index + 1} / ${images.length}</span><div class="image-viewer-thumbs" role="group" aria-label="Bütün resimler">${images
          .map(
            (item, position) =>
              `<button type="button" class="image-viewer-thumb${position === index ? " is-current" : ""}" data-viewer="pick" data-image-id="${esc(item.id)}" aria-label="${position + 1}. resim"${position === index ? ' aria-current="true"' : ""}><img data-odak-image="${esc(item.id)}" alt=""></button>`,
          )
          .join("")}</div></div>`
      : "";
    dialog.innerHTML = `<div class="modal-header"><div class="image-viewer-heading"><h2>${esc(current.title)}</h2><p>${esc(from)} · ${esc(when)}</p></div><button type="button" class="close-modal" data-viewer="close" aria-label="Pencereyi kapat">${closeIcon}</button></div><div class="image-viewer-body"><div class="image-viewer-stage"><img data-odak-image="${esc(entry.id)}" alt="${esc(current.title)}: resim ${index + 1}">${steps}</div>${film}</div><div class="modal-footer"><button type="button" class="btn danger-text" data-viewer="remove">Kaldır</button><span class="image-viewer-spacer"></span><button type="button" class="btn" data-viewer="copy">Kopyala</button><button type="button" class="btn" data-viewer="download">İndir</button><button type="button" class="btn primary" data-viewer="close">Kapat</button></div>`;
    dialog
      .querySelector(".image-viewer-thumb.is-current")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    hydrateImages(dialog);
  }

  /** Focus on the wanted control, or one that can take it. */
  function focusIn(selector) {
    const wanted = selector ? dialog.querySelector(selector) : null;
    (wanted && !wanted.disabled
      ? wanted
      : dialog.querySelector(".image-viewer-thumb.is-current") ||
        dialog.querySelector('.modal-footer [data-viewer="close"]')
    )?.focus({ preventScroll: true });
  }

  function open(id, picture, from = null) {
    recordId = id;
    imageId = picture;
    trigger = from;
    // Where focus goes back: found again if the page redrew meanwhile.
    triggerKey = from
      ? `[data-action="${from.dataset.action || ""}"][data-id="${from.dataset.id || ""}"][data-image-id="${from.dataset.imageId || ""}"]`
      : "";
    render();
    if (recordId === null) return;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('.modal-footer [data-viewer="close"]')?.focus({
      preventScroll: true,
    });
  }

  function close() {
    if (dialog.open) dialog.close();
    recordId = null;
    imageId = null;
    const back = trigger?.isConnected
      ? trigger
      : triggerKey
        ? root.ownerDocument.querySelector(triggerKey)
        : null;
    back?.focus({ preventScroll: true });
    trigger = null;
    triggerKey = "";
  }

  function step(delta) {
    const images = recordImages(record());
    const index = images.findIndex((entry) => entry.id === imageId);
    const next = images[index + delta];
    if (!next) return;
    imageId = next.id;
    render();
    focusIn(`[data-viewer="${delta < 0 ? "previous" : "next"}"]`);
  }

  async function act(action, control) {
    const current = record();
    try {
      if (action === "close") close();
      else if (action === "pick") {
        imageId = control.dataset.imageId;
        render();
        dialog
          .querySelector(".image-viewer-thumb.is-current")
          ?.focus({ preventScroll: true });
      } else if (action === "previous") step(-1);
      else if (action === "next") step(1);
      else if (action === "copy") {
        await copyToClipboard(imageId);
        onMessage("Resim panoya kopyalandı.");
      } else if (action === "download")
        await download(imageId, `${current?.title || "resim"}`.slice(0, 60));
      else if (action === "remove") {
        const images = recordImages(current);
        const index = images.findIndex((entry) => entry.id === imageId);
        const neighbour = images[index + 1] || images[index - 1];
        const removing = imageId;
        // The neighbour is the open picture before saving: the save tells
        // the viewer about the change, and it must not close for it.
        if (neighbour) imageId = neighbour.id;
        if (await onRemove(recordId, removing)) {
          if (neighbour) {
            render();
            focusIn(null);
          } else close();
        } else imageId = removing;
      }
    } catch (error) {
      onMessage(error?.message || "Resim işlenemedi.", true);
    }
  }

  dialog.addEventListener("click", (event) => {
    const control = event.target.closest?.("[data-viewer]");
    if (control && !control.disabled) void act(control.dataset.viewer, control);
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      step(-1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      step(1);
    }
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });

  return {
    open,
    close,
    // A picture taken away elsewhere closes the viewer; otherwise it stays
    // as it is (a redraw would move focus).
    refresh() {
      if (
        dialog.open &&
        !recordImages(record()).some((entry) => entry.id === imageId)
      )
        close();
    },
    get isOpen() {
      return dialog.open;
    },
  };
}
