import { test, expect } from "@playwright/test";
import { createRecord } from "../../src/model.js";

const STAMP = "2026-11-01T09:00:00.000Z";
const make = (input) =>
  createRecord({ createdAt: STAMP, updatedAt: STAMP, ...input });
const stored = (page, id = "m1") =>
  page.evaluate(
    (id) =>
      JSON.parse(localStorage.getItem("is-takip-v1")).records.find(
        (record) => record.id === id,
      ),
    id,
  );

async function seed(page, records) {
  await page.clock.setFixedTime(new Date("2026-12-07T09:00:00.000Z"));
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("meeting-items-190")) return;
      sessionStorage.setItem("meeting-items-190", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({ version: 1, records }),
  );
}

test("a meeting's items are ticked, written, edited, turned into a work and hold the meeting open", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Test planlaması",
      status: "in_progress",
      sourceDate: "2026-12-07",
      decision: "1) Numune sayısı artacak\n2) Tedarikçi aranacak",
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  const row = page.locator('.meeting-table tr[data-record-row][data-id="m1"]');
  await row.locator(".meeting-title").click();
  const panel = page.locator("#meeting-record-panel");
  const items = panel.locator(".meeting-item");
  await expect(items).toHaveText([
    "Numune sayısı artacak",
    "Tedarikçi aranacak",
  ]);
  // A note is written after switching the kind with an arrow key.
  const input = panel.locator("#meeting-item-input");
  await input.press("ArrowDown");
  await expect(panel.locator(".meeting-item-kind-toggle")).toHaveText("Not");
  await input.fill("Fiyatlar konuşuldu");
  await input.press("Enter");
  await expect(items.nth(2)).toHaveClass(/is-note/);
  await expect(items.nth(2).getByRole("checkbox")).toHaveCount(0);
  // Decisions and notes read as two groups under one heading.
  await expect(
    panel.locator('[data-meeting-section-heading="items"]'),
  ).toHaveText("Kararlar ve notlar");
  await expect(panel.locator(".meeting-item-group-heading")).toHaveText([
    "Kararlar 0/2",
    "Notlar 1",
  ]);
  await expect(
    panel.locator('.meeting-item-group[data-kind="note"] .meeting-item'),
  ).toHaveText(["Fiyatlar konuşuldu"]);
  // Editing in place: Enter saves, Escape leaves it as it was.
  await items.nth(1).locator(".meeting-item-text").click();
  const edit = panel.locator("#meeting-item-edit");
  await expect(edit).toBeFocused();
  await edit.fill("Tedarikçi cuma aranacak");
  await edit.press("Enter");
  await expect(items.nth(1)).toHaveText("Tedarikçi cuma aranacak");
  await items.nth(1).locator(".meeting-item-text").click();
  await edit.fill("vazgeç");
  await edit.press("Escape");
  await expect(panel).toBeVisible();
  await expect(items.nth(1)).toHaveText("Tedarikçi cuma aranacak");
  expect((await stored(page)).decision).toBe(
    "Numune sayısı artacak\nTedarikçi cuma aranacak",
  );
  // A decision becomes a work, named after it and remembered on the item.
  await items.nth(0).hover();
  await items
    .nth(0)
    .getByRole("button", { name: /günlük iş yap$/ })
    .click();
  await expect(page.locator("#editor [name=title]")).toHaveValue(
    "Numune sayısı artacak",
  );
  await page.locator('#editor [type="submit"]').click();
  const target = items.nth(0).locator(".meeting-item-target");
  await expect(target).toContainText("Günlük iş");
  const workId = (await stored(page)).meetingItems[0].targetId;
  expect(workId).toBeTruthy();
  // Ticking the other decision leaves the meeting open while the work is.
  await items.nth(1).getByRole("checkbox").click();
  await expect(row.locator(".record-decision-trigger")).toContainText("1/2");
  expect((await stored(page)).status).toBe("in_progress");
  // Closing the work closes its decision and the meeting with it.
  await panel
    .locator(`.meeting-record-linked-row[data-target-id="${workId}"]`)
    .locator('[data-action="quick-complete"]')
    .first()
    .click();
  await expect.poll(async () => (await stored(page)).status).toBe("completed");
  await expect(items.nth(0).getByRole("checkbox")).toBeDisabled();
  await expect(
    panel.locator('.meeting-item-group[data-kind="decision"] h4 small'),
  ).toHaveText("2/2");
  // Unticking a decision opens the meeting again.
  await items.nth(1).getByRole("checkbox").click();
  await expect
    .poll(async () => (await stored(page)).status)
    .toBe("in_progress");
  // Deleting is one Undo step.
  await items.nth(2).hover();
  await items
    .nth(2)
    .getByRole("button", { name: /: sil$/ })
    .click();
  await expect(items).toHaveCount(2);
  await page.getByRole("button", { name: "Geri al", exact: true }).click();
  await expect(items).toHaveCount(3);
});

