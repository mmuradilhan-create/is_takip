import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createRecord } from "../../src/model.js";

const STAMP = "2026-11-01T09:00:00.000Z";
const make = (input) =>
  createRecord({ createdAt: STAMP, updatedAt: STAMP, ...input });
const stored = (page, id) =>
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
      if (sessionStorage.getItem("record-images-1170")) return;
      sessionStorage.setItem("record-images-1170", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({ version: 1, records }),
  );
}

/**
 * Pastes a small drawn picture into the element, as Ctrl+V would; with text,
 * the paste also carries it (as copying Excel cells does).
 */
async function pastePicture(locator, color = "#4c7d45", text = "") {
  await locator.evaluate(
    async (element, [color, text]) => {
      const canvas = document.createElement("canvas");
      canvas.width = 120;
      canvas.height = 80;
      const context = canvas.getContext("2d");
      context.fillStyle = color;
      context.fillRect(0, 0, 120, 80);
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      const data = new DataTransfer();
      data.items.add(new File([blob], "ekran.png", { type: "image/png" }));
      if (text) data.setData("text/plain", text);
      element.focus();
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    [color, text],
  );
}

test("a picture pasted in a meeting's panel is kept with it, viewed large, taken away and brought back", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Haftalık",
      status: "in_progress",
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  await page
    .locator('.meeting-table tr[data-record-row][data-id="m1"] .meeting-title')
    .click();
  const panel = page.locator("#meeting-record-panel");
  await pastePicture(panel.locator("#meeting-item-input"));
  const tiles = panel.locator(".meeting-record-images .record-image-tile");
  await expect(tiles).toHaveCount(1);
  await expect(tiles.locator("img")).toHaveAttribute("data-loaded", "true");
  const saved = await stored(page, "m1");
  expect(saved.images).toHaveLength(1);
  expect(saved.images[0].from).toBe("meeting");
  // Typing text in the same line still works as before.
  await expect(panel.locator("#meeting-item-input")).toHaveValue("");
  await pastePicture(panel.locator("#meeting-item-input"), "#a34a3a");
  await expect(tiles).toHaveCount(2);
  await tiles.first().click();
  const viewer = page.locator("#image-viewer");
  await expect(viewer).toBeVisible();
  await expect(viewer.locator(".image-viewer-heading p")).toContainText(
    "Toplantıda",
  );
  // Several pictures: a counter and a strip of all of them.
  await expect(viewer.locator(".image-viewer-count")).toHaveText("1 / 2");
  await expect(viewer.locator(".image-viewer-thumb")).toHaveCount(2);
  await expect(viewer.locator(".image-viewer-thumb").first()).toHaveAttribute(
    "aria-current",
    "true",
  );
  await viewer.press("ArrowRight");
  await expect(viewer.locator(".image-viewer-count")).toHaveText("2 / 2");
  await viewer.locator(".image-viewer-thumb").first().click();
  await expect(viewer.locator(".image-viewer-count")).toHaveText("1 / 2");
  await viewer.press("ArrowRight");
  await viewer.getByRole("button", { name: "Kaldır" }).click();
  await expect(viewer.locator(".image-viewer-film")).toHaveCount(0);
  await viewer.getByRole("button", { name: "Kapat" }).last().click();
  await expect(viewer).toBeHidden();
  await expect(tiles).toHaveCount(1);
  await page.getByRole("button", { name: "Geri al", exact: true }).click();
  await expect(tiles).toHaveCount(2);
});

test("a picture pasted in a note or while working is kept with the work", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "d1",
      type: "daily",
      title: "Rapor",
      status: "in_progress",
      description: "Kısa not",
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="daily"]').click();
  const row = page.locator('.full-table tr[data-record-row][data-id="d1"]');
  // In the note window.
  await row.locator(".record-note-trigger").first().click();
  const editor = page.locator("#record-note-editor");
  await expect(editor).toBeVisible();
  await pastePicture(editor.locator("textarea"));
  await expect(editor.locator(".record-image-tile")).toHaveCount(1);
  expect((await stored(page, "d1")).images[0].from).toBe("note");
  await editor.getByRole("button", { name: "Vazgeç" }).click();
  // While working on it.
  await row.locator(".work-start, [data-action='work-start']").first().click();
  const note = page.locator("#work-session-note");
  await expect(note).toBeVisible();
  await pastePicture(note);
  await expect
    .poll(async () => (await stored(page, "d1")).images.length)
    .toBe(2);
  expect((await stored(page, "d1")).images[1].from).toBe("work");
  const chip = page.locator("#work-session-panel .record-image-chip");
  await expect(chip).toHaveText("2");
  await expect(row.locator(".record-image-chip.is-compact")).toHaveText("2");
  await chip.click();
  await expect(page.locator("#image-viewer")).toBeVisible();
  await expect(
    page.locator("#image-viewer .image-viewer-heading p"),
  ).toContainText("Çalışırken");
});

