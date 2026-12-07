import { test, expect } from "@playwright/test";
import { createRecord } from "../../src/model.js";

const KEY = "is-takip-v1";
const NOW = new Date("2026-11-07T12:00:00.000Z");
const STAMP = "2026-11-01T09:00:00.000Z";
const make = (input) =>
  createRecord({ createdAt: STAMP, updatedAt: STAMP, ...input });
const source = (id, extra = {}) =>
  make({
    id,
    type: "meeting",
    title: `Toplantı kararı ${id}`,
    status: "planned",
    decision: "Karar ve toplantı bağlamı korunmalı.",
    description: "Kaynak notu değişmemeli.",
    sourceFields: { original: { value: "Ham kaynak korunmalı" } },
    ...extra,
  });
const target = (id, sourceId, type, extra = {}) =>
  make({
    id,
    type,
    title: `${type} yürütme kaydı ${id}`,
    status: "planned",
    dueDate: "2026-11-10",
    nextAction: `${type} için gerçek sonraki adım.`,
    ...(type === "waiting"
      ? { expectedFrom: "Dış ekip", nextFollowUpDate: "2026-11-12" }
      : { owner: "İş sorumlusu" }),
    sourceFields: { __followupSource: { recordId: sourceId, type: "meeting" } },
    ...extra,
  });
const saved = (page) => page.evaluate((key) => localStorage.getItem(key), KEY);
const store = async (page) => JSON.parse(await saved(page));
const row = (page, id) =>
  page.locator(`.full-table tr[data-record-row][data-id="${id}"]`);
// A linked record's status changes in the meeting's panel; the list shows
// an open/closed box.
const panel = (page) => page.locator("#meeting-record-panel");
const routeStatus = (page, id, targetId) =>
  panel(page).locator(
    `.meeting-record-linked-row[data-target-id="${targetId}"] .status-trigger[data-target-id="${targetId}"]`,
  );
async function openPanel(page, id) {
  if (
    (await panel(page).isVisible()) &&
    (await panel(page).getAttribute("data-record-id")) === id
  )
    return;
  if (await panel(page).isVisible())
    await panel(page).getByRole("button", { name: "Kapat", exact: true }).first().click();
  await row(page, id).locator(".meeting-title").click();
  await expect(panel(page)).toBeVisible();
}
const closePanel = async (page) => {
  if (await panel(page).isVisible())
    await panel(page).getByRole("button", { name: "Kapat", exact: true }).first().click();
};
const sourceStatus = (page, id) =>
  row(page, id).locator(".meeting-source-status-col > :is(.status-summary, .status-trigger)");
const menu = (page) => page.locator("#status-menu");
const group = (page, name) =>
  menu(page).getByRole("group", { name, exact: true });
const option = (page, id, status) =>
  menu(page).locator(
    `.status-option[data-id="${id}"][data-status="${status}"]`,
  );
const undo = (page) =>
  page.getByRole("button", { name: "Geri al", exact: true }).click();

async function seed(page, items) {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(
    ({ key, items }) => {
      if (sessionStorage.getItem("meeting-status-menu-0211-seeded")) return;
      localStorage.setItem(
        key,
        JSON.stringify({
          version: 1,
          records: items,
          odak: {
            version: 1,
            preferences: { density: "compact" },
            history: [],
          },
        }),
      );
      sessionStorage.setItem("meeting-status-menu-0211-seeded", "1");
    },
    { key: KEY, items },
  );
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
}

async function openMenu(page, id, targetId = null) {
  if (targetId) await openPanel(page, id);
  else await closePanel(page);
  const trigger = targetId
    ? routeStatus(page, id, targetId)
    : row(page, id).locator('.status-col > [data-action="status-menu"]');
  await trigger.click();
  await expect(menu(page)).toBeVisible();
  await expect(page.locator("#editor")).not.toBeVisible();
  await expect(page.locator("#page-title")).toHaveText("Toplantı aksiyonları");
  return trigger;
}