test("closing a meeting by hand while a decision is open asks once", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Haftalık",
      status: "in_progress",
      meetingItems: [{ id: "a", kind: "decision", text: "Karar", done: false }],
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  const row = page.locator('.meeting-table tr[data-record-row][data-id="m1"]');
  await row.locator(".status-trigger").click();
  await page
    .locator("#status-menu")
    .locator('[data-status="completed"]')
    .click();
  const confirm = page.locator(".app-confirm-dialog");
  await expect(confirm).toContainText("1 karar tiklenmedi");
  await confirm.getByRole("button", { name: "Vazgeç", exact: true }).click();
  expect((await stored(page)).status).toBe("in_progress");
  await row.locator(".status-trigger").click();
  await page
    .locator("#status-menu")
    .locator('[data-status="completed"]')
    .click();
  await confirm.getByRole("button", { name: "Kapat", exact: true }).click();
  await expect.poll(async () => (await stored(page)).status).toBe("completed");
});

test("meeting mode: one meeting is live, writes from the panel's bottom line and from the widget", async ({
  page,
  context,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Test planlaması",
      status: "in_progress",
    }),
    make({ id: "m2", type: "meeting", title: "Haftalık", status: "planned" }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  const row = (id) =>
    page.locator(`.meeting-table tr[data-record-row][data-id="${id}"]`);
  await row("m1").locator(".meeting-title").click();
  const panel = page.locator("#meeting-record-panel");
  await panel.getByRole("button", { name: "Toplantıyı başlat" }).click();
  await expect(panel).toHaveAttribute("data-live", "true");
  await expect(panel.locator(".meeting-live-badge")).toContainText(
    "Toplantıda · 0 dk",
  );
  await expect(panel.locator("#meeting-item-input")).toBeFocused();
  await expect(row("m1").locator(".meeting-live-chip")).toBeVisible();
  await panel.locator("#meeting-item-input").fill("Canlı karar");
  await panel.locator("#meeting-item-input").press("Enter");
  await expect(panel.locator(".meeting-item")).toHaveText(["Canlı karar"]);
  // Starting another meeting ends the first.
  await panel.getByRole("button", { name: "Kapat", exact: true }).click();
  await row("m2").locator(".meeting-title").click();
  await panel.getByRole("button", { name: "Toplantıyı başlat" }).click();
  await expect(row("m1").locator(".meeting-live-chip")).toHaveCount(0);
  await expect(row("m2").locator(".meeting-live-chip")).toBeVisible();
  // The widget writes and ticks the live meeting's items.
  const widget = await context.newPage();
  await widget.setViewportSize({ width: 380, height: 420 });
  await widget.goto("/#widget");
  // A live meeting has its own view that fills the widget.
  const shell = widget.locator(".widget-shell");
  const tab = widget.locator("#widget-tab-meeting");
  const dot = tab.locator(".widget-tab-dot");
  const card = widget.locator(".wb-meeting");
  await expect(shell).toHaveAttribute("data-view", "meeting");
  await expect(card).toBeVisible();
  await expect(card.locator(".wb-meeting-title")).toHaveText("Haftalık");
  await expect(widget.locator(".wb-idle")).toBeHidden();
  await expect(widget.locator(".wb-upcoming")).toBeHidden();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(dot).toBeVisible();
  // Work and agenda are a tab away; the meeting tab brings it back.
  await widget.locator("#widget-tab-work").click();
  await expect(shell).toHaveAttribute("data-view", "work");
  await expect(card).toBeHidden();
  await expect(dot).toBeVisible();
  await widget.locator("#widget-tab-agenda").click();
  await expect(shell).toHaveAttribute("data-view", "agenda");
  await tab.click();
  await expect(shell).toHaveAttribute("data-view", "meeting");
  await expect(widget.locator("#wb-meeting-input")).toBeFocused();
  // ↑ and ↓ switch the line between decision and note, keeping its text.
  const kind = widget.locator('[data-wb="meeting-kind"]');
  await widget.locator("#wb-meeting-input").fill("Yarım");
  await widget.locator("#wb-meeting-input").press("ArrowDown");
  await expect(kind).toHaveText("Not");
  await expect(widget.locator("#wb-meeting-input")).toHaveAttribute(
    "placeholder",
    "Not yaz, Enter ile ekle",
  );
  await expect(widget.locator("#wb-meeting-input")).toHaveValue("Yarım");
  await expect(widget.locator("#wb-meeting-input")).toBeFocused();
  await widget.locator("#wb-meeting-input").press("ArrowUp");
  await expect(kind).toHaveText("Karar");
  await widget.locator("#wb-meeting-input").fill("Widget kararı");
  await widget.locator("#wb-meeting-input").press("Enter");
  await expect(card.locator(".wb-meeting-item")).toHaveText(["Widget kararı"]);
  await card.getByRole("checkbox", { name: /^Widget kararı/ }).click();
  await expect(card.locator(".wb-meeting-count")).toHaveText("1/1");
  await expect(panel.locator(".meeting-item")).toHaveText(["Widget kararı"]);
  await expect(
    panel.locator(".meeting-item").getByRole("checkbox"),
  ).toHaveAttribute("aria-checked", "true");
  // An item is written over in place and deleted from the widget.
  await card.locator(".wb-meeting-text").first().click();
  const edit = widget.locator("#wb-meeting-edit");
  await expect(edit).toBeFocused();
  await edit.fill("vazgeç");
  await edit.press("Escape");
  await expect(card.locator(".wb-meeting-item")).toHaveText(["Widget kararı"]);
  await card.locator(".wb-meeting-text").first().click();
  await edit.fill("Widget kararı düzeltildi");
  await edit.press("Enter");
  await expect(panel.locator(".meeting-item")).toHaveText([
    "Widget kararı düzeltildi",
  ]);
  // A saved item turns from decision to note and back from the widget.
  await card.locator(".wb-meeting-item").first().hover();
  await card
    .getByRole("button", { name: "Widget kararı düzeltildi: nota çevir" })
    .click();
  await expect(card.locator(".wb-meeting-item.is-note")).toHaveText([
    "Widget kararı düzeltildi",
  ]);
  await expect(panel.locator(".meeting-item.is-note")).toHaveCount(1);
  await expect(
    card.getByRole("button", {
      name: "Widget kararı düzeltildi: karara çevir",
    }),
  ).toBeFocused();
  await card
    .getByRole("button", { name: "Widget kararı düzeltildi: karara çevir" })
    .click();
  await expect(card.locator(".wb-meeting-item.is-decision")).toHaveText([
    "Widget kararı düzeltildi",
  ]);
  await expect(panel.locator(".meeting-item.is-decision")).toHaveCount(1);
  await widget.locator("#wb-meeting-input").fill("Silinecek not");
  await widget.locator("#wb-meeting-input").press("Enter");
  await expect(card.locator(".wb-meeting-item")).toHaveCount(2);
  await card.locator(".wb-meeting-item").nth(1).hover();
  await card.getByRole("button", { name: "Silinecek not: sil" }).click();
  await expect(card.locator(".wb-meeting-item")).toHaveText([
    "Widget kararı düzeltildi",
  ]);
  await expect(panel.locator(".meeting-item")).toHaveCount(1);
  // The widget takes back its own deletion.
  const undoBar = card.locator(".wb-meeting-undo");
  await expect(undoBar).toBeVisible();
  await undoBar.getByRole("button", { name: "Geri al" }).click();
  await expect(card.locator(".wb-meeting-item")).toHaveText([
    "Widget kararı düzeltildi",
    "Silinecek not",
  ]);
  await expect(undoBar).toBeHidden();
  await expect(panel.locator(".meeting-item")).toHaveCount(2);
  // Ending it in the widget ends it everywhere; the meetings part then
  // lists the open meetings, each ready to start.
  await card.getByRole("button", { name: "Bitir" }).click();
  await expect(card).toBeHidden();
  await expect(shell).toHaveAttribute("data-view", "meeting");
  await expect(dot).toBeHidden();
  const list = widget.locator(".wb-meeting-list");
  await expect(list).toBeVisible();
  await expect(list.locator(".wb-meeting-row")).toHaveCount(2);
  // A meeting starts from the widget's list too.
  await list
    .getByRole("button", { name: "Test planlaması: toplantıyı başlat" })
    .click();
  await expect(card.locator(".wb-meeting-title")).toHaveText("Test planlaması");
  await expect(dot).toBeVisible();
  await expect(row("m1").locator(".meeting-live-chip")).toBeVisible();
  await expect(panel).not.toHaveAttribute("data-live", "true");
  // Starting one in the main window moves the open widget to it.
  await panel.getByRole("button", { name: "Toplantıyı başlat" }).click();
  await expect(shell).toHaveAttribute("data-view", "meeting");
  await expect(card.locator(".wb-meeting-title")).toHaveText("Haftalık");
});

