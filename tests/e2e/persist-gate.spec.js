import { test, expect } from "@playwright/test";

/** A browser that does not keep the data until `window.__grant()`. */
function stubStorage() {
  let kept = false;
  Object.defineProperty(navigator, "webdriver", { get: () => false });
  const storage = navigator.storage;
  storage.persisted = async () => kept;
  storage.persist = async () => kept;
  window.__grant = () => (kept = true);
}

test("without Kalıcı depolama work goes on only after a choice", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-15T10:00:00+03:00"));
  await page.addInitScript(stubStorage);
  await page.goto("/");
  const gate = page.locator("#persist-gate");
  await expect(gate).toBeVisible();
  await expect(gate.locator("h2")).toHaveText("Kalıcı depolama kapalı");
  // Escape and a click outside do not close it.
  await page.keyboard.press("Escape");
  await expect(gate).toBeVisible();
  await page.mouse.click(10, 10);
  await expect(gate).toBeVisible();
  // Closed by the browser anyway, it opens again.
  await gate.evaluate((dialog) => dialog.close());
  await expect(gate).toBeVisible();
  await gate.getByRole("button", { name: "Kalıcı depolamayı aç" }).click();
  await expect(gate.locator(".persist-gate-status")).toHaveText(
    "Tarayıcı izin vermedi. ODAK’ı yer imlerine ekle (Ctrl+D), sonra yeniden dene.",
  );
  await page.evaluate(() => window.__grant());
  await gate.getByRole("button", { name: "Yeniden dene" }).click();
  await expect(gate).toHaveCount(0);
  await page.locator('[data-action="settings"]').click();
  await expect(
    page.locator(".settings-storage-label", { hasText: "Kalıcı depolama" }),
  ).toHaveCount(0);
});

test("going on without it is asked again the next day, and Ayarlar can still turn it on", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-15T10:00:00+03:00"));
  await page.addInitScript(stubStorage);
  await page.goto("/");
  const gate = page.locator("#persist-gate");
  await gate.getByRole("button", { name: "Açmadan devam et" }).click();
  await expect(gate).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#page-title")).toBeVisible();
  await expect(gate).toHaveCount(0);
  await page.locator('[data-action="settings"]').click();
  const row = page.locator(".settings-storage-item").filter({
    has: page.locator(".settings-storage-label", {
      hasText: "Kalıcı depolama",
    }),
  });
  await expect(row.locator(".settings-storage-value")).toHaveText("kapalı");
  await page.evaluate(() => window.__grant());
  await row.getByRole("button", { name: "Aç" }).click();
  await expect(row).toHaveCount(0);
  await page
    .locator("#settings-dialog")
    .getByRole("button", { name: "Tamam" })
    .click();
  // The next day it is asked again while still off.
  await page.clock.setFixedTime(new Date("2026-12-16T10:00:00+03:00"));
  await page.addInitScript(() => {
    navigator.storage.persisted = async () => false;
    navigator.storage.persist = async () => false;
  });
  await page.reload();
  await expect(gate).toBeVisible();
});
