/*
 * Pictures kept with a record: a pasted screenshot while working, in a note
 * or during a meeting. The record keeps only each picture's id; the picture
 * itself lives in the browser's image store (image-store.js), so records,
 * Undo and the work session stay small.
 */
export const MAX_RECORD_IMAGES = 100;
export const IMAGE_SOURCES = ["work", "note", "meeting"];
const IMAGE_ID =
  /^img-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IMAGE_ID_IN_TEXT =
  /img-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

export function newImageId() {
  return `img-${crypto.randomUUID()}`;
}

export function validImageId(id) {
  return typeof id === "string" && IMAGE_ID.test(id);
}

export function normalizeRecordImages(value) {
  if (!Array.isArray(value)) throw new Error("Resimler bir liste olmalıdır.");
  if (value.length > MAX_RECORD_IMAGES)
    throw new Error(
      `Bir kayıtta en fazla ${MAX_RECORD_IMAGES} resim tutulabilir.`,
    );
  const seen = new Set();
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || !validImageId(entry.id))
      throw new Error("Resim kimliği geçersiz.");
    if (seen.has(entry.id)) throw new Error("Aynı resim iki kez eklenmiş.");
    seen.add(entry.id);
    if (
      typeof entry.addedAt !== "string" ||
      Number.isNaN(Date.parse(entry.addedAt))
    )
      throw new Error("Resmin eklenme zamanı geçersiz.");
    return {
      id: entry.id,
      addedAt: entry.addedAt,
      from: IMAGE_SOURCES.includes(entry.from) ? entry.from : "note",
    };
  });
}

export function recordImages(record) {
  return Array.isArray(record?.images) ? record.images : [];
}

/** The record with one more picture at the end. */
export function attachImage(
  record,
  { id, from = "note" },
  { now = new Date() } = {},
) {
  if (!validImageId(id)) throw new Error("Resim kimliği geçersiz.");
  const images = recordImages(record);
  if (images.some((entry) => entry.id === id)) return record;
  if (images.length >= MAX_RECORD_IMAGES)
    throw new Error(
      `Bir kayıtta en fazla ${MAX_RECORD_IMAGES} resim tutulabilir.`,
    );
  const stamp = now.toISOString();
  return {
    ...record,
    images: [
      ...images,
      {
        id,
        addedAt: stamp,
        from: IMAGE_SOURCES.includes(from) ? from : "note",
      },
    ],
    updatedAt: stamp,
  };
}

/** The record without one picture; the picture stays stored for Undo. */
export function detachImage(record, id, { now = new Date() } = {}) {
  const images = recordImages(record);
  if (!images.some((entry) => entry.id === id)) return record;
  const { images: _images, ...rest } = record;
  const kept = images.filter((entry) => entry.id !== id);
  return {
    ...rest,
    ...(kept.length ? { images: kept } : {}),
    updatedAt: now.toISOString(),
  };
}

/** Every picture id written anywhere in a text, such as saved storage. */
export function imageIdsIn(text) {
  return new Set(String(text ?? "").match(IMAGE_ID_IN_TEXT) || []);
}
