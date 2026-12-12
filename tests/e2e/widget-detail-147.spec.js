import { test, expect } from "@playwright/test";
import { createRecord } from "../../src/model.js";

const KEY = "is-takip-v1";
const NOW = new Date("2026-11-11T09:00:00.000Z");
const STAMP = "2026-11-01T08:00:00.000Z";
const records = [
  createRecord({
    id: "late",
    title: "CİRİT VIR dokümanlarını incele",
    dueDate: "2026-11-09",
    priority: "urgent",
    description: "Revizyon B ile karşılaştır.\nÖzellikle bölüm 3.",
    workLog: [
      {
        id: "log-1",
        date: "2026-11-10",
        note: "Bölüm 1-2 bitti",
        startedAt: STAMP,
        endedAt: STAMP,
        durationMs: 0,
        createdAt: STAMP,
      },
    ],
    createdAt: STAMP,
    updatedAt: STAMP,
  }),
  createRecord({
    id: "paused",
    title: "Kabuk gk kb rev ver",
    createdAt: STAMP,
    updatedAt: STAMP,
  }),
];
const odak = {
  version: 1,
  workSessions: {
    version: 1,
    currentId: null,
    entries: [
      {
        recordId: "paused",
        sessionId: "paused-session",
        status: "paused",
        elapsedMs: 0,
        startedAt: null,
        ownerId: null,
        updatedAt: Date.parse(STAMP),
        draftNote: "Revizyon notu yarım",
        trackTime: false,
      },
    ],
  },
};

async function openWidget(context) {
  await context.clock.setFixedTime(NOW);
  const raw = JSON.stringify({ version: 1, records, odak });
  await context.addInitScript(
    ({ key, raw }) => {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, raw);
    },
    { key: KEY, raw },
  );
  const widget = await context.newPage();
  await widget.setViewportSize({ width: 380, height: 420 });
  await widget.goto("/#widget");
  return widget;
}

test("widget work titles are only read: no details open, nothing opens in ODAK, the whole title shows on hover", async ({
  context,
}) => {
  const widget = await openWidget(context);
  // Upcoming and paused rows.
  for (const id of ["late", "paused"]) {
    const title = widget.locator(`.wb-row[data-id="${id}"] .wb-row-title`);
    await expect(title).toHaveJSProperty("tagName", "SPAN");
    await expect(title).toHaveAttribute(
      "title",
      records.find((record) => record.id === id).title,
    );
    await title.click();
    await expect(widget.locator(".wb-row-detail")).toHaveCount(0);
  }
  expect(context.pages()).toHaveLength(1);
  // The work in progress.
  await widget.locator('[data-wb="resume"][data-id="paused"]').click();
  const active = widget.locator(".wb-active .wb-title");
  await expect(active).toHaveJSProperty("tagName", "SPAN");
  await expect(active).toHaveAttribute("title", "Kabuk gk kb rev ver");
  await active.click();
  await expect(widget.locator(".wb-row-detail, #wb-active-detail")).toHaveCount(
    0,
  );
  await expect(widget.locator("#widget-work-note")).toBeVisible();
  expect(context.pages()).toHaveLength(1);
});