test("a picture pasted in the widget, at work or in a meeting, is counted there and opens large in ODAK", async ({
  page,
  context,
}) => {
  await seed(page, [
    make({ id: "d1", type: "daily", title: "Rapor", status: "in_progress" }),
    make({
      id: "m1",
      type: "meeting",
      title: "Haftalık",
      status: "in_progress",
      liveSince: "2026-12-07T08:55:00.000Z",
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const widget = await context.newPage();
  await widget.setViewportSize({ width: 380, height: 520 });
  await widget.goto("/#widget");
  // In the meeting view: the picture is kept with the meeting.
  await expect(widget.locator(".widget-shell")).toHaveAttribute(
    "data-view",
    "meeting",
  );
  await pastePicture(widget.locator("#wb-meeting-input"));
  const meetingBadge = widget.locator(".wb-meeting-images .wb-image-badge");
  await expect(meetingBadge).toHaveText("1");
  expect((await stored(page, "m1")).images[0].from).toBe("meeting");
  // A click opens it large in ODAK, not in the widget.
  await meetingBadge.click();
  const viewer = page.locator("#image-viewer");
  await expect(viewer).toBeVisible();
  await expect(viewer.locator(".image-viewer-heading h2")).toHaveText(
    "Haftalık",
  );
  await expect(widget.locator("#image-viewer")).toHaveCount(0);
  await viewer.getByRole("button", { name: "Kapat" }).last().click();
  // At work: the picture is kept with the work.
  await widget.locator("#widget-tab-work").click();
  await widget.locator('[data-wb="start"][data-id="d1"]').click();
  const note = widget.locator("#widget-work-note");
  await expect(note).toBeVisible();
  await pastePicture(note);
  const badge = widget.locator(".wb-active .wb-image-badge");
  await expect(badge).toHaveText("1");
  expect((await stored(page, "d1")).images[0].from).toBe("work");
  await badge.click();
  await expect(viewer).toBeVisible();
  await expect(viewer.locator(".image-viewer-heading h2")).toHaveText("Rapor");
  await viewer.getByRole("button", { name: "Kapat" }).last().click();
  // The main window lists the work's pictures beside its note symbol.
  await page.locator('#nav [data-view="daily"]').click();
  await expect(
    page.locator(
      '.full-table tr[data-record-row][data-id="d1"] .record-image-chip',
    ),
  ).toHaveText("1");
});

test("the JSON backup carries pictures and a restore brings them back into an empty store", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Haftalık",
      status: "in_progress",
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  const title = page.locator(
    '.meeting-table tr[data-record-row][data-id="m1"] .meeting-title',
  );
  await title.click();
  const panel = page.locator("#meeting-record-panel");
  await pastePicture(panel.locator("#meeting-item-input"));
  await expect(panel.locator(".record-image-tile")).toHaveCount(1);
  await panel
    .getByRole("button", { name: "Kapat", exact: true })
    .first()
    .click();
  const settings = page.locator("#settings-dialog");
  await page.getByRole("button", { name: "Ayarlar", exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    settings
      .getByRole("button", { name: "Kayıt yedeğini indir", exact: true })
      .click(),
  ]);
  const backup = JSON.parse(await readFile(await download.path(), "utf8"));
  expect(backup.images).toHaveLength(1);
  expect(backup.images[0].id).toBe(backup.records[0].images[0].id);
  expect(backup.images[0].type).toBe("image/png");
  // An empty picture store, as on another computer.
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.deleteDatabase("odak-images");
        request.onsuccess = request.onerror = request.onblocked = resolve;
      }),
  );
  await page.reload();
  await page.getByRole("button", { name: "Ayarlar", exact: true }).click();
  const section = settings.locator(".settings-backup");
  if (!(await section.evaluate((element) => element.open)))
    await section.locator("summary").click();
  await settings.locator("#restore-file").setInputFiles({
    name: "kayit-yedegi.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  const confirm = page.locator(".app-confirm-dialog");
  await expect(confirm).toContainText("1 resim");
  await confirm.getByRole("button", { name: "Yedeği yükle" }).click();
  await expect(settings).not.toBeVisible();
  await page.locator('#nav [data-view="meeting"]').click();
  await title.click();
  await expect(panel.locator(".record-image-tile img")).toHaveAttribute(
    "data-loaded",
    "true",
  );
});

test("a list's picture symbol sits like the decision and note symbols beside it", async ({
  page,
}) => {
  const image = () => ({
    id: `img-${crypto.randomUUID()}`,
    addedAt: STAMP,
    from: "meeting",
  });
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "DYRK Test Planlaması",
      status: "in_progress",
      description: "Not",
      images: [image(), image(), image()],
      meetingItems: [{ id: "a", kind: "decision", text: "Karar", done: false }],
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  const boxes = await page
    .locator(
      '.meeting-table tr[data-record-row][data-id="m1"] .record-note-trigger',
    )
    .evaluateAll((symbols) =>
      symbols.map((symbol) => {
        const box = symbol.getBoundingClientRect();
        const icon = symbol.querySelector("svg").getBoundingClientRect();
        const count = symbol.querySelector("span");
        let middle = null;
        if (count) {
          const range = document.createRange();
          range.selectNodeContents(count);
          const text = range.getBoundingClientRect();
          middle = (text.top + text.bottom) / 2;
        }
        return {
          top: box.top,
          height: box.height,
          left: box.left,
          right: box.right,
          iconMiddle: (icon.top + icon.bottom) / 2,
          middle,
        };
      }),
    );
  // Decision, note, pictures.
  expect(boxes).toHaveLength(3);
  const [decision, note, pictures] = boxes;
  expect(pictures.top).toBe(decision.top);
  expect(pictures.height).toBe(decision.height);
  expect(pictures.left - note.right).toBeCloseTo(note.left - decision.right, 0);
  expect(Math.abs(pictures.middle - pictures.iconMiddle)).toBeLessThanOrEqual(
    0.5,
  );
  expect(Math.abs(decision.middle - decision.iconMiddle)).toBeLessThanOrEqual(
    0.5,
  );
});

test("cells copied with a picture of them paste as text, not as a picture", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Haftalık",
      status: "in_progress",
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  await page
    .locator('.meeting-table tr[data-record-row][data-id="m1"] .meeting-title')
    .click();
  const panel = page.locator("#meeting-record-panel");
  const input = panel.locator("#meeting-item-input");
  await pastePicture(input, "#4c7d45", "Bütçe\t1200");
  await expect(panel.locator(".meeting-record-images")).toHaveCount(0);
  expect((await stored(page, "m1")).images).toBeUndefined();
});

test("the viewer's arrows keep working at the last picture and after one is taken away", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Haftalık",
      status: "in_progress",
    }),
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  await page
    .locator('.meeting-table tr[data-record-row][data-id="m1"] .meeting-title')
    .click();
  const panel = page.locator("#meeting-record-panel");
  const input = panel.locator("#meeting-item-input");
  const tiles = panel.locator(".meeting-record-images .record-image-tile");
  // One at a time: the panel redraws after each, as it does for a person.
  for (const [index, color] of ["#4c7d45", "#a34a3a", "#3a5ca3"].entries()) {
    await pastePicture(input, color);
    await expect(tiles).toHaveCount(index + 1);
  }
  await tiles.first().click();
  const viewer = page.locator("#image-viewer");
  const count = viewer.locator(".image-viewer-count");
  await expect(count).toHaveText("1 / 3");
  // Keys go to the page, wherever focus is; it must stay in the viewer.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(count).toHaveText("3 / 3");
  await page.keyboard.press("ArrowRight");
  await expect(viewer.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("ArrowLeft");
  await expect(count).toHaveText("2 / 3");
  await viewer.getByRole("button", { name: "Kaldır" }).click();
  await expect(count).toHaveText("2 / 2");
  await expect(viewer.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("ArrowLeft");
  await expect(count).toHaveText("1 / 2");
  // Closing gives focus back to a picture in the panel.
  await viewer.getByRole("button", { name: "Kapat" }).last().click();
  await expect(viewer).toBeHidden();
  await expect(panel.locator(".record-image-tile:focus")).toHaveCount(1);
});

test("on the overview the picture symbol keeps room for its count", async ({
  page,
}) => {
  const image = () => ({
    id: `img-${crypto.randomUUID()}`,
    addedAt: STAMP,
    from: "record",
  });
  await seed(page, [
    make({
      id: "w1",
      title: "CİRİT VIR dokümanlarını incele",
      status: "in_progress",
      images: [image(), image(), image()],
    }),
  ]);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/");
  const chip = page.locator(
    '#content .focus-row[data-id="w1"] .record-image-chip',
  );
  await expect(chip).toBeVisible();
  const fits = await chip.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const count = element.querySelector("span").getBoundingClientRect();
    return box.width > box.height && count.right <= box.right;
  });
  expect(fits).toBe(true);
});
