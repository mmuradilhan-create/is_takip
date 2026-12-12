import { test, expect } from "@playwright/test";
import { createRecord } from "../../src/model.js";

const STAMP = "2026-11-01T09:00:00.000Z";
const make = (input) =>
  createRecord({ createdAt: STAMP, updatedAt: STAMP, ...input });

async function seed(page, records) {
  await page.clock.setFixedTime(new Date("2026-12-07T10:40:00+03:00"));
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("widget-meeting-review")) return;
      sessionStorage.setItem("widget-meeting-review", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({ version: 1, records }),
  );
}

test("an item being written over in the widget keeps its text and caret when the widget redraws", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Haftalık",
      status: "in_progress",
      liveSince: "2026-12-07T07:30:00.000Z",
      meetingItems: [
        { id: "i1", kind: "decision", text: "Bütçe onaylandı", done: false },
        { id: "i2", kind: "note", text: "Ek not", done: false },
      ],
    }),
  ]);
  await page.setViewportSize({ width: 380, height: 520 });
  await page.goto("/#widget");
  await page.locator("#widget-tab-meeting").click();
  const card = page.locator(".wb-meeting");
  await card.locator(".wb-meeting-text").first().click();
  const edit = page.locator("#wb-meeting-edit");
  await expect(edit).toBeFocused();
  // The caret goes into the middle and a word is typed there.
  await edit.evaluate((box) => box.setSelectionRange(5, 5));
  await page.keyboard.type("çe");
  await expect(edit).toHaveValue("Bütçeçe onaylandı");
  // Another window changes the other item: the list redraws.
  await page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem("is-takip-v1"));
    store.records[0].meetingItems[1].text = "Ek not (değişti)";
    localStorage.setItem("is-takip-v1", JSON.stringify(store));
    window.dispatchEvent(new StorageEvent("storage", { key: "is-takip-v1" }));
  });
  await expect(card.locator(".wb-meeting-item").nth(1)).toHaveText(
    "Ek not (değişti)",
  );
  await expect(edit).toBeFocused();
  await expect(edit).toHaveValue("Bütçeçe onaylandı");
  expect(await edit.evaluate((box) => box.selectionStart)).toBe(7);
  await page.keyboard.type("!");
  await expect(edit).toHaveValue("Bütçeçe! onaylandı");
});

test("a meeting started elsewhere does not hide the work note being written", async ({
  page,
}) => {
  await seed(page, [
    make({ id: "d1", title: "Rapor", dueDate: "2026-12-07" }),
    make({ id: "m1", type: "meeting", title: "Haftalık", status: "planned" }),
  ]);
  await page.setViewportSize({ width: 380, height: 520 });
  await page.goto("/#widget");
  const shell = page.locator(".widget-shell");
  await page.getByRole("button", { name: "Rapor: çalışmaya başla" }).click();
  const note = page.locator("#widget-work-note");
  await note.click();
  await page.keyboard.type("Yazıyorum");
  // The main window starts the meeting meanwhile.
  await page.evaluate(() => {
    const store = JSON.parse(localStorage.getItem("is-takip-v1"));
    const meeting = store.records.find((record) => record.id === "m1");
    meeting.liveSince = new Date().toISOString();
    localStorage.setItem("is-takip-v1", JSON.stringify(store));
    window.dispatchEvent(new StorageEvent("storage", { key: "is-takip-v1" }));
  });
  await expect(page.locator(".widget-tab-dot")).toBeVisible();
  await expect(shell).toHaveAttribute("data-view", "work");
  await expect(note).toBeFocused();
  await page.keyboard.type(" devam");
  await expect(note).toHaveValue("Yazıyorum devam");
  await page.locator("#widget-tab-meeting").click();
  await expect(page.locator(".wb-meeting-title")).toHaveText("Haftalık");
});

test("the work keys act only on the work pane", async ({ page }) => {
  await seed(page, [make({ id: "d1", title: "Rapor", dueDate: "2026-12-07" })]);
  await page.setViewportSize({ width: 380, height: 520 });
  await page.goto("/#widget");
  await page.getByRole("button", { name: "Rapor: çalışmaya başla" }).click();
  const workbench = page.locator("#widget-workbench");
  await expect(workbench).toHaveAttribute("data-phase", "running");
  await page.locator("#widget-tab-agenda").click();
  await page.keyboard.press("Control+p");
  await page.keyboard.press("Control+Enter");
  await page.locator("#widget-tab-work").click();
  await expect(workbench).toHaveAttribute("data-phase", "running");
  // On the work pane the keys work as before.
  await page.keyboard.press("Control+p");
  await expect(workbench).toHaveAttribute("data-phase", "paused");
});
