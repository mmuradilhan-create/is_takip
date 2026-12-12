import { test, expect } from "@playwright/test";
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
  await page.clock.setFixedTime(new Date("2026-12-07T10:40:00+03:00"));
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("meeting-panel-review")) return;
      sessionStorage.setItem("meeting-panel-review", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({ version: 1, records }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
}

const title = (page, id) =>
  page.locator(
    `.meeting-table tr[data-record-row][data-id="${id}"] .meeting-title`,
  );

test("a half-typed item stays with its meeting when another one opens", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "a",
      type: "meeting",
      title: "A toplantısı",
      status: "in_progress",
    }),
    make({
      id: "b",
      type: "meeting",
      title: "B toplantısı",
      status: "in_progress",
    }),
  ]);
  const panel = page.locator("#meeting-record-panel");
  await title(page, "a").click();
  await panel.locator("#meeting-item-input").fill("A için yarım karar");
  await title(page, "b").click();
  await expect(panel.locator(".meeting-record-title")).toHaveText(
    "B toplantısı",
  );
  await expect(panel.locator("#meeting-item-input")).toHaveValue("");
});

test("while an item is written over, a click on another decision ticks it and saves the edit", async ({
  page,
}) => {
  await seed(page, [
    make({
      id: "m1",
      type: "meeting",
      title: "Haftalık",
      status: "in_progress",
      meetingItems: [
        { id: "i1", kind: "decision", text: "Birinci", done: false },
        { id: "i2", kind: "decision", text: "İkinci", done: false },
      ],
    }),
  ]);
  const panel = page.locator("#meeting-record-panel");
  await title(page, "m1").click();
  await panel.locator(".meeting-item-text").first().click();
  const edit = panel.locator("#meeting-item-edit");
  await expect(edit).toBeFocused();
  await edit.fill("Birinci düzeltildi");
  // A person's click: the button is held a moment before it is let go.
  const box = await panel
    .getByRole("checkbox", { name: /^İkinci/ })
    .boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.up();
  await expect(
    panel.getByRole("checkbox", { name: /^İkinci/ }),
  ).toHaveAttribute("aria-checked", "true");
  await expect(panel.locator(".meeting-item-text").first()).toHaveText(
    "Birinci düzeltildi",
  );
  const saved = await stored(page, "m1");
  expect(
    saved.meetingItems.map((item) => [item.text, item.done === true]),
  ).toEqual([
    ["Birinci düzeltildi", false],
    ["İkinci", true],
  ]);
});

test("starting a closed meeting from its Outlook chip opens it again with its writing line", async ({
  page,
}) => {
  await page.route("**/ODAK-Outlook.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript; charset=utf-8",
      body: `window.ODAK_OUTLOOK=${JSON.stringify({
        readAt: "2026-12-07T10:39:00",
        state: "ok",
        items: [
          {
            id: "G-1",
            title: "Kapanmış",
            start: "2026-12-07T14:00",
            end: "2026-12-07T15:00",
            location: "",
          },
        ],
      })};`,
    }),
  );
  await page.clock.setFixedTime(new Date("2026-12-07T10:40:00+03:00"));
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("meeting-panel-review")) return;
      sessionStorage.setItem("meeting-panel-review", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({
      version: 1,
      records: [
        make({
          id: "m1",
          type: "meeting",
          title: "Kapanmış",
          status: "completed",
          sourceDate: "2026-12-07",
          outlookId: "G-1",
        }),
      ],
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?outlook");
  await page.locator('#nav [data-view="meeting"]').click();
  await page
    .locator(".outlook-strip")
    .getByRole("button", { name: "Kapanmış: toplantıyı başlat" })
    .click();
  const panel = page.locator("#meeting-record-panel");
  await expect(panel).toHaveAttribute("data-live", "true");
  await expect(panel.locator("#meeting-item-input")).toBeVisible();
  const saved = await stored(page, "m1");
  expect(saved.status).toBe("in_progress");
  expect(saved.statusByHand).toBe(true);
});