test("a linked meeting's status is set by hand and kept until everything is done", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Toplantı denemesi",
      status: "in_progress",
      meetingItems: [{ id: "a", kind: "decision", text: "Karar", done: false }],
    }),
    make({
      id: "w1",
      type: "daily",
      title: "Bağlı iş",
      status: "completed",
      sourceFields: { __followupSource: { recordId: "m1", type: "meeting" } },
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  const row = page.locator('.meeting-table tr[data-record-row][data-id="m1"]');
  const status = row.locator(".meeting-source-status-col > .status-trigger");
  await expect(status).toHaveText("Açık");
  await status.click();
  await page.locator('#status-menu [data-status="completed"]').click();
  const confirm = page.locator(".app-confirm-dialog");
  await expect(confirm).toContainText("1 karar tiklenmedi");
  await confirm.getByRole("button", { name: "Kapat", exact: true }).click();
  await expect.poll(async () => (await stored(page)).status).toBe("completed");
  expect((await stored(page)).statusByHand).toBe(true);
  // A status set by hand says so, and can go back to being worked out.
  await page.locator('[data-action="list-scope"][data-scope="all"]').click();
  await expect(status).toHaveAttribute("title", /^Elle seçildi/);
  await status.click();
  await expect(page.locator("#status-menu")).toContainText("Elle seçildi");
  await page
    .locator("#status-menu")
    .getByRole("menuitem", { name: "Kendiliğinden hesaplansın" })
    .click();
  await expect
    .poll(async () => (await stored(page)).status)
    .toBe("in_progress");
  expect(Object.hasOwn(await stored(page), "statusByHand")).toBe(false);
  await expect(status).not.toHaveAttribute("title", /Elle seçildi/);
  await status.click();
  await page.locator('#status-menu [data-status="completed"]').click();
  await confirm.getByRole("button", { name: "Kapat", exact: true }).click();
  await expect.poll(async () => (await stored(page)).status).toBe("completed");
  // Reopened by hand, then the last decision ticked: it closes by itself.
  await page.locator('[data-action="list-scope"][data-scope="all"]').click();
  await status.click();
  await page.locator('#status-menu [data-status="in_progress"]').click();
  await expect
    .poll(async () => (await stored(page)).status)
    .toBe("in_progress");
  await row.locator(".meeting-title").click();
  await page
    .locator("#meeting-record-panel .meeting-item")
    .getByRole("checkbox")
    .click();
  await expect.poll(async () => (await stored(page)).status).toBe("completed");
  expect(Object.hasOwn(await stored(page), "statusByHand")).toBe(false);
});

