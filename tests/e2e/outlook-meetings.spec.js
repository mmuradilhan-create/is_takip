import { test, expect } from "@playwright/test";
import { createRecord } from "../../src/model.js";

const STAMP = "2026-11-01T09:00:00.000Z";

async function open(page, feed, records = []) {
  await page.clock.setFixedTime(new Date("2026-12-07T09:00:00+03:00"));
  await page.route("**/ODAK-Outlook.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript; charset=utf-8",
      body: `window.ODAK_OUTLOOK=${JSON.stringify(feed)};`,
    }),
  );
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("outlook-meetings")) return;
      sessionStorage.setItem("outlook-meetings", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({ version: 1, records }),
  );
  await page.setViewportSize({ width: 380, height: 520 });
  await page.goto("/?outlook#widget");
  await page.locator("#widget-tab-meeting").click();
}

const stored = (page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("is-takip-v1")).records);

test("today's Outlook meetings are listed in the widget and start as ODAK meetings", async ({
  page,
}) => {
  await open(
    page,
    {
      readAt: "2026-12-07T08:59:30",
      state: "ok",
      items: [
        {
          id: "G-1|2026-12-07T08:00",
          title: "Sabah kahvesi",
          start: "2026-12-07T08:00",
          end: "2026-12-07T08:30",
          location: "",
        },
        {
          id: "G-2|2026-12-07T08:45",
          title: "Proje durum",
          start: "2026-12-07T08:45",
          end: "2026-12-07T09:30",
          location: "Oda 3",
        },
        {
          id: "G-3|2026-12-07T14:00",
          title: "Müşteri görüşmesi",
          start: "2026-12-07T14:00",
          end: "2026-12-07T15:00",
          location: "",
        },
        {
          id: "G-4|2026-12-08T10:00",
          title: "Yarınki",
          start: "2026-12-08T10:00",
          end: "2026-12-08T11:00",
          location: "",
        },
      ],
    },
    [
      createRecord({
        id: "m1",
        type: "meeting",
        title: "Haftalık",
        sourceDate: "2026-12-07",
        createdAt: STAMP,
        updatedAt: STAMP,
      }),
    ],
  );
  const list = page.locator(".wb-meeting-list");
  await expect(list.locator("h2")).toBeHidden();
  await expect(list.locator(".wb-meeting-section")).toHaveText([
    "Bugün Outlook’ta",
    "Açık toplantılar",
  ]);
  const outlookRows = list.locator(".wb-outlook-row");
  await expect(outlookRows.locator(".wb-meeting-row-title")).toHaveText([
    "Sabah kahvesi",
    "Proje durum",
    "Müşteri görüşmesi",
  ]);
  await expect(outlookRows.nth(0)).toHaveClass(/is-old/);
  await expect(outlookRows.nth(0).locator(".wb-meeting-row-meta")).toHaveText(
    "08:00–08:30",
  );
  await expect(outlookRows.nth(1).locator(".wb-meeting-row-meta")).toHaveText(
    "Şimdi · 08:45–09:30 · Oda 3",
  );
  await expect(
    list.locator(".wb-meeting-row:not(.wb-outlook-row) .wb-meeting-row-title"),
  ).toHaveText(["Haftalık"]);
  // Starting it makes it an ODAK meeting that is going on.
  await outlookRows
    .nth(1)
    .getByRole("button", { name: "Proje durum: toplantıyı başlat" })
    .click();
  const card = page.locator(".wb-meeting");
  await expect(card.locator(".wb-meeting-title")).toHaveText("Proje durum");
  const started = (await stored(page)).find(
    (record) => record.outlookId === "G-2|2026-12-07T08:45",
  );
  expect(started).toMatchObject({
    type: "meeting",
    title: "Proje durum",
    sourceDate: "2026-12-07",
  });
  expect(typeof started.liveSince).toBe("string");
  // Once ended it is listed with ODAK's meetings, with its Outlook time.
  await card.getByRole("button", { name: "Bitir" }).click();
  await expect(outlookRows.locator(".wb-meeting-row-title")).toHaveText([
    "Sabah kahvesi",
    "Müşteri görüşmesi",
  ]);
  const own = list.locator(
    `.wb-meeting-row[data-id="${started.id}"] .wb-meeting-row-meta`,
  );
  await expect(own).toHaveText("Bugün 08:45–09:30");
  // Starting it again uses the same record.
  await list
    .locator(`.wb-meeting-row[data-id="${started.id}"]`)
    .getByRole("button", { name: "Proje durum: toplantıyı başlat" })
    .click();
  await expect(card.locator(".wb-meeting-title")).toHaveText("Proje durum");
  expect(
    (await stored(page)).filter((record) => record.title === "Proje durum"),
  ).toHaveLength(1);
});

test("the widget says why no Outlook meetings are listed", async ({ page }) => {
  await open(page, {
    readAt: "2026-12-07T08:59:30",
    state: "error",
    message: "Outlook meşgul",
    items: [],
  });
  const list = page.locator(".wb-meeting-list");
  const status = list.locator(".wb-outlook-status");
  await expect(status).toHaveText("Outlook okunamadı.");
  await expect(status).toHaveAttribute("title", "Outlook meşgul");
  await expect(list.locator("h2")).toBeHidden();
  await expect(list.locator(".wb-meeting-section")).toHaveText([
    "Bugün Outlook’ta",
    "Açık toplantılar",
  ]);
  await expect(list.locator(".wb-meeting-empty").last()).toHaveText(
    "Açık toplantı yok.",
  );
  const answer = async (feed) => {
    await page.unroute("**/ODAK-Outlook.js*");
    await page.route("**/ODAK-Outlook.js*", (route) =>
      route.fulfill(
        feed
          ? {
              contentType: "text/javascript",
              body: `window.ODAK_OUTLOOK=${JSON.stringify(feed)};`,
            }
          : { status: 404, body: "" },
      ),
    );
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  };
  const at = { readAt: "2026-12-07T08:59:30", items: [] };
  await answer({ ...at, state: "closed" });
  await expect(status).toHaveText("Outlook açık değil.");
  await expect(status).not.toHaveAttribute("title");
  await answer({ ...at, state: "new" });
  await expect(status).toHaveText(
    "Yeni Outlook okunamıyor; klasik Outlook gerekir.",
  );
  await answer({
    ...at,
    state: "ok",
    items: [
      {
        id: "yarın",
        title: "Yarınki",
        start: "2026-12-08T10:00",
        end: "2026-12-08T11:00",
        location: "",
      },
    ],
  });
  await expect(status).toHaveText("Bugün Outlook’ta toplantı yok.");
  // No file, or one not rewritten for a while: the reader is not running.
  await answer(null);
  await expect(status).toHaveText("Outlook okunmuyor.");
  await answer({ ...at, readAt: "2026-12-07T08:40:00", state: "closed" });
  await expect(status).toHaveText("Outlook okunmuyor.");
});

test("outside the Windows package nothing is said about Outlook", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "is-takip-v1",
      JSON.stringify({ version: 1, records: [] }),
    ),
  );
  let asked = false;
  await page.route("**/ODAK-Outlook.js*", (route) => {
    asked = true;
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto("/#widget");
  await page.locator("#widget-tab-meeting").click();
  const list = page.locator(".wb-meeting-list");
  await expect(list.locator("h2")).toBeVisible();
  await expect(list.locator(".wb-meeting-section")).toHaveCount(0);
  await expect(list.locator(".wb-meeting-empty")).toHaveText(
    "Açık toplantı yok.",
  );
  expect(asked).toBe(false);
});
