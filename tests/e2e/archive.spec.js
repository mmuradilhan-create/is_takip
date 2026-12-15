import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createRecord } from "../../src/model.js";

const OLD = "2025-01-10T09:00:00.000Z";
const record = (id, input = {}) =>
  createRecord({ id, title: id, createdAt: OLD, updatedAt: OLD, ...input });

test("old closed records go to the archive, stay readable and come back with what they need", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-07T10:40:00+03:00"));
  const list = [
    record("eski-is", { title: "Eski iş", status: "completed" }),
    record("eski-toplanti", {
      title: "Eski toplantı",
      type: "meeting",
      status: "completed",
    }),
    record("toplanti-isi", {
      title: "Toplantıdan iş",
      status: "completed",
      sourceFields: {
        __followupSource: { recordId: "eski-toplanti", type: "meeting" },
      },
    }),
    record("hedef", {
      title: "Eski hedef",
      type: "weekly",
      status: "completed",
    }),
    record("acik", {
      title: "Açık iş",
      parentId: "hedef",
      updatedAt: "2026-12-01T09:00:00.000Z",
    }),
    record("yeni", {
      title: "Yeni kapanan",
      status: "completed",
      updatedAt: "2026-12-01T09:00:00.000Z",
    }),
  ];
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("archive")) return;
      sessionStorage.setItem("archive", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({ version: 1, records: list }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('[data-action="settings"]').click();
  const box = page.locator("#settings-storage");
  const archiveRow = box.locator(".settings-storage-item").filter({
    has: page.locator(".settings-storage-label", { hasText: "Arşiv" }),
  });
  await expect(archiveRow.locator(".settings-storage-value")).toHaveText(
    "0 kayıt",
  );
  await archiveRow
    .getByRole("button", { name: "Arşivle", exact: true })
    .click();
  const chooser = page.locator("#archive-chooser");
  await chooser.getByRole("button", { name: "Vazgeç" }).click();
  await expect(chooser).toBeHidden();
  await expect(
    archiveRow.getByRole("button", { name: "Arşivle", exact: true }),
  ).toBeFocused();
  await expect(page.locator("#settings-dialog")).toHaveCSS(
    "outline-style",
    "none",
  );
  await archiveRow
    .getByRole("button", { name: "Arşivle", exact: true })
    .click();
  await expect(chooser.locator(".archive-count")).toHaveText(
    "3 kayıt arşive gider.",
  );
  await chooser.getByRole("button", { name: "Arşivle", exact: true }).click();
  await expect(chooser).toBeHidden();
  const ids = () =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem("is-takip-v1")).records.map(
        (item) => item.id,
      ),
    );
  // The goal stays for its open work; the meeting goes with its work.
  expect((await ids()).sort()).toEqual(["acik", "hedef", "yeni"]);
  await expect(archiveRow.locator(".settings-storage-value")).toHaveText(
    "3 kayıt",
  );
  await archiveRow.getByRole("button", { name: "Göster" }).click();
  const browser = page.locator("#archive-browser");
  await expect(browser.locator(".archive-row-copy strong")).toHaveCount(3);
  await browser.locator("#archive-search").fill("toplantıdan");
  await expect(browser.locator(".archive-row-copy strong")).toHaveText([
    "Toplantıdan iş",
  ]);
  await browser
    .getByRole("button", { name: "Toplantıdan iş: geri getir" })
    .click();
  await expect(browser.locator(".archive-row-copy strong")).toHaveCount(0);
  await browser.locator("#archive-search").fill("");
  await expect(browser.locator(".archive-row-copy strong")).toHaveText([
    "Eski iş",
  ]);
  expect((await ids()).sort()).toEqual([
    "acik",
    "eski-toplanti",
    "hedef",
    "toplanti-isi",
    "yeni",
  ]);
  await browser.getByRole("button", { name: "Kapat" }).last().click();
  // Every backup carries the archive.
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Kayıt yedeğini indir" }).click();
  const backup = JSON.parse(
    await readFile(await (await download).path(), "utf8"),
  );
  expect(backup.archive.map((item) => item.id)).toEqual(["eski-is"]);
  // On another computer: an empty archive filled back by the backup.
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.deleteDatabase("odak-archive");
        request.onsuccess = request.onerror = request.onblocked = resolve;
      }),
  );
  await page.reload();
  await page.locator('[data-action="settings"]').click();
  await expect(archiveRow.locator(".settings-storage-value")).toHaveText(
    "0 kayıt",
  );
  await page.locator("#restore-file").setInputFiles({
    name: "kayit-yedegi.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  const confirm = page.locator(".app-confirm-dialog");
  await expect(confirm).toContainText("arşivde 1 kayıt");
  await confirm.getByRole("button", { name: "Yedeği yükle" }).click();
  await page.locator('[data-action="settings"]').click();
  await expect(archiveRow.locator(".settings-storage-value")).toHaveText(
    "1 kayıt",
  );
  // A backup where that record is in the list: restoring it never takes
  // the archive away, the record is only not shown there twice, and an
  // Undo of the restore finds it in the archive again.
  const archivedCount = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          const open = indexedDB.open("odak-archive");
          open.onsuccess = () => {
            const db = open.result;
            const count = db
              .transaction(db.objectStoreNames[0])
              .objectStore(db.objectStoreNames[0])
              .count();
            count.onsuccess = () => {
              db.close();
              resolve(count.result);
            };
          };
        }),
    );
  await page.locator("#restore-file").setInputFiles({
    name: "kayit-yedegi-2.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        ...backup,
        records: [...backup.records, backup.archive[0]],
        archive: [],
      }),
    ),
  });
  await confirm.getByRole("button", { name: "Yedeği yükle" }).click();
  await expect.poll(async () => (await ids()).includes("eski-is")).toBe(true);
  await page.locator('[data-action="settings"]').click();
  await expect(archiveRow.locator(".settings-storage-value")).toHaveText(
    "0 kayıt",
  );
  expect(await archivedCount()).toBe(1);
  await page
    .locator("#settings-dialog")
    .getByRole("button", { name: "Tamam" })
    .click();
  await page.locator("#undo-button").click();
  await expect.poll(async () => (await ids()).includes("eski-is")).toBe(false);
  await page.locator('[data-action="settings"]').click();
  await expect(archiveRow.locator(".settings-storage-value")).toHaveText(
    "1 kayıt",
  );
});