test("a meeting starts from its row's symbol, which then ends it", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Haftalık",
      status: "in_progress",
    }),
    make({ id: "m2", type: "meeting", title: "Eski", status: "completed" }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  const row = page.locator('.meeting-table tr[data-record-row][data-id="m1"]');
  const start = row.getByRole("button", {
    name: "Haftalık: toplantıyı başlat",
  });
  await expect(start).toBeVisible();
  await start.click();
  const panel = page.locator("#meeting-record-panel");
  await expect(panel).toHaveAttribute("data-live", "true");
  await expect(panel.locator("#meeting-item-input")).toBeFocused();
  await panel.getByRole("button", { name: "Kapat", exact: true }).click();
  const end = row.getByRole("button", { name: "Haftalık: toplantıyı bitir" });
  await expect(end).toBeVisible();
  await end.click();
  await expect(row.locator(".meeting-live-chip")).toHaveCount(0);
  await expect(panel).toBeHidden();
  expect(Object.hasOwn(await stored(page), "liveSince")).toBe(false);
  // A closed meeting has no start symbol.
  await page.locator('[data-action="list-scope"][data-scope="all"]').click();
  await expect(
    page.locator(
      '.meeting-table tr[data-record-row][data-id="m2"] .meeting-row-live',
    ),
  ).toHaveCount(0);
});

