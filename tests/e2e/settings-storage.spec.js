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
  await expect(box.getByRole("meter")).toHaveAttribute(
    "aria-valuenow",
    /^\d+$/,
  );
  await expect(box).toContainText("Resimler: 0 resim");
  const last = box.locator(".settings-storage-line").nth(1);
  await expect(last).toHaveText("Henüz yedek alınmadı.");
  await expect(last).toHaveClass(/is-warning/);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Kayıt yedeğini indir" }).click();
  await download;
  await expect(last).toHaveText("Son yedek bugün alındı.");
  await expect(last).not.toHaveClass(/is-warning/);
  await expect(box).toContainText("Kalıcı depolama:");
});
