import { test, expect } from "@playwright/test";
import { createRecord } from "../../src/model.js";

const STAMP = "2026-11-01T09:00:00.000Z";
const make = (input) =>
  createRecord({ createdAt: STAMP, updatedAt: STAMP, ...input });
const linked = (id, type, input = {}) =>
  make({
    id,
    type,
    status: type === "waiting" ? "waiting_response" : "planned",
    sourceFields: { __followupSource: { recordId: "m1", type: "meeting" } },
    ...input,
  });
const linkedIds = (page) =>
  page.evaluate(() =>
    JSON.parse(localStorage.getItem("is-takip-v1"))
      .records.filter(
        (record) => record.sourceFields?.__followupSource?.recordId === "m1",
      )
      .map((record) => record.id)
      .sort(),
  );

async function seed(page) {
  await page.clock.setFixedTime(new Date("2026-12-07T09:00:00.000Z"));
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("meeting-multi-182")) return;
      sessionStorage.setItem("meeting-multi-182", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({
      version: 1,
      records: [
        make({
          id: "m1",
          type: "meeting",
          title: "Test planlaması",
          status: "in_progress",
          sourceDate: "2026-11-20",
        }),
        linked("d1", "daily", { title: "Test planı", dueDate: "2026-12-10" }),
        linked("d2", "daily", {
          title: "Numune topla",
          dueDate: "2026-12-05",
          status: "in_progress",
        }),
        linked("d3", "daily", { title: "Eski rapor", status: "completed" }),
        linked("w1", "waiting", {
          title: "Tedarikçi tarihi",
          nextFollowUpDate: "2026-12-09",
        }),
        make({ id: "free", type: "daily", title: "Serbest iş" }),
      ],
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
}

test("several works fold into a summary box in the list and are each managed in the panel", async ({
  page,
}) => {
  await seed(page);
  const row = page.locator('.meeting-table tr[data-record-row][data-id="m1"]');
  const summary = row.locator('.meeting-linked-summary[data-route="daily"]');
  await expect(summary).toHaveText("3 iş · 2 açık");
  await expect(
    row.locator(
      '.meeting-linked-cell[data-route="daily"] .meeting-linked-date',
    ),
  ).toHaveText("En yakın teslim: 5 Ara");
  await expect(
    row.locator(
      '.meeting-linked-cell[data-route="daily"] .meeting-linked-date',
    ),
  ).toHaveClass(/is-late/);
  // A single follow-up reads like several: one open/closed box.
  const single = row.locator('.meeting-linked-cell[data-route="waiting"]');
  await expect(single.locator(".meeting-linked-summary")).toHaveText(
    "1 takip · açık",
  );
  await expect(single.locator("button")).toHaveCount(1);
  // The summary opens the panel at the works.
  await summary.click();
  const panel = page.locator("#meeting-record-panel");
  await expect(panel).toBeVisible();
  await expect(
    panel.locator('[data-meeting-section-heading="daily"]'),
  ).toBeFocused();
  const rows = panel.locator(
    '[data-meeting-route="daily"] .meeting-record-linked-row',
  );
  await expect(rows).toHaveCount(3);
  // Link one more existing work: it joins the list, focus on its row.
  await panel.locator("#meeting-link-daily").selectOption("free");
  await panel.locator('#meeting-link-daily-form button[type="submit"]').click();
  await expect(rows).toHaveCount(4);
  await expect(
    panel.locator('.meeting-record-open[data-target-id="free"]'),
  ).toBeFocused();
  expect(await linkedIds(page)).toEqual(["d1", "d2", "d3", "free", "w1"]);
  // Unlink one: both records stay, only the link goes.
  await panel.locator('.meeting-record-unlink[data-target-id="d1"]').click();
  await expect(rows).toHaveCount(3);
  expect(await linkedIds(page)).toEqual(["d2", "d3", "free", "w1"]);
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem("is-takip-v1")).records.some(
        (record) => record.id === "d1",
      ),
    ),
  ).toBe(true);
  // Opening one row's work and closing it comes back to that row.
  await panel.locator('.meeting-record-open[data-target-id="d2"]').click();
  await expect(page.locator('#editor [name="id"]')).toHaveValue("d2");
  await page
    .locator("#editor")
    .getByRole("button", { name: "Vazgeç", exact: true })
    .click();
  await expect(
    panel.locator('.meeting-record-open[data-target-id="d2"]'),
  ).toBeFocused();
  // A new work is added beside the others.
  await panel.locator('.meeting-record-create[data-route="daily"]').click();
  const form = page.locator("#editor #record-form");
  await expect(form).toHaveAttribute("data-creation", "true");
  await form.locator('[name="title"]').fill("Yeni eklenen iş");
  await form.locator('[type="submit"]').click();
  await expect(page.locator("#editor")).toBeHidden();
  await expect(rows).toHaveCount(4);
  expect((await linkedIds(page)).length).toBe(5);
});

test("the meeting form opens each of several linked works by name", async ({
  page,
}) => {
  await seed(page);
  await page
    .locator(
      '.meeting-table tr[data-record-row][data-id="m1"] .record-edit-trigger',
    )
    .click();
  const routes = page.locator("#editor .meeting-form-linked");
  await expect(routes.locator(".meeting-form-linked-title")).toHaveText([
    "Test planı",
    "Numune topla",
    "Eski rapor",
    /./,
  ]);
  await expect(routes.nth(3)).toHaveAttribute("data-route", "waiting");
  await routes.nth(1).click();
  await expect(page.locator('#editor [name="id"]')).toHaveValue("d2");
});
