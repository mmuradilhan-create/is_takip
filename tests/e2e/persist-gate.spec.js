import { test, expect } from "@playwright/test";

/**
 * A browser that does not give Kalıcı depolama until `window.__grant()`,
 * and the browser's private file system standing in for the backup folder;
 * the folder's permission is what localStorage "__perm" says ("granted"
 * unless set), and asking for it grants it.
 */
function setup() {
  let kept = false;
  Object.defineProperty(navigator, "webdriver", { get: () => false });
  const storage = navigator.storage;
  storage.persisted = async () => kept;
  storage.persist = async () => kept;
  window.__grant = () => (kept = true);
  FileSystemDirectoryHandle.prototype.queryPermission = async () =>
    localStorage.getItem("__perm") || "granted";
  FileSystemDirectoryHandle.prototype.requestPermission = async () => {
    localStorage.setItem("__perm", "granted");
    return "granted";
  };
  window.showDirectoryPicker = async () =>
    (await navigator.storage.getDirectory()).getDirectoryHandle("ODAK Yedek", {
      create: true,
    });
}

const row = (page, label) =>
  page.locator(".settings-storage-item").filter({
    has: page.locator(".settings-storage-label", { hasText: label }),
  });

test("without Kalıcı depolama and a backup folder, work goes on after choosing one", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T09:00:00+03:00"));
  await page.addInitScript(setup);
  await page.goto("/");
  const gate = page.locator("#persist-gate");
  await expect(gate.locator("h2")).toHaveText("Kayıtların korunması");
  await expect(gate.locator("#persist-gate-message")).toContainText(
    "her gün bir klasöre",
  );
  // Escape and a click outside do not close it; closed by the browser
  // anyway, it opens again.
  await page.keyboard.press("Escape");
  await expect(gate).toBeVisible();
  await page.mouse.click(10, 10);
  await expect(gate).toBeVisible();
  await gate.evaluate((dialog) => dialog.close());
  await expect(gate).toBeVisible();
  await gate.getByRole("button", { name: "Yedek klasörü seç" }).click();
  await expect(gate).toHaveCount(0);
  await page.locator('[data-action="settings"]').click();
  await expect(
    row(page, "Otomatik yedek").locator(".settings-storage-value"),
  ).toHaveText("her gün ODAK Yedek");
  await expect(
    row(page, "Son yedek").locator(".settings-storage-value"),
  ).toHaveText(/^bugün \d{2}:\d{2}$/);
});

test("when Chrome asks for the folder again after a restart, one click gives it back", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T09:00:00+03:00"));
  await page.addInitScript(setup);
  await page.goto("/");
  const gate = page.locator("#persist-gate");
  await gate.getByRole("button", { name: "Yedek klasörü seç" }).click();
  await expect(gate).toHaveCount(0);
  // The next start: the folder is kept, its permission is not.
  await page.evaluate(() => localStorage.setItem("__perm", "prompt"));
  await page.reload();
  await expect(gate.locator("#persist-gate-message")).toHaveText(
    "Günlük yedek “ODAK Yedek” klasörüne yazılamıyor: Chrome klasör iznini yeniden istiyor.",
  );
  await gate.getByRole("button", { name: "İzin ver" }).click();
  await expect(gate).toHaveCount(0);
  // With the folder writable it does not ask at all.
  await page.reload();
  await expect(page.locator("#page-title")).toBeVisible();
  await expect(gate).toHaveCount(0);
});

test("not now is asked again the next day, and a browser that keeps the data is not asked", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-16T09:00:00+03:00"));
  await page.addInitScript(setup);
  await page.goto("/");
  const gate = page.locator("#persist-gate");
  await gate.getByRole("button", { name: "Şimdilik devam et" }).click();
  await expect(gate).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#page-title")).toBeVisible();
  await expect(gate).toHaveCount(0);
  // Ayarlar no longer has a Kalıcı depolama row.
  await page.locator('[data-action="settings"]').click();
  await expect(row(page, "Otomatik yedek")).toBeVisible();
  await expect(row(page, "Kalıcı depolama")).toHaveCount(0);
  await page
    .locator("#settings-dialog")
    .getByRole("button", { name: "Tamam" })
    .click();
  // The next day it asks again.
  await page.clock.setFixedTime(new Date("2026-12-17T09:00:00+03:00"));
  await page.reload();
  await expect(gate).toBeVisible();
  // A browser that keeps the data is not asked.
  await page.evaluate(() => window.__grant());
  await page.addInitScript(() => {
    navigator.storage.persisted = async () => true;
  });
  await page.reload();
  await expect(page.locator("#page-title")).toBeVisible();
  await expect(gate).toHaveCount(0);
});

test("opened by ODAK.cmd with no backup helper answering, it says the helper is not running and closes once it answers", async ({
  page,
}) => {
  test.setTimeout(90000);
  await page.clock.setFixedTime(new Date("2026-12-16T09:00:00+03:00"));
  let answering = false;
  await page.route("**/ODAK-Yedek.js*", (route) =>
    answering
      ? route.fulfill({
          contentType: "text/javascript; charset=utf-8",
          body: `window.ODAK_BACKUP=${JSON.stringify({
            readAt: "2026-12-16T08:59:00",
            folder: "C:\\\\Yedek",
            pictures: [],
            last: "2026-12-16",
            message: "",
          })};`,
        })
      : route.fulfill({ status: 404, body: "" }),
  );
  await page.addInitScript(setup);
  await page.goto("/?backuphelper");
  const gate = page.locator("#persist-gate");
  await expect(gate.locator("#persist-gate-message")).toContainText(
    "Yedek yardımcısı (ODAK-Yedek.ps1) çalışmıyor",
    { timeout: 45000 },
  );
  // Chrome's own folder is not offered in its place.
  await expect(
    gate.getByRole("button", { name: "Yedek klasörü seç" }),
  ).toHaveCount(0);
  // The helper answers late: the window closes by itself.
  answering = true;
  await gate.getByRole("button", { name: "Yeniden dene" }).click();
  await expect(gate).toHaveCount(0, { timeout: 10000 });
});

test("with the Windows package's helper silent, Ayarlar says so instead of offering Chrome's folder", async ({
  page,
}) => {
  test.setTimeout(90000);
  await page.clock.setFixedTime(new Date("2026-12-16T09:00:00+03:00"));
  let answering = false;
  await page.route("**/ODAK-Yedek.js*", (route) =>
    answering
      ? route.fulfill({
          contentType: "text/javascript; charset=utf-8",
          body: `window.ODAK_BACKUP=${JSON.stringify({
            readAt: "2026-12-16T08:59:00",
            folder: "C:\\Yedek",
            pictures: [],
            last: "2026-12-16",
            message: "",
          })};`,
        })
      : route.fulfill({ status: 404, body: "" }),
  );
  await page.addInitScript(setup);
  await page.goto("/?backuphelper");
  const gate = page.locator("#persist-gate");
  await gate
    .getByRole("button", { name: "Şimdilik devam et" })
    .click({ timeout: 45000 });
  await page.locator('[data-action="settings"]').click();
  const auto = row(page, "Otomatik yedek");
  await expect(auto.locator(".settings-storage-value")).toHaveText(
    "yardımcı çalışmıyor",
  );
  await expect(auto.getByRole("button", { name: "İzin ver" })).toHaveCount(0);
  answering = true;
  await auto.getByRole("button", { name: "Yeniden dene" }).click();
  await expect(auto.locator(".settings-storage-value")).toHaveText(
    "her gün Yedek",
    { timeout: 10000 },
  );
});