test("a linked meeting exposes independent job and follow-up badges and changes each real target with one exact Undo", async ({
  page,
}) => {
  const items = [
    source("dual"),
    target("own", "dual", "daily"),
    target("reply", "dual", "waiting", { status: "waiting_response" }),
    make({ id: "unrelated", title: "İlişkisiz günlük iş" }),
  ];
  await seed(page, items);
  const before = await saved(page);
  const url = page.url();
  await expect(
    row(page, "dual").locator(".meeting-linked-summary"),
  ).toHaveText(["1 iş · açık", "1 takip · açık"]);
  await openPanel(page, "dual");
  await expect(routeStatus(page, "dual", "own")).toHaveText("Yapılacak");
  await expect(routeStatus(page, "dual", "reply")).toHaveText("Bekleniyor");
  await closePanel(page);
  await expect(page.locator(".meeting-table thead th")).toHaveText([
    "Aksiyon / Karar",
    "Durum",
    "Bağlı iş",
    "Takip",
    "İşlem",
  ]);
  await expect(row(page, "dual").locator(".meeting-status-kind")).toHaveCount(
    0,
  );
  await expect(
    row(page, "dual").locator(".meeting-linked-cell .status-trigger"),
  ).toHaveCount(0);
  await expect(row(page, "dual").locator(".meeting-title-state")).toHaveCount(
    0,
  );
  await openMenu(page, "dual", "own");
  // Opened from one linked box, the menu names whose status it is and does
  // not repeat the work's name.
  await expect(menu(page).locator(".status-menu-heading")).toHaveText(
    "İşin durumu",
  );
  await expect(group(page, "İşin durumu")).not.toContainText(items[1].title);
  await expect(menu(page).locator(".meeting-status-group-heading")).toHaveCount(
    0,
  );
  await expect(group(page, "Takibin durumu")).toHaveCount(0);
  await expect(group(page, "İşin durumu")).toHaveAttribute(
    "data-target-id",
    "own",
  );
  await expect(option(page, "own", "completed")).toHaveCount(0);
  await expect(option(page, "reply", "completed")).toHaveCount(0);
  await expect(
    menu(page).locator('.status-option[data-id="dual"]'),
  ).toHaveCount(0);
  await expect(page).toHaveURL(url);
  expect(await saved(page)).toBe(before);
  await page.keyboard.press("Escape");
  await expect(menu(page)).not.toBeVisible();
  expect(await saved(page)).toBe(before);
  await openMenu(page, "dual", "own");
  await option(page, "own", "in_progress").click();
  await expect(menu(page)).not.toBeVisible();
  await expect(routeStatus(page, "dual", "own")).toHaveText("Devam");
  await expect(routeStatus(page, "dual", "reply")).toHaveText("Bekleniyor");
  const afterFirst = await saved(page);
  const after = await store(page);
  const daily = after.records.find((item) => item.id === "own");
  expect(daily).toEqual({
    ...items[1],
    status: "in_progress",
    updatedAt: NOW.toISOString(),
  });
  expect(after.records.find((item) => item.id === "reply")).toEqual(items[2]);
  expect(after.records.find((item) => item.id === "unrelated")).toEqual(
    items[3],
  );
  expect(after.records.find((item) => item.id === "dual")).toEqual({
    ...items[0],
    status: "in_progress",
  });
  await closePanel(page);
  await expect(sourceStatus(page, "dual")).toHaveText("Açık");
  await expect(
    row(page, "dual").locator(
      '.meeting-source-status-col [data-action="status-menu"]',
    ),
  ).toHaveCount(1);
  expect(after.odak.history).toHaveLength(1);
  await expect(page.locator("#editor")).not.toBeVisible();
  await expect(page).toHaveURL(url);
  await openMenu(page, "dual", "reply");
  await expect(group(page, "İşin durumu")).toHaveCount(0);
  await expect(menu(page).locator(".status-menu-heading")).toHaveText(
    "Takibin durumu",
  );
  await expect(group(page, "Takibin durumu")).not.toContainText(items[2].title);
  await expect(option(page, "reply", "completed")).toHaveCount(0);
  await option(page, "reply", "follow_up").click();
  await expect(routeStatus(page, "dual", "reply")).toHaveText("Takipte");
  await expect(routeStatus(page, "dual", "own")).toHaveText("Devam");
  const afterReply = await store(page);
  expect(afterReply.records.find((item) => item.id === "own")).toEqual(daily);
  expect(afterReply.records.find((item) => item.id === "reply")).toEqual({
    ...items[2],
    status: "follow_up",
    updatedAt: NOW.toISOString(),
  });
  expect(afterReply.records.find((item) => item.id === "dual")).toEqual(
    after.records.find((item) => item.id === "dual"),
  );
  expect(afterReply.odak.history).toHaveLength(2);
  await page.reload();
  await undo(page);
  expect(await saved(page)).toBe(afterFirst);
  await undo(page);
  expect(await saved(page)).toBe(before);
  await page.reload();
  expect((await store(page)).records).toEqual(items);
});

