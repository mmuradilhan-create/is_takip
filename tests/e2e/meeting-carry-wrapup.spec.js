import { test, expect } from "@playwright/test";
import { createRecord } from "../../src/model.js";

const STAMP = "2026-11-01T09:00:00.000Z";
const meeting = (id, sourceDate, items, extra = {}) =>
  createRecord({
    id,
    type: "meeting",
    title: "Haftalık",
    status: "in_progress",
    sourceDate,
    meetingItems: items,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...extra,
  });
const records = (page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("is-takip-v1")).records);

async function open(page, list) {
  await page.clock.setFixedTime(new Date("2026-12-07T10:40:00+03:00"));
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("carry-wrapup")) return;
      sessionStorage.setItem("carry-wrapup", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({ version: 1, records: list }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
}

test("the previous meeting's open decisions are taken into this one", async ({
  page,
}) => {
  await open(page, [
    meeting("w2", "2026-11-30", [
      { id: "a", kind: "decision", text: "Bütçeyi netleştir", done: false },
      { id: "b", kind: "decision", text: "Bitmiş karar", done: true },
      { id: "n", kind: "note", text: "Bir not" },
    ]),
    meeting("w3", "2026-12-07", []),
  ]);
  await page.locator('.meeting-table tr[data-id="w3"] .meeting-title').click();
  const panel = page.locator("#meeting-record-panel");
  const carry = panel.locator(".meeting-carry");
  await expect(carry.locator("h4")).toContainText(
    "Geçen toplantıdan açık kalanlar",
  );
  await expect(carry.locator(".meeting-carry-text")).toHaveText([
    "Bütçeyi netleştir",
  ]);
  await carry
    .getByRole("button", { name: "Bütçeyi netleştir: bu toplantıya al" })
    .click();
  await expect(carry).toHaveCount(0);
  await expect(panel.locator(".meeting-item-text")).toHaveText([
    "Bütçeyi netleştir",
  ]);
  const saved = await records(page);
  const before = saved.find((record) => record.id === "w2");
  expect(before.meetingItems.find((item) => item.id === "a").carriedTo).toBe(
    "w3",
  );
  const now = saved.find((record) => record.id === "w3");
  expect(now.meetingItems[0].carriedFrom).toBe("w2:a");
});

test("ending a meeting offers to make its open decisions into works and follow-ups", async ({
  page,
}) => {
  await open(page, [
    meeting(
      "m1",
      "2026-12-07",
      [
        { id: "a", kind: "decision", text: "Teklifi hazırla", done: false },
        { id: "b", kind: "decision", text: "Tedarikçiden dönüş", done: false },
        { id: "c", kind: "decision", text: "Bekleyecek", done: false },
        { id: "d", kind: "decision", text: "Yapıldı", done: true },
      ],
      { liveSince: "2026-12-07T07:30:00.000Z" },
    ),
  ]);
  await page.locator('.meeting-table tr[data-id="m1"] .meeting-title').click();
  const panel = page.locator("#meeting-record-panel");
  await panel.getByRole("button", { name: "Toplantıyı bitir" }).click();
  const wrap = page.locator("#meeting-wrapup");
  await expect(wrap).toBeVisible();
  await expect(wrap.locator(".meeting-wrapup-text")).toHaveText([
    "Teklifi hazırla",
    "Tedarikçiden dönüş",
    "Bekleyecek",
  ]);
  const row = (text) =>
    wrap.locator(".meeting-wrapup-list > li").filter({ hasText: text });
  await row("Teklifi hazırla").getByText("İş", { exact: true }).click();
  await row("Tedarikçiden dönüş").getByText("Takip", { exact: true }).click();
  await wrap.getByRole("button", { name: "Uygula" }).click();
  await expect(wrap).toBeHidden();
  const saved = await records(page);
  const work = saved.find((record) => record.title === "Teklifi hazırla");
  const follow = saved.find((record) => record.title === "Tedarikçiden dönüş");
  expect(work).toMatchObject({ type: "daily" });
  expect(follow).toMatchObject({ type: "waiting" });
  for (const record of [work, follow])
    expect(record.sourceFields.__followupSource.recordId).toBe("m1");
  const items = saved.find((record) => record.id === "m1").meetingItems;
  expect(items.find((item) => item.id === "a").targetId).toBe(work.id);
  expect(items.find((item) => item.id === "b").targetId).toBe(follow.id);
  expect(items.find((item) => item.id === "c").targetId).toBeUndefined();
  expect(saved.some((record) => record.title === "Bekleyecek")).toBe(false);
  // One Undo takes both back.
  await page.locator("#undo-button").click();
  await expect
    .poll(
      async () =>
        (await records(page)).filter((record) => record.type !== "meeting")
          .length,
    )
    .toBe(0);
});

test("a meeting ended with nothing open does not ask", async ({ page }) => {
  await open(page, [
    meeting(
      "m1",
      "2026-12-07",
      [{ id: "d", kind: "decision", text: "Yapıldı", done: true }],
      { liveSince: "2026-12-07T07:30:00.000Z" },
    ),
  ]);
  await page.locator('.meeting-table tr[data-id="m1"] .meeting-title').click();
  await page
    .locator("#meeting-record-panel")
    .getByRole("button", { name: "Toplantıyı bitir" })
    .click();
  await expect(page.locator("#meeting-wrapup")).toBeHidden();
});
