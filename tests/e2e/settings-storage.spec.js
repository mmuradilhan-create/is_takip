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
  await expect(item("Resimler").locator(".settings-storage-value")).toHaveText(
    "0 · 0 MB",
  );
  const last = item("Son yedek");
  await expect(last.locator(".settings-storage-value")).toHaveText("yok");
  await expect(last).toHaveClass(/is-warning/);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Kayıt yedeğini indir" }).click();
  await download;
  await expect(last.locator(".settings-storage-value")).toHaveText("bugün");
  await expect(last).not.toHaveClass(/is-warning/);
});