test("the record form sets a linked meeting's status by hand, asking before closing over an open decision", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Toplantı denemesi",
      status: "in_progress",
      meetingItems: [{ id: "a", kind: "decision", text: "Karar", done: false }],
    }),
    make({
      id: "w1",
      type: "daily",
      title: "Bağlı iş",
      status: "completed",
      sourceFields: { __followupSource: { recordId: "m1", type: "meeting" } },
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  const row = page.locator('.meeting-table tr[data-record-row][data-id="m1"]');
  // Saving without touching the status leaves it worked out.
  await row.locator(".record-edit-trigger").click();
  const status = page.locator('#record-form [name="status"]');
  await expect(status).toBeEnabled();
  await expect(status).toHaveValue("in_progress");
  await page.locator('#editor [type="submit"]').click();
  await expect(page.locator("#editor")).toBeHidden();
  expect(Object.hasOwn(await stored(page), "statusByHand")).toBe(false);
  // Closing from the form asks once; Vazgeç keeps the form open.
  await row.locator(".record-edit-trigger").click();
  await status.selectOption("completed");
  await page.locator('#editor [type="submit"]').click();
  const confirm = page.locator(".app-confirm-dialog");
  await expect(confirm).toContainText("1 karar tiklenmedi");
  await confirm.getByRole("button", { name: "Vazgeç", exact: true }).click();
  await expect(page.locator("#editor")).toBeVisible();
  expect((await stored(page)).status).toBe("in_progress");
  await page.locator('#editor [type="submit"]').click();
  await confirm.getByRole("button", { name: "Kapat", exact: true }).click();
  await expect(page.locator("#editor")).toBeHidden();
  const saved = await stored(page);
  expect(saved.status).toBe("completed");
  expect(saved.statusByHand).toBe(true);
});

test("a meeting's notes are found by the list search", async ({ page }) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Haftalık",
      status: "in_progress",
      meetingItems: [
        { id: "a", kind: "decision", text: "Rapor", done: false },
        { id: "n", kind: "note", text: "Fiyatlar konuşuldu" },
      ],
    }),
    make({ id: "m2", type: "meeting", title: "Aylık", status: "in_progress" }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  await page.getByRole("searchbox").fill("fiyat");
  const rows = page.locator(".meeting-table tr[data-record-row]");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute("data-id", "m1");
});