test("closing the last target closes the linked meeting in the same transaction and each Undo restores the exact prior state", async ({
  page,
}) => {
  const items = [
    source("completion"),
    target("own", "completion", "daily"),
    target("reply", "completion", "waiting"),
  ];
  await seed(page, items);
  const before = await saved(page);
  await openMenu(page, "completion", "own");
  await expect(option(page, "own", "completed")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await closePanel(page);
  await page.locator('#nav [data-view="daily"]').click();
  await row(page, "own").locator(".quick-complete").click();
  await page.locator('#nav [data-view="meeting"]').click();
  const afterFirst = await saved(page);
  const first = JSON.parse(afterFirst);
  expect(first.records.find((item) => item.id === "own").status).toBe(
    "completed",
  );
  expect(first.records.find((item) => item.id === "reply")).toEqual(items[2]);
  expect(first.records.find((item) => item.id === "completion")).toEqual({
    ...items[0],
    status: "in_progress",
  });
  await expect(row(page, "completion")).toBeVisible();
  await expect(sourceStatus(page, "completion")).toHaveText("Açık");
  await openPanel(page, "completion");
  await expect(routeStatus(page, "completion", "own")).toHaveText("Tamamlandı");
  await expect(routeStatus(page, "completion", "reply")).toHaveText("Açık");
  await openMenu(page, "completion", "reply");
  await expect(option(page, "reply", "planned")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(option(page, "reply", "completed")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await closePanel(page);
  await page.locator('#nav [data-view="waiting"]').click();
  await row(page, "reply").locator(".quick-complete").click();
  // Closing a waiting topic asks "Ne oldu?"; an empty Enter goes ahead.
  await page.keyboard.press("Enter");
  await page.locator('#nav [data-view="meeting"]').click();
  const complete = await store(page);
  expect(complete.records.find((item) => item.id === "reply").status).toBe(
    "completed",
  );
  expect(complete.records.find((item) => item.id === "completion")).toEqual({
    ...items[0],
    status: "completed",
  });
  expect(complete.odak.history).toHaveLength(2);
  const afterBothTargets = await saved(page);
  await expect(row(page, "completion")).toHaveCount(0);
  await expect(page.locator("#editor")).not.toBeVisible();
  await page
    .locator('[data-action="list-scope"][data-scope="completed"]')
    .click();
  await expect(sourceStatus(page, "completion")).toHaveText("Kapandı");
  await expect(sourceStatus(page, "completion")).toHaveJSProperty(
    "tagName",
    "BUTTON",
  );
  expect(await saved(page)).toBe(afterBothTargets);
  await page.reload();
  await undo(page);
  expect(await saved(page)).toBe(afterFirst);
  await undo(page);
  expect(await saved(page)).toBe(before);
  await page.reload();
  expect((await store(page)).records).toEqual(items);
});

test("a single external target keeps waiting statuses and keyboard access while legacy aliases and ordinary meeting menus remain read-only", async ({
  page,
}) => {
  const items = [
    source("single"),
    target("single-reply", "single", "waiting", { status: "waiting_response" }),
    source("legacy", { status: "partially_completed" }),
    target("legacy-work", "legacy", "daily", { status: "partially_completed" }),
    source("ordinary"),
  ];
  await seed(page, items);
  const before = await saved(page);
  await openMenu(page, "single", "single-reply");
  await expect(group(page, "İşin durumu")).toHaveCount(0);
  await expect(group(page, "Takibin durumu")).toHaveCount(1);
  await expect(option(page, "single-reply", "planned")).toHaveText("Açık");
  await expect(option(page, "single-reply", "waiting_response")).toHaveText(
    "Bekleniyor",
  );
  await expect(option(page, "single-reply", "follow_up")).toHaveText("Takipte");
  await expect(option(page, "single-reply", "completed")).toHaveCount(0);
  await expect(
    option(page, "single-reply", "waiting_response"),
  ).toHaveAttribute("aria-checked", "true");
  await expect(
    menu(page).locator('.status-option[data-id="single"]'),
  ).toHaveCount(0);
  await page.keyboard.press("Home");
  await expect(menu(page).locator(".status-option").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu(page).locator(".status-option").nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(menu(page).locator(".status-option").first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(menu(page).locator(".status-option").last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).not.toBeVisible();
  await openMenu(page, "legacy", "legacy-work");
  await expect(option(page, "legacy-work", "in_progress")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(
    menu(page).locator('[data-status="partially_completed"]'),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await openMenu(page, "ordinary");
  await expect(menu(page).getByRole("group")).toHaveCount(0);
  await expect(option(page, "ordinary", "planned")).toBeVisible();
  await expect(menu(page).locator(".status-option")).toHaveText([
    "Planlanacak",
    "Açık",
    "Kapandı",
  ]);
  await expect(option(page, "ordinary", "in_progress")).toBeVisible();
  await expect(option(page, "ordinary", "completed")).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await saved(page)).toBe(before);
  await openMenu(page, "single", "single-reply");
  await option(page, "single-reply", "follow_up").click();
  const after = await store(page);
  expect(after.records.find((item) => item.id === "single-reply")).toEqual({
    ...items[1],
    status: "follow_up",
    updatedAt: NOW.toISOString(),
  });
  expect(after.records.find((item) => item.id === "legacy-work")).toEqual(
    items[3],
  );
  expect(after.records.find((item) => item.id === "legacy")).toEqual(items[2]);
  await expect(page.locator("#editor")).not.toBeVisible();
  await undo(page);
  expect(await saved(page)).toBe(before);
});
