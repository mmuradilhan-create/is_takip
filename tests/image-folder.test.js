import test from "node:test";
import assert from "node:assert/strict";
import { imageFilePlace, imageIdOfFile } from "../src/image-folder.js";

const ID = "img-01234567-89ab-cdef-0123-456789abcdef";

test("a picture's file is named by its day, its record and its id", () => {
  assert.deepEqual(
    imageFilePlace({
      id: ID,
      type: "image/jpeg",
      title: "RSNET2 Toplanti",
      date: "2026-12-15T10:40:00.000Z",
    }),
    { month: "2026-12", name: `2026-12-15 - RSNET2 Toplanti - ${ID}.jpg` },
  );
  // Characters Windows refuses go; a long title is cut; none is "Kayıt".
  assert.equal(
    imageFilePlace({
      id: ID,
      type: "image/png",
      title: 'A/B: "C"?.',
      date: "2026-01-02",
    }).name,
    `2026-01-02 - A B C - ${ID}.png`,
  );
  assert.equal(
    imageFilePlace({
      id: ID,
      type: "image/png",
      title: "x".repeat(90),
      date: "2026-01-02",
    }).name,
    `2026-01-02 - ${"x".repeat(60)} - ${ID}.png`,
  );
  assert.deepEqual(
    imageFilePlace({ id: ID, type: "image/webp", title: "", date: "" }),
    {
      month: "tarihsiz",
      name: `tarihsiz - Kayıt - ${ID}.webp`,
    },
  );
});

test("a file in the folder gives back its picture's id", () => {
  assert.equal(imageIdOfFile(`2026-12-15 - Toplantı - ${ID}.png`), ID);
  assert.equal(imageIdOfFile(`${ID.toUpperCase()}.JPG`), ID);
  assert.equal(imageIdOfFile("kayit-yedegi-2026-12-15.json"), "");
  assert.equal(imageIdOfFile(`${ID}.txt`), "");
});