test("a meeting left running from an earlier day counts as ended", async ({
  page,
  context,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Unutulan",
      status: "in_progress",
      liveSince: "2026-12-06T13:00:00.000Z",
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  const row = page.locator('.meeting-table tr[data-record-row][data-id="m1"]');
  await expect(row.locator(".meeting-live-chip")).toHaveCount(0);
  await expect(
    row.getByRole("button", { name: "Unutulan: toplantıyı başlat" }),
  ).toBeVisible();
  const widget = await context.newPage();
  await widget.setViewportSize({ width: 380, height: 420 });
  await widget.goto("/#widget");
  await expect(widget.locator(".widget-shell")).toHaveAttribute(
    "data-view",
    "work",
  );
  await expect(widget.locator(".widget-tab-dot")).toBeHidden();
  // Starting it again begins today.
  await row
    .getByRole("button", { name: "Unutulan: toplantıyı başlat" })
    .click();
  await expect(page.locator("#meeting-record-panel")).toHaveAttribute(
    "data-live",
    "true",
  );
  expect((await stored(page)).liveSince).toBe("2026-12-07T09:00:00.000Z");
});

test("the decisions bubble does not stay open after the panel it opened closes", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Toplantı denemesi",
      status: "in_progress",
      meetingItems: [{ id: "a", kind: "decision", text: "ash", done: false }],
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  const symbol = page.locator(
    '.meeting-table tr[data-record-row][data-id="m1"] .record-decision-trigger',
  );
  const bubble = page.locator("#record-note-popover");
  await symbol.hover();
  await expect(bubble).toBeVisible();
  await symbol.click();
  const panel = page.locator("#meeting-record-panel");
  await expect(panel).toBeVisible();
  // A small move over the clicked symbol does not bring the bubble back.
  const box = await symbol.boundingBox();
  await page.mouse.move(box.x + box.width / 2 + 2, box.y + box.height / 2 + 1);
  await page.waitForTimeout(300);
  await expect(bubble).toBeHidden();
  await panel
    .getByRole("button", { name: "Kapat", exact: true })
    .first()
    .click();
  await expect(panel).toBeHidden();
  await page.mouse.move(900, 700);
  await page.waitForTimeout(400);
  await expect(bubble).toBeHidden();
  // A keyboard visit still shows it.
  await symbol.blur();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(symbol).toBeFocused();
  await expect(bubble).toBeVisible();
});

test("the widget lists today's meetings first and old ones last, faded", async ({
  page,
}) => {
  const meeting = (id, title, sourceDate) =>
    make({ id, type: "meeting", title, status: "planned", sourceDate });
  await seed(page, [
    meeting("old", "Eski toplantı", "2026-11-01"),
    meeting("past", "Geçen hafta", "2026-12-01"),
    meeting("none", "Tarihsiz", ""),
    meeting("far", "Gelecek ay", "2027-01-05"),
    meeting("today", "Bugünkü", "2026-12-07"),
    meeting("soon", "Yarınki", "2026-12-08"),
    meeting("edge", "Tam iki hafta", "2026-11-23"),
    make({
      id: "done",
      type: "meeting",
      title: "Kapanmış",
      status: "completed",
      sourceDate: "2026-12-07",
    }),
  ]);
  await page.setViewportSize({ width: 380, height: 640 });
  await page.goto("/#widget");
  await page.locator("#widget-tab-meeting").click();
  const rows = page.locator(".wb-meeting-list .wb-meeting-row");
  await expect(rows.locator(".wb-meeting-row-title")).toHaveText([
    "Bugünkü",
    "Yarınki",
    "Gelecek ay",
    "Geçen hafta",
    "Tam iki hafta",
    "Tarihsiz",
    "Eski toplantı",
  ]);
  await expect(rows.first().locator(".wb-meeting-today")).toHaveText("Bugün");
  await expect(page.locator(".wb-meeting-today")).toHaveCount(1);
  await expect(page.locator(".wb-meeting-row.is-old")).toHaveCount(1);
  await expect(rows.last()).toHaveClass(/is-old/);
  await expect(
    rows.last().getByRole("button", {
      name: "Eski toplantı: toplantıyı başlat",
    }),
  ).toBeEnabled();
});
