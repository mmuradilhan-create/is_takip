import { test, expect } from "@playwright/test";
import { createRecord } from "../../src/model.js";

/** A folder in memory standing in for the one Chrome's picker gives. */
function fakeFolder(names) {
  const files = new Map(names.map((name) => [name, "eski"]));
  let permission = "granted";
  const folder = {
    name: "ODAK Yedek",
    kind: "directory",
    queryPermission: async () => permission,
    requestPermission: async () => {
      permission = "granted";
      return permission;
    },
    getFileHandle: async (name) => ({
      kind: "file",
      createWritable: async () => {
        let text = "";
        return {
          write: async (blob) => {
            text = await blob.text();
          },
          close: async () => {
            files.set(name, text);
          },
          abort: async () => {},
        };
      },
    }),
    async *entries() {
      for (const name of [...files.keys()]) yield [name, { kind: "file" }];
    },
    removeEntry: async (name) => {
      files.delete(name);
    },
  };
  window.__folder = { files, setPermission: (value) => (permission = value) };
  window.showDirectoryPicker = async () => folder;
}

test("a folder chosen once gets the day's backup and keeps the newest fourteen", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-07T10:40:00+03:00"));
  const old = Array.from(
    { length: 15 },
    (_, index) =>
      `kayit-yedegi-2026-11-${String(index + 1).padStart(2, "0")}.json`,
  );
  await page.addInitScript(fakeFolder, [...old, "baska-dosya.txt"]);
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("auto-backup")) return;
      sessionStorage.setItem("auto-backup", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({
      version: 1,
      records: [createRecord({ id: "a", title: "Yedeklenecek iş" })],
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('[data-action="settings"]').click();
  const box = page.locator("#settings-storage");
  const value = (label) =>
    box
      .locator(".settings-storage-item")
      .filter({
        has: page.locator(".settings-storage-label", { hasText: label }),
      })
      .locator(".settings-storage-value");
  await expect(value("Otomatik yedek")).toHaveText("kapalı");
  await box.getByRole("button", { name: "Klasör seç" }).click();
  await expect(value("Otomatik yedek")).toHaveText("ODAK Yedek her gün");
  await expect(value("Son yedek")).toHaveText(/^bugün \d{2}:\d{2}$/);
  const files = await page.evaluate(() =>
    Object.fromEntries(window.__folder.files),
  );
  const backups = Object.keys(files).filter((name) =>
    name.startsWith("kayit-yedegi-"),
  );
  // Today's added, the two oldest gone, other files untouched.
  expect(backups).toHaveLength(14);
  expect(backups).toContain("kayit-yedegi-2026-12-07.json");
  expect(backups).not.toContain("kayit-yedegi-2026-11-01.json");
  expect(backups).not.toContain("kayit-yedegi-2026-11-02.json");
  expect(files["baska-dosya.txt"]).toBe("eski");
  const backup = JSON.parse(files["kayit-yedegi-2026-12-07.json"]);
  expect(backup.records.map((record) => record.title)).toEqual([
    "Yedeklenecek iş",
  ]);
  // When Chrome asks again, Ayarlar offers the permission.
  await page.evaluate(() => window.__folder.setPermission("prompt"));
  await page
    .locator("#settings-dialog")
    .getByRole("button", { name: "Tamam" })
    .click();
  await page.locator('[data-action="settings"]').click();
  await expect(value("Otomatik yedek")).toHaveText("ODAK Yedek izin gerekli");
  await box.getByRole("button", { name: "İzin ver" }).click();
  await expect(value("Otomatik yedek")).toHaveText("ODAK Yedek her gün");
  // Turned off: the folder is forgotten, the backups stay.
  await box.getByRole("button", { name: "Kapat" }).click();
  await expect(value("Otomatik yedek")).toHaveText("kapalı");
  expect(
    await page.evaluate(() =>
      window.__folder.files.has("kayit-yedegi-2026-12-07.json"),
    ),
  ).toBe(true);
});

test("where no folder can be chosen, the day's backup goes to the downloads", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-07T10:40:00+03:00"));
  await page.addInitScript(() => {
    delete window.showDirectoryPicker;
  });
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("auto-backup")) return;
      sessionStorage.setItem("auto-backup", "1");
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
  const value = (label) =>
    box
      .locator(".settings-storage-item")
      .filter({
        has: page.locator(".settings-storage-label", { hasText: label }),
      })
      .locator(".settings-storage-value");
  await expect(value("Otomatik yedek")).toHaveText("kapalı");
  const download = page.waitForEvent("download");
  await box
    .locator(".settings-storage-item")
    .filter({
      has: page.locator(".settings-storage-label", {
        hasText: "Otomatik yedek",
      }),
    })
    .getByRole("button", { name: "Aç" })
    .click();
  expect((await download).suggestedFilename()).toBe(
    "kayit-yedegi-2026-12-07.json",
  );
  await expect(value("Otomatik yedek")).toHaveText("İndirilenler her gün");
  await expect(value("Son yedek")).toHaveText(/^bugün \d{2}:\d{2}$/);
  await box.getByRole("button", { name: "Kapat" }).click();
  await expect(value("Otomatik yedek")).toHaveText("kapalı");
});
