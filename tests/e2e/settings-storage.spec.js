import { test, expect } from "@playwright/test";
import { createRecord } from "../../src/model.js";

test("settings show how full the stores are and when the last backup was taken", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-07T10:40:00+03:00"));
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("settings-storage")) return;
      sessionStorage.setItem("settings-storage", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({
      version: 1,
      records: [createRecord({ id: "a", title: "İş" })],
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('[data-action="settings"]').click();
  const box = page.locator("#settings-storage");
  const item = (label) =>
    box.locator(".settings-storage-item").filter({
      has: page.locator(".settings-storage-label", { hasText: label }),
    });
  await expect(box.getByRole("meter")).toHaveAttribute(
    "aria-valuenow",
    /^\d+$/,
  );
  // The percentage reads like the other values; what fills the store is on
  // hover.
  await expect(item("Kayıt deposu").locator(".settings-storage-value")).toHaveText(
    /^%\d+$/,
  );
  await expect(item("Kayıt deposu")).toHaveAttribute(
    "title",
    /^[\d,]+ MB \/ 5 MB · Kayıtlar \d+ KB · Geri alma \d+ KB · Diğer \d+ KB$/,
  );
  await expect(item("Resimler").locator(".settings-storage-value")).toHaveText(
    "0 resim 0 MB",
  );
  // A picture no record uses (one only an Undo step still needs) is not
  // counted: the row says what a backup takes.
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const open = indexedDB.open("odak-images", 1);
        open.onupgradeneeded = () =>
          open.result.createObjectStore("images", { keyPath: "id" });
        open.onsuccess = () => {
          const db = open.result;
          const transaction = db.transaction("images", "readwrite");
          transaction.objectStore("images").put({
            id: "img-01234567-89ab-cdef-0123-456789abcdef",
            blob: new Blob(["x".repeat(2000)], { type: "image/png" }),
            type: "image/png",
            size: 2000,
            createdAt: new Date().toISOString(),
          });
          transaction.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
  );
  await page
    .locator("#settings-dialog")
    .getByRole("button", { name: "Tamam" })
    .click();
  await page.locator('[data-action="settings"]').click();
  await expect(item("Resimler").locator(".settings-storage-value")).toHaveText(
    "0 resim 0 MB",
  );
  const last = item("Son yedek");
  await expect(last.locator(".settings-storage-value")).toHaveText("yok");
  await expect(last).toHaveClass(/is-warning/);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Kayıt yedeğini indir" }).click();
  await download;
  await expect(last.locator(".settings-storage-value")).toHaveText(
    /^bugün \d{2}:\d{2}$/,
  );
  await expect(last).not.toHaveClass(/is-warning/);
});
