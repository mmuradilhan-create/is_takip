import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createRecord } from "../../src/model.js";

const STAMP = "2026-12-01T09:00:00.000Z";

/** What ODAK-Yedek.ps1 would have written next to TAKIP.html. */
const status = (pictures = []) =>
  `window.ODAK_BACKUP=${JSON.stringify({
    readAt: "2026-12-16T08:59:00",
    folder: "C:\\Users\\ben\\OneDrive\\ODAK Yedek",
    pictures,
    last: "2026-12-15",
    message: "",
  })};`;

/** The ZIP's file names (stored entries, as ODAK writes them). */
function zipNames(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const names = [];
  for (let at = 0; view.getUint32(at, true) === 0x04034b50; ) {
    const size = view.getUint32(at + 18, true);
    const length = view.getUint16(at + 26, true);
    names.push(
      new TextDecoder().decode(bytes.slice(at + 30, at + 30 + length)),
    );
    at += 30 + length + view.getUint16(at + 28, true) + size;
  }
  return names;
}

test("with ODAK.cmd's backup helper the day's backup is one download, with only new pictures, and nothing asks for a folder", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T09:00:00+03:00"));
  let helper = status();
  await page.route("**/ODAK-Yedek.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript; charset=utf-8",
      body: helper,
    }),
  );
  await page.addInitScript(() => {
    // A browser that keeps no data and has no folder chosen: still no
    // window asks for anything, the helper keeps the records.
    Object.defineProperty(navigator, "webdriver", { get: () => false });
    navigator.storage.persisted = async () => false;
    navigator.storage.persist = async () => false;
  });
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("backup-helper")) return;
      sessionStorage.setItem("backup-helper", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({
      version: 1,
      records: [
        createRecord({
          id: "m1",
          type: "meeting",
          title: "RSNET2 Toplanti",
          status: "in_progress",
          createdAt: STAMP,
          updatedAt: STAMP,
        }),
      ],
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  const first = page.waitForEvent("download");
  await page.goto("/?backuphelper");
  // The day's backup goes as soon as the helper answers.
  const download = await first;
  expect(download.suggestedFilename()).toBe("odak-gunluk-yedek-2026-12-16.zip");
  const names = zipNames(await readFile(await download.path()));
  expect(names).toEqual(["kayit-yedegi-2026-12-16.json"]);
  await expect(page.locator("#persist-gate")).toHaveCount(0);
  // A picture pasted into the meeting goes once, then not again.
  await page.locator('#nav [data-view="meeting"]').click();
  await page
    .locator('.meeting-table tr[data-record-row][data-id="m1"] .meeting-title')
    .click();
  const panel = page.locator("#meeting-record-panel");
  await panel.locator("#meeting-item-input").evaluate(async (element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 60;
    canvas.height = 40;
    canvas.getContext("2d").fillRect(0, 0, 60, 40);
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    const data = new DataTransfer();
    data.items.add(new File([blob], "ekran.png", { type: "image/png" }));
    element.focus();
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(panel.locator(".record-image-tile img")).toHaveAttribute(
    "data-loaded",
    "true",
  );
  const imageId = await page.evaluate(
    () =>
      JSON.parse(localStorage.getItem("is-takip-v1")).records[0].images[0].id,
  );
  await panel.getByRole("button", { name: "Kapat", exact: true }).click();
  await page.locator('[data-action="settings"]').click();
  const row = page.locator(".settings-storage-item").filter({
    has: page.locator(".settings-storage-label", { hasText: "Otomatik yedek" }),
  });
  await expect(row.locator(".settings-storage-value")).toHaveText(
    "ODAK Yedek her gün",
  );
  await expect(row).toHaveAttribute(
    "title",
    "C:\\Users\\ben\\OneDrive\\ODAK Yedek",
  );
  // Kalıcı depolama is not asked about while the helper keeps the records.
  await expect(
    page.locator(".settings-storage-label", { hasText: "Kalıcı depolama" }),
  ).toHaveCount(0);
  // "Değiştir" asks the helper for Windows' folder picker.
  const request = page.waitForEvent("download");
  await row.getByRole("button", { name: "Değiştir" }).click();
  expect((await request).suggestedFilename()).toBe("odak-yedek-klasor-sec.txt");
  await expect(page.locator("#toast")).toHaveText(
    "Yedek klasörünü seçme penceresi açılıyor…",
  );
  const second = page.waitForEvent("download");
  await row.getByRole("button", { name: "Şimdi" }).click();
  expect(zipNames(await readFile(await (await second).path()))).toEqual([
    "kayit-yedegi-2026-12-16.json",
    `resimler/2026-12/2026-12-16 - RSNET2 Toplanti - ${imageId}.png`,
  ]);
  await expect(page.locator("#toast")).toHaveText(
    "Yedek “ODAK Yedek” klasörüne gönderildi; 1 yeni resimle.",
  );
  // Once the folder has it, the picture is not sent again.
  helper = status([imageId]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.reload();
  await page.locator('[data-action="settings"]').click();
  const third = page.waitForEvent("download");
  await row.getByRole("button", { name: "Şimdi" }).click();
  expect(zipNames(await readFile(await (await third).path()))).toEqual([
    "kayit-yedegi-2026-12-16.json",
  ]);
});

test("a helper that answers a few seconds after ODAK opens is waited for: no folder permission is asked", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T09:00:00+03:00"));
  // The first looks find no file yet, as just after ODAK.cmd starts both.
  let looks = 0;
  await page.route("**/ODAK-Yedek.js*", (route) => {
    looks++;
    return looks < 3
      ? route.fulfill({ status: 404, body: "" })
      : route.fulfill({
          contentType: "text/javascript; charset=utf-8",
          body: status(),
        });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => false });
    navigator.storage.persisted = async () => false;
    navigator.storage.persist = async () => false;
    // A folder Chrome once had, whose permission is gone after a restart.
    FileSystemDirectoryHandle.prototype.queryPermission = async () => "prompt";
    FileSystemDirectoryHandle.prototype.requestPermission = async () => {
      window.__asked = true;
      return "granted";
    };
    window.showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle("Yedek", {
        create: true,
      });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const download = page.waitForEvent("download");
  await page.goto("/?backuphelper");
  // While it is looked for, Ayarlar shows no folder of Chrome's.
  await page.locator('[data-action="settings"]').click();
  const row = page.locator(".settings-storage-item").filter({
    has: page.locator(".settings-storage-label", { hasText: "Otomatik yedek" }),
  });
  await expect(row.locator(".settings-storage-value")).toHaveText(
    "yardımcı bekleniyor…",
  );
  expect((await download).suggestedFilename()).toBe(
    "odak-gunluk-yedek-2026-12-16.zip",
  );
  await expect(row.locator(".settings-storage-value")).toHaveText(
    "ODAK Yedek her gün",
  );
  await expect(row.getByRole("button", { name: "Kapat" })).toHaveCount(0);
  expect(looks).toBeGreaterThanOrEqual(3);
  await expect(page.locator("#persist-gate")).toHaveCount(0);
  expect(await page.evaluate(() => window.__asked ?? false)).toBe(false);
});

test('two starts of the day\'s backup at once make one download, never a second "(1)" copy', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T09:00:00+03:00"));
  await page.route("**/ODAK-Yedek.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript; charset=utf-8",
      body: status(),
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  const names = [];
  page.on("download", (download) => names.push(download.suggestedFilename()));
  const first = page.waitForEvent("download");
  await page.goto("/?backuphelper");
  await first;
  await page.locator('[data-action="settings"]').click();
  const now = page
    .locator(".settings-storage-item")
    .filter({
      has: page.locator(".settings-storage-label", {
        hasText: "Otomatik yedek",
      }),
    })
    .getByRole("button", { name: "Şimdi" });
  await expect(now).toBeVisible();
  // Two starts in the same moment, as the opening timer and the helper's
  // first word can meet.
  await page.evaluate(() => {
    const button = document.querySelector('[data-auto-backup="now"]');
    button.click();
    button.click();
  });
  await page.waitForTimeout(2500);
  expect(names).toEqual([
    "odak-gunluk-yedek-2026-12-16.zip",
    "odak-gunluk-yedek-2026-12-16.zip",
  ]);
});

test("the day counts as backed up only once the helper's folder has today's file", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T09:00:00+03:00"));
  let last = "2026-12-15";
  let lastAt = "2026-12-15T18:00:00";
  await page.route("**/ODAK-Yedek.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript; charset=utf-8",
      body: `window.ODAK_BACKUP=${JSON.stringify({
        readAt: "2026-12-16T08:59:00",
        folder: "C:\\Users\\ben\\Documents\\ODAK\\Yedek",
        pictures: [],
        last,
        lastAt,
        message: "",
      })};`,
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  const download = page.waitForEvent("download");
  await page.goto("/?backuphelper");
  await download;
  await page.locator('[data-action="settings"]').click();
  const value = (label) =>
    page
      .locator(".settings-storage-item")
      .filter({
        has: page.locator(".settings-storage-label", { hasText: label }),
      })
      .locator(".settings-storage-value");
  // Sent, not yet in the folder: today is not counted (the last backup is
  // yesterday's file).
  await expect(value("Son yedek")).not.toHaveText(/^bugün/);
  // The helper says the folder has today's file, written at 08:55.
  last = "2026-12-16";
  lastAt = "2026-12-16T08:55:00";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page
    .locator("#settings-dialog")
    .getByRole("button", { name: "Tamam" })
    .click();
  await page.reload();
  await page.locator('[data-action="settings"]').click();
  await expect(value("Son yedek")).toHaveText("bugün 08:55");
  // Sent again later the same day ("Şimdi"): its own time shows.
  lastAt = "2026-12-16T08:58:00";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(value("Son yedek")).toHaveText("bugün 08:58");
});

test("while the helper cannot reach its folder nothing is sent, not even by Şimdi", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T09:00:00+03:00"));
  await page.route("**/ODAK-Yedek.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript; charset=utf-8",
      body: `window.ODAK_BACKUP=${JSON.stringify({
        readAt: "2026-12-16T08:59:00",
        folder: "D:\\Yedek",
        pictures: [],
        last: "",
        lastAt: "",
        message: "Yedek klasörüne ulaşılamıyor: D:\\Yedek",
      })};`,
    }),
  );
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?backuphelper");
  await page.locator('[data-action="settings"]').click();
  const row = page.locator(".settings-storage-item").filter({
    has: page.locator(".settings-storage-label", { hasText: "Otomatik yedek" }),
  });
  await expect(row.locator(".settings-storage-value")).toHaveText(
    "Yedek ulaşılamıyor",
  );
  await row.getByRole("button", { name: "Şimdi" }).click();
  await expect(page.locator("#toast")).toContainText(
    "Yedek klasörüne ulaşılamıyor",
  );
  await page.waitForTimeout(3000);
  expect(downloads).toBe(0);
});

test("once the helper answers, the folder Chrome once had is forgotten and never asks again", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T09:00:00+03:00"));
  await page.addInitScript(() => {
    FileSystemDirectoryHandle.prototype.queryPermission = async () => "granted";
    window.showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle("Yedek", {
        create: true,
      });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  // A folder chosen in Chrome before the helper came.
  await page.goto("/");
  await page.locator('[data-action="settings"]').click();
  await page
    .locator("#settings-storage")
    .getByRole("button", { name: "Klasör seç" })
    .click();
  const saved = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          const open = indexedDB.open("odak-backup");
          open.onsuccess = () => {
            const db = open.result;
            if (!db.objectStoreNames.contains("folders")) {
              db.close();
              resolve(false);
              return;
            }
            const read = db
              .transaction("folders")
              .objectStore("folders")
              .get("daily");
            read.onsuccess = () => {
              db.close();
              resolve(Boolean(read.result));
            };
          };
        }),
    );
  await expect.poll(saved).toBe(true);
  // Now opened with the helper answering.
  await page.route("**/ODAK-Yedek.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript; charset=utf-8",
      body: status(),
    }),
  );
  await page.goto("/?backuphelper");
  await expect.poll(saved).toBe(false);
});
