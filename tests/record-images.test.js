import test from "node:test";
import assert from "node:assert/strict";
import { createRecord, validateStore } from "../src/model.js";
import {
  attachImage,
  detachImage,
  imageIdsIn,
  newImageId,
  normalizeRecordImages,
  recordImages,
} from "../src/record-images.js";

const STAMP = "2026-12-01T09:00:00.000Z";
const NOW = new Date("2026-12-02T10:00:00.000Z");
const work = (input = {}) =>
  createRecord({
    id: "w",
    title: "İş",
    createdAt: STAMP,
    updatedAt: STAMP,
    ...input,
  });

test("a picture is attached by id, once, and taken away without a trace", () => {
  const id = newImageId();
  let record = attachImage(work(), { id, from: "work" }, { now: NOW });
  assert.deepEqual(record.images, [
    { id, addedAt: NOW.toISOString(), from: "work" },
  ]);
  assert.equal(record.updatedAt, NOW.toISOString());
  assert.equal(attachImage(record, { id }, { now: NOW }), record);
  const [saved] = validateStore({ version: 1, records: [record] }).records;
  assert.deepEqual(saved.images, record.images);
  record = detachImage(record, id, { now: NOW });
  assert.equal(Object.hasOwn(record, "images"), false);
  assert.deepEqual(recordImages(record), []);
});

test("picture lists are checked; an empty one is not kept", () => {
  assert.equal(Object.hasOwn(work({ images: [] }), "images"), false);
  assert.throws(
    () => work({ images: [{ id: "x", addedAt: STAMP }] }),
    /kimliği geçersiz/,
  );
  const id = newImageId();
  assert.throws(
    () =>
      normalizeRecordImages([
        { id, addedAt: STAMP },
        { id, addedAt: STAMP },
      ]),
    /iki kez/,
  );
  assert.throws(
    () => normalizeRecordImages([{ id, addedAt: "dün" }]),
    /zamanı geçersiz/,
  );
  assert.equal(
    normalizeRecordImages([{ id, addedAt: STAMP, from: "?" }])[0].from,
    "note",
  );
});

test("picture ids are found in saved text, such as Undo history", () => {
  const first = newImageId();
  const second = newImageId();
  const text = JSON.stringify({
    records: [{ images: [{ id: first }] }],
    history: [{ before: { images: [{ id: second }] } }],
  });
  assert.deepEqual([...imageIdsIn(text)].sort(), [first, second].sort());
});
