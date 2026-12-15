import { test, expect } from "@playwright/test";
import { createRecord } from "../../src/model.js";

const STAMP = "2026-11-01T09:00:00.000Z";
const meeting = (id, title, start, end, location = "") => ({
  id,
  title,
  start,
  end,
  location,
});
const FEED = {
  readAt: "2026-12-07T10:39:00",
  state: "ok",
  items: [
    meeting("G-0", "Haftalık durum", "2026-12-07T09:00", "2026-12-07T09:45"),
    meeting(
      "G-1",
      "Proje durum",
      "2026-12-07T10:30",
      "2026-12-07T11:30",
      "Oda 3",
    ),
    meeting(
      "G-2",
      "Müşteri görüşmesi",
      "2026-12-07T14:00",
      "2026-12-07T15:00",
      "Teams",
    ),
    meeting("G-3", "Satın alma", "2026-12-08T11:00", "2026-12-08T11:30"),
    meeting("G-4", "Kurul hazırlık", "2026-12-10T15:00", "2026-12-10T16:30"),
    meeting("G-5", "Çok ileride", "2026-12-20T10:00", "2026-12-20T11:00"),
  ],
};

async function open(page, { outlook = true, records = [] } = {}) {
  await page.clock.setFixedTime(new Date("2026-12-07T10:40:00+03:00"));
  await page.route("**/ODAK-Outlook.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript; charset=utf-8",
      body: `window.ODAK_OUTLOOK=${JSON.stringify(FEED)};`,
    }),
  );
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("outlook-main")) return;
      sessionStorage.setItem("outlook-main", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({
      version: 1,
      records: [
        createRecord({
          id: "m0",
          type: "meeting",
          title: "Haftalık durum",
          sourceDate: "2026-12-07",
          outlookId: "G-0",
          createdAt: STAMP,
          updatedAt: STAMP,
        }),
        createRecord({
          id: "m1",
          type: "meeting",
          title: "Bütçe gözden geçirme",
          sourceDate: "2026-12-05",
          createdAt: STAMP,
          updatedAt: STAMP,
        }),
        ...records,
      ],
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(outlook ? "/?outlook" : "/");
}

const stored = (page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("is-takip-v1")).records);

test("the meetings page strip lists today's Outlook meetings and opens or starts them in ODAK", async ({
  page,
}) => {
  await open(page);
  await page.locator('#nav [data-view="meeting"]').click();
  const strip = page.locator(".outlook-strip");
  await expect(strip.locator("h2")).toHaveText("Bugün Outlook’ta");
  const chips = strip.locator(".outlook-chip");
  // Today only, in time order; the coming days are on the calendar.
  await expect(chips.locator("time")).toHaveText(["09:00", "10:30", "14:00"]);
  await expect(chips.nth(0)).toHaveClass(/is-over/);
  await expect(chips.nth(0).locator(".planning-prompt-count")).toHaveText(
    "ODAK’ta",
  );
  await expect(chips.nth(1)).toHaveClass(/is-now/);
  await expect(chips.nth(1).locator(".outlook-chip-now")).toHaveText("Şimdi");
  // Only meetings not over yet can start.
  await expect(strip.locator(".outlook-chip-start")).toHaveCount(2);
  await expect(strip.getByRole("button", { name: "Takvimi aç" })).toBeVisible();
  // The Outlook time shows under an ODAK meeting started from it.
  const ownRow = page.locator('.meeting-table tr[data-id="m0"]');
  await expect(ownRow.locator(".meeting-date")).toHaveText(
    "Toplantı: 7 Ara · 09:00–09:45",
  );
  // A chip shows the meeting without making an ODAK meeting.
  const chipOpen = strip.getByRole("button", {
    name: "Proje durum (10:30–11:30 · Oda 3): Outlook toplantısını aç",
  });
  await chipOpen.click();
  const card = page.locator("#outlook-meeting-card");
  await expect(card.locator("h2")).toHaveText("Proje durum");
  await expect(card.locator(".outlook-meeting-card-when")).toHaveText(
    "7 Aralık Pazartesi · 10:30–11:30 · Oda 3",
  );
  const start = card.getByRole("button", { name: "Toplantıyı başlat" });
  await expect(start).toBeFocused();
  await expect(card.locator("input, textarea")).toHaveCount(0);
  await card.getByRole("button", { name: "Kapat", exact: true }).click();
  await expect(card).toBeHidden();
  await expect(chipOpen).toBeFocused();
  expect(
    (await stored(page)).some((record) => record.outlookId === "G-1"),
  ).toBe(false);
  // Starting it makes the ODAK meeting.
  await chipOpen.click();
  await start.click();
  await expect(card).toBeHidden();
  const details = page.locator("#meeting-record-panel");
  await expect(details.locator(".meeting-record-title")).toHaveText(
    "Proje durum",
  );
  await expect(details).toHaveAttribute("data-live", "true");
  const added = (await stored(page)).find(
    (record) => record.outlookId === "G-1",
  );
  expect(added).toMatchObject({ type: "meeting", sourceDate: "2026-12-07" });
  expect(typeof added.liveSince).toBe("string");
  await details.getByRole("button", { name: "Kapat", exact: true }).click();
  await expect(chips.nth(1).locator(".planning-prompt-count")).toHaveText(
    "ODAK’ta",
  );
  // Opening it again opens the same meeting.
  await strip
    .getByRole("button", {
      name: "Proje durum (10:30–11:30 · Oda 3): toplantıyı aç",
    })
    .click();
  await expect(details.locator(".meeting-record-title")).toHaveText(
    "Proje durum",
  );
  expect(
    (await stored(page)).filter((record) => record.outlookId === "G-1"),
  ).toHaveLength(1);
  await details.getByRole("button", { name: "Kapat", exact: true }).click();
  // The symbol starts one right away.
  await strip
    .getByRole("button", { name: "Müşteri görüşmesi: toplantıyı başlat" })
    .click();
  await expect(details).toHaveAttribute("data-live", "true");
  const started = (await stored(page)).find(
    (record) => record.outlookId === "G-2",
  );
  expect(typeof started.liveSince).toBe("string");
  // Undo takes back the start, then the adding, one step each.
  await details.getByRole("button", { name: "Kapat", exact: true }).click();
  await page.locator("#undo-button").click();
  await expect
    .poll(
      async () =>
        (await stored(page)).find((record) => record.outlookId === "G-2")
          ?.liveSince,
    )
    .toBeUndefined();
  await page.locator("#undo-button").click();
  await expect
    .poll(async () =>
      (await stored(page)).some((record) => record.outlookId === "G-2"),
    )
    .toBe(false);
});

test("the calendar shows ODAK and Outlook meetings with their times", async ({
  page,
}) => {
  await open(page);
  const calendar = page.locator(".dashboard-calendar");
  await expect(calendar.locator(".calendar-legend")).toContainText("Toplantı");
  await expect(
    calendar.locator(
      '[data-calendar-action="select-day"][data-calendar-date="2026-12-07"]',
    ),
  ).toHaveAttribute("aria-label", /3 toplantı/);
  const agenda = calendar.locator(".calendar-day-agenda");
  await expect(agenda.locator("h4").first()).toHaveText("Toplantılar");
  const meetings = agenda.locator(".calendar-entry.calendar-meeting");
  await expect(meetings.locator("strong")).toHaveText([
    "Haftalık durum",
    "Proje durum",
    "Müşteri görüşmesi",
  ]);
  await expect(meetings.nth(1).locator("small")).toHaveText(
    "10:30–11:30 · Oda 3 · Outlook",
  );
  await expect(meetings.nth(2).locator("small")).toHaveText(
    "14:00–15:00 · Teams · Outlook",
  );
  // Today's list marks the meeting going on and dims the one that is over.
  await expect(meetings.nth(0)).toHaveClass(/is-past/);
  await expect(meetings.nth(1)).toHaveClass(/is-now/);
  await expect(meetings.nth(1).locator(".calendar-entry-badge")).toHaveText(
    "Şimdi",
  );
  await expect(meetings.nth(2).locator(".calendar-entry-badge")).toHaveCount(0);
  await expect(page.locator(".page-heading button")).toHaveCount(0);
  // After the meeting the next one is marked, on the next read.
  await page.route("**/ODAK-Outlook.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript; charset=utf-8",
      body: `window.ODAK_OUTLOOK=${JSON.stringify({
        ...FEED,
        readAt: "2026-12-07T11:39:00",
      })};`,
    }),
  );
  await page.clock.setFixedTime(new Date("2026-12-07T11:40:00+03:00"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(meetings.nth(1)).toHaveClass(/is-past/);
  await expect(meetings.nth(2).locator(".calendar-entry-badge")).toHaveText(
    "Sıradaki",
  );
  // One that is over is only written up, not started.
  await meetings.nth(1).click();
  const pastCard = page.locator("#outlook-meeting-card");
  await expect(pastCard.locator("h2")).toHaveText("Proje durum");
  await expect(
    pastCard.getByRole("button", { name: "Toplantıyı başlat" }),
  ).toHaveCount(0);
  await pastCard.getByRole("button", { name: "Kapat", exact: true }).click();
  await page.route("**/ODAK-Outlook.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript; charset=utf-8",
      body: `window.ODAK_OUTLOOK=${JSON.stringify(FEED)};`,
    }),
  );
  await page.clock.setFixedTime(new Date("2026-12-07T10:40:00+03:00"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(meetings.nth(1)).toHaveClass(/is-now/);
  await expect(meetings.nth(0)).toHaveAttribute(
    "data-calendar-record-id",
    "m0",
  );
  // ODAK's own meeting on its date; Outlook ones weeks ahead too.
  await calendar
    .locator(
      '[data-calendar-action="select-day"][data-calendar-date="2026-12-05"]',
    )
    .click();
  await expect(agenda.locator(".calendar-meeting strong")).toHaveText([
    "Bütçe gözden geçirme",
  ]);
  await calendar
    .locator(
      '[data-calendar-action="select-day"][data-calendar-date="2026-12-20"]',
    )
    .click();
  await expect(agenda.locator(".calendar-meeting strong")).toHaveText([
    "Çok ileride",
  ]);
  // The search narrows meetings like the rest.
  await page.locator("#global-search").fill("müşteri");
  await calendar
    .locator(
      '[data-calendar-action="select-day"][data-calendar-date="2026-12-07"]',
    )
    .click();
  await expect(agenda.locator(".calendar-meeting strong")).toHaveText([
    "Müşteri görüşmesi",
  ]);
  await page.locator("#global-search").fill("");
  // From the large calendar an Outlook meeting shows its card; starting it
  // makes the ODAK meeting.
  await calendar.locator('[data-calendar-action="expand"]').click();
  const dialog = page.locator(".calendar-dialog");
  await expect(
    dialog.locator(".calendar-cell-entry.calendar-meeting time").first(),
  ).toHaveText("09:00");
  await dialog
    .locator('.calendar-day-agenda [data-calendar-outlook-id="G-2"]')
    .click();
  const card = page.locator("#outlook-meeting-card");
  await expect(card.locator("h2")).toHaveText("Müşteri görüşmesi");
  expect(
    (await stored(page)).some((record) => record.outlookId === "G-2"),
  ).toBe(false);
  await card.getByRole("button", { name: "Toplantıyı başlat" }).click();
  await expect(card).toBeHidden();
  await expect(dialog).not.toBeVisible();

  await expect(
    page.locator("#meeting-record-panel .meeting-record-title"),
  ).toHaveText("Müşteri görüşmesi");
  await expect(page.locator("#meeting-record-panel")).toHaveAttribute(
    "data-live",
    "true",
  );
  const opened = (await stored(page)).find(
    (record) => record.outlookId === "G-2",
  );
  expect(opened).toMatchObject({ type: "meeting", sourceDate: "2026-12-07" });
  // Now an ODAK meeting, it shows once, with its Outlook time.
  await page
    .locator("#meeting-record-panel")
    .getByRole("button", { name: "Kapat", exact: true })
    .click();
  await expect(
    agenda.locator(
      `.calendar-meeting[data-calendar-record-id="${opened.id}"] small`,
    ),
  ).toHaveText("14:00–15:00 · Teams");
  await expect(agenda.locator(".calendar-meeting")).toHaveCount(3);
});

test("without the Windows package the meetings page has no Outlook part", async ({
  page,
}) => {
  await open(page, { outlook: false });
  await expect(page.locator(".calendar-entry-badge")).toHaveCount(0);
  const agenda = page.locator(".dashboard-calendar .calendar-day-agenda");
  await expect(agenda.locator(".calendar-meeting strong")).toHaveText([
    "Haftalık durum",
  ]);
  await expect(agenda.locator(".calendar-meeting small")).toHaveText(
    "Toplantı",
  );
  await page.locator('#nav [data-view="meeting"]').click();
  await expect(page.locator(".meeting-table")).toBeVisible();
  await expect(page.locator(".outlook-strip")).toHaveCount(0);
});

test("with Outlook meetings on the calendar a deadline still opens its record", async ({
  page,
}) => {
  await open(page, {
    records: [
      createRecord({
        id: "d1",
        title: "Rapor teslimi",
        dueDate: "2026-12-08",
        createdAt: STAMP,
        updatedAt: STAMP,
      }),
    ],
  });
  const calendar = page.locator(".dashboard-calendar");
  await calendar
    .locator(
      '[data-calendar-action="select-day"][data-calendar-date="2026-12-08"]',
    )
    .click();
  const agenda = calendar.locator(".calendar-day-agenda");
  // The day has an Outlook meeting not in ODAK before the deadline.
  await expect(agenda.locator(".calendar-meeting strong")).toHaveText([
    "Satın alma",
  ]);
  await agenda.locator('[data-calendar-record-id="d1"]').click();
  await expect(page.locator("#editor")).toBeVisible();
});

test("a meeting moved in Outlook stays the ODAK meeting started from it", async ({
  page,
}) => {
  await open(page, {
    records: [
      // Started from Outlook at 10:30 with an id from 1.19; Outlook now has
      // it at 14:00 under its plain key.
      createRecord({
        id: "moved",
        type: "meeting",
        title: "Müşteri görüşmesi (ODAK)",
        sourceDate: "2026-12-07",
        outlookId: "G-2|2026-12-07T10:30",
        createdAt: STAMP,
        updatedAt: STAMP,
      }),
    ],
  });
  const agenda = page.locator(".dashboard-calendar .calendar-day-agenda");
  await expect(
    agenda.locator('.calendar-meeting[data-calendar-record-id="moved"] small'),
  ).toHaveText("14:00–15:00 · Teams");
  await expect(agenda.locator(".calendar-meeting")).toHaveCount(3);
  await page.locator('#nav [data-view="meeting"]').click();
  const chip = page.locator('.outlook-chip[data-outlook-id="G-2"]');
  await expect(chip.locator(".planning-prompt-count")).toHaveText("ODAK’ta");
  await chip
    .getByRole("button", { name: /Müşteri görüşmesi \(ODAK\).*toplantıyı aç/ })
    .click();
  await expect(
    page.locator("#meeting-record-panel .meeting-record-title"),
  ).toHaveText("Müşteri görüşmesi (ODAK)");
  expect(
    (await stored(page)).filter((record) => record.type === "meeting"),
  ).toHaveLength(3);
  await expect(
    page.locator('.meeting-table tr[data-id="moved"] .meeting-date'),
  ).toHaveText("Toplantı: 7 Ara · 14:00–15:00");
});

test("a meeting marked not going is crossed out everywhere and not started", async ({
  page,
  context,
}) => {
  await open(page);
  const agenda = page.locator(".dashboard-calendar .calendar-day-agenda");
  const entry = agenda.locator('[data-calendar-outlook-id="G-2"]');
  await entry.click();
  const card = page.locator("#outlook-meeting-card");
  await expect(card.locator("h2")).toHaveText("Müşteri görüşmesi");
  await card.getByRole("button", { name: "Girmeyeceğim" }).click();
  await expect(card).toBeHidden();
  await expect(entry).toHaveClass(/is-skipped/);
  await expect(entry.locator(".calendar-entry-badge")).toHaveCount(0);
  expect(
    (await stored(page)).some((record) => record.outlookId === "G-2"),
  ).toBe(false);
  // Its card says so and offers no start.
  await entry.click();
  await expect(card.locator(".outlook-meeting-card-kicker")).toHaveText(
    "Outlook toplantısı · girmeyeceğim",
  );
  await expect(
    card.getByRole("button", { name: "Toplantıyı başlat" }),
  ).toHaveCount(0);
  await card.getByRole("button", { name: "Kapat", exact: true }).click();
  // The meetings page strip crosses it out and has no start for it.
  await page.locator('#nav [data-view="meeting"]').click();
  const chip = page.locator('.outlook-chip[data-outlook-id="G-2"]');
  await expect(chip).toHaveClass(/is-skipped/);
  await expect(chip.locator(".outlook-chip-start")).toHaveCount(0);
  // So does the widget.
  const widget = await context.newPage();
  await widget.setViewportSize({ width: 380, height: 520 });
  await widget.route("**/ODAK-Outlook.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript; charset=utf-8",
      body: `window.ODAK_OUTLOOK=${JSON.stringify(FEED)};`,
    }),
  );
  await widget.goto("/?outlook#widget");
  await widget.locator("#widget-tab-meeting").click();
  const row = widget.locator('.wb-outlook-row[data-outlook-id="G-2"]');
  await expect(row).toHaveClass(/is-skipped/);
  await expect(row.locator('[data-wb="outlook-start"]')).toHaveCount(0);
  // Taking the mark back brings it back in both.
  await chip.locator(".outlook-chip-open").click();
  await card.getByRole("button", { name: "Gireceğim" }).click();
  await expect(chip).not.toHaveClass(/is-skipped/);
  await expect(chip.locator(".outlook-chip-start")).toHaveCount(1);
  await expect(row).not.toHaveClass(/is-skipped/);
  await widget.close();
});
