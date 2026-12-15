import { test, expect } from "@playwright/test";
import { createRecord } from "../../src/model.js";

const STAMP = "2026-12-01T09:00:00.000Z";

/** The browser's private file system stands in for the chosen folder. */
function realFolder() {
  const granted = async () => "granted";
  FileSystemDirectoryHandle.prototype.queryPermission ??= granted;
  FileSystemDirectoryHandle.prototype.requestPermission ??= granted;
  window.showDirectoryPicker = async () =>
    (await navigator.storage.getDirectory()).getDirectoryHandle("ODAK Yedek", {
      create: true,
    });
}

/** Names under "ODAK Yedek", folders first, as "resimler/2026-12/…". */
const folderFiles = (page) =>
  page.evaluate(async () => {
    const names = [];
    const visit = async (directory, path) => {
      for await (const [name, entry] of directory.entries())
        if (entry.kind === "directory") await visit(entry, `${path}${name}/`);
        else names.push(`${path}${name}`);
    };
    const root = await navigator.storage.getDirectory();
    await visit(await root.getDirectoryHandle("ODAK Yedek"), "");
    return names.sort();
  });

const readFolderFile = (page, path) =>
  page.evaluate(async (path) => {
    let directory = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle("ODAK Yedek");
    const parts = path.split("/");
    for (const part of parts.slice(0, -1))
      directory = await directory.getDirectoryHandle(part);
    return (
      await (await directory.getFileHandle(parts.at(-1))).getFile()
    ).text();
  }, path);

/** Takes one picture out of the browser's store, as a lost one. */
const dropPicture = (page, id) =>
  page.evaluate(
    (id) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open("odak-images");
        open.onsuccess = () => {
          const db = open.result;
          const transaction = db.transaction("images", "readwrite");
          transaction.objectStore("images").delete(id);
          transaction.oncomplete = () => {
            db.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      }),
    id,
  );

const keptPicture = (page, id) =>
  page.evaluate(
    (id) =>
      new Promise((resolve) => {
        const open = indexedDB.open("odak-images");
        open.onsuccess = () => {
          const db = open.result;
          const read = db.transaction("images").objectStore("images").get(id);
          read.onsuccess = () => {
            db.close();
            resolve(Boolean(read.result?.blob));
          };
        };
      }),
    id,
  );

test("the folder backup keeps pictures as files, reads a lost one back and restores from them", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-15T10:40:00+03:00"));
  await page.addInitScript(realFolder);
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("image-folder")) return;
      sessionStorage.setItem("image-folder", "1");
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
  await page.goto("/");
  // A picture pasted into the meeting.
  await page.locator('#nav [data-view="meeting"]').click();
  await page
    .locator('.meeting-table tr[data-record-row][data-id="m1"] .meeting-title')
    .click();
  const panel = page.locator("#meeting-record-panel");
  await panel.locator("#meeting-item-input").evaluate(async (element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 120;
    canvas.height = 80;
    canvas.getContext("2d").fillRect(0, 0, 120, 80);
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
  // The folder is chosen: the day's file has no pictures, they are files.
  await page.locator('[data-action="settings"]').click();
  const box = page.locator("#settings-storage");
  await box.getByRole("button", { name: "Klasör seç" }).click();
  await expect(page.locator("#toast")).toContainText(
    "1 yeni resim “resimler” klasörüne eklendi",
  );
  const picture = `resimler/2026-12/2026-12-15 - RSNET2 Toplanti - ${imageId}.png`;
  expect(await folderFiles(page)).toEqual([
    "kayit-yedegi-2026-12-15.json",
    picture,
  ]);
  const daily = JSON.parse(
    await readFolderFile(page, "kayit-yedegi-2026-12-15.json"),
  );
  expect(daily.images).toBeUndefined();
  expect(daily.imagesInFolder).toBe("resimler");
  expect(daily.records[0].images[0].id).toBe(imageId);
  // Written once: the next backup adds nothing.
  await box
    .locator(".settings-storage-item")
    .filter({
      has: page.locator(".settings-storage-label", {
        hasText: "Otomatik yedek",
      }),
    })
    .getByRole("button", { name: "Şimdi" })
    .click();
  await expect(page.locator("#toast")).toHaveText(
    "Yedek “ODAK Yedek” klasörüne yazıldı.",
  );
  expect(await folderFiles(page)).toHaveLength(2);
  await page
    .locator("#settings-dialog")
    .getByRole("button", { name: "Tamam" })
    .click();
  // A picture the browser lost is read back from the folder.
  await dropPicture(page, imageId);
  await page.reload();
  await page.locator('#nav [data-view="meeting"]').click();
  await page
    .locator('.meeting-table tr[data-record-row][data-id="m1"] .meeting-title')
    .click();
  await expect(panel.locator(".record-image-tile img")).toHaveAttribute(
    "data-loaded",
    "true",
  );
  expect(await keptPicture(page, imageId)).toBe(true);
  await panel.getByRole("button", { name: "Kapat", exact: true }).click();
  // Restoring the day's file takes the pictures from the folder.
  await dropPicture(page, imageId);
  await page.locator('[data-action="settings"]').click();
  await page.locator("#restore-file").setInputFiles({
    name: "kayit-yedegi-2026-12-15.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(daily)),
  });
  const confirm = page.locator(".app-confirm-dialog");
  await expect(confirm).toContainText("“resimler” klasöründen 1 resim");
  await confirm.getByRole("button", { name: "Yedeği yükle" }).click();
  await expect(page.locator("#toast")).toContainText("geri yüklendi.");
  expect(await keptPicture(page, imageId)).toBe(true);
});
