import { test, expect } from "@playwright/test";
import { createRecord } from "../../src/model.js";

const STAMP = "2026-11-01T09:00:00.000Z";
const make = (input) =>
  createRecord({ createdAt: STAMP, updatedAt: STAMP, ...input });
const meeting = (id, input) =>
  make({
    id,
    type: "meeting",
    status: "in_progress",
    sourceDate: "2026-08-18",
    ...input,
  });
const linked = (id, sourceId, type, input) =>
  make({
    id,
    type,
    status: type === "waiting" ? "waiting_response" : "planned",
    sourceFields: { __followupSource: { recordId: sourceId, type: "meeting" } },
    ...input,
  });
const decision = [
  "1) Kelepçe kompleleri sipariş tamamlandı. Test planlaması yapılması gerekmektedir ve bu karar uzun bir cümledir.",
  "2) Tedarikçi ile test tarihleri netleştirilecek.",
].join("\n");
const stored = (page, id) =>
  page.evaluate(
    (id) =>
      JSON.parse(localStorage.getItem("is-takip-v1")).records.find(
        (record) => record.id === id,
      ).decision,
    id,
  );

test("meeting rows keep two even lines; the decision symbol previews the items and opens them in the panel", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-11-16T09:00:00.000Z"));
  await page.addInitScript(
    (raw) => {
      if (sessionStorage.getItem("meeting-rows-180")) return;
      sessionStorage.setItem("meeting-rows-180", "1");
      localStorage.setItem("is-takip-v1", raw);
    },
    JSON.stringify({
      version: 1,
      records: [
        meeting("long", { title: "DYRK Test Planlaması", decision }),
        linked("long-work", "long", "daily", {
          title: "DYRK Test Planlaması deneme ve doğrulama adımları",
          dueDate: "2026-11-19",
        }),
        meeting("empty", { title: "Kısa karar", decision: "" }),
        linked("empty-work", "empty", "daily", {
          title: "Kısa karar",
          dueDate: "2026-11-10",
        }),
      ],
    }),
  );
  await page.setViewportSize({ width: 1536, height: 800 });
  await page.goto("/");
  await page.locator('#nav [data-view="meeting"]').click();
  const row = (id) =>
    page.locator(`.meeting-table tr[data-record-row][data-id="${id}"]`);
  const symbol = (id) => row(id).locator(".record-decision-trigger");
  // Two even lines: title and every box first, the dates underneath.
  await expect(row("long").locator(".meeting-date")).toHaveText(
    "Toplantı: 18 Ağu",
  );
  await expect(
    row("long").locator(
      '.meeting-linked-cell[data-route="daily"] .meeting-linked-date',
    ),
  ).toHaveText("İş teslimi: 19 Kas");
  const middles = await row("long")
    .locator(
      ".meeting-title, td.status-col > *, .meeting-linked-row > *, .row-end-actions > button",
    )
    .evaluateAll((items) =>
      items.map((item) => {
        const box = item.getBoundingClientRect();
        return box.top + box.height / 2;
      }),
    );
  expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(1.5);
  // A small square opens the linked work directly.
  await row("long").locator('.meeting-open[data-route="daily"]').click();
  await expect(page.locator('#editor [name="id"]')).toHaveValue("long-work");
  await page
    .locator("#editor")
    .getByRole("button", { name: "Vazgeç", exact: true })
    .click();
  await expect(
    row("long").locator('.meeting-open[data-route="daily"]'),
  ).toBeFocused();
  await expect(row("empty").locator(".meeting-linked-date")).toHaveClass(
    /is-late/,
  );
  await expect(row("long")).not.toContainText("Kelepçe");
  const heights = await page
    .locator(".meeting-table tbody tr[data-record-row]")
    .evaluateAll((rows) =>
      rows.map((item) => Math.round(item.getBoundingClientRect().height)),
    );
  expect(Math.max(...heights)).toBeLessThan(76);
  // The symbol carries the decisions' progress; its bubble lists the items
  // and closes as soon as the pointer leaves.
  await expect(symbol("long")).not.toHaveClass(/is-empty/);
  await expect(symbol("long")).toContainText("0/2");
  await expect(symbol("empty")).toHaveClass(/is-empty/);
  await symbol("long").hover();
  const bubble = page.locator("#record-note-popover");
  await expect(bubble).toBeVisible();
  await expect(bubble).toHaveAttribute("data-preview-kind", "decision");
  await expect(bubble.locator(".record-note-heading strong")).toHaveText(
    "Toplantı maddeleri · 0/2",
  );
  await expect(page.locator("#record-note-body li")).toHaveText([
    /^☐Kelepçe kompleleri/,
    "☐Tedarikçi ile test tarihleri netleştirilecek.",
  ]);
  await page.mouse.move(2, 2);
  await expect(bubble).toBeHidden();
  await symbol("empty").hover();
  await page.waitForTimeout(200);
  await expect(bubble).toBeHidden();
  await page.mouse.move(2, 2);
  // A click opens the meeting's items, where a decision is ticked and a new
  // one written; each is one Undo step.
  await symbol("long").click();
  const detail = page.locator("#meeting-record-panel");
  await expect(detail).toHaveAttribute("data-record-id", "long");
  await expect(
    detail.locator('[data-meeting-section-heading="items"]'),
  ).toBeFocused();
  await detail
    .getByRole("checkbox", { name: /^Tedarikçi ile test tarihleri/ })
    .click();
  await expect(symbol("long")).toContainText("1/2");
  await detail.locator("#meeting-item-input").fill("Yeni madde.");
  await detail.locator("#meeting-item-input").press("Enter");
  await expect(detail.locator("#meeting-item-input")).toBeFocused();
  await expect(detail.locator("#meeting-item-input")).toHaveValue("");
  await expect
    .poll(() => stored(page, "long"))
    .toBe(`${decision.replace(/^\d\) /gm, "")}\nYeni madde.`);
  await expect(symbol("long")).toContainText("1/3");
  await page.getByRole("button", { name: "Geri al", exact: true }).click();
  await expect(symbol("long")).toContainText("1/2");
  await detail.getByRole("button", { name: "Kapat", exact: true }).click();
  // An empty meeting gets its first item from its faint symbol.
  await symbol("empty").click();
  await detail.locator("#meeting-item-input").fill("İlk karar.");
  await detail.locator("#meeting-item-input").press("Enter");
  await expect.poll(() => stored(page, "empty")).toBe("İlk karar.");
  await expect(symbol("empty")).not.toHaveClass(/is-empty/);
  await detail.getByRole("button", { name: "Kapat", exact: true }).click();
  // The title still opens the details panel.
  await row("long").locator(".meeting-title").click();
  await expect(page.locator("#meeting-record-panel")).toHaveAttribute(
    "data-record-id",
    "long",
  );
  await page
    .locator("#meeting-record-panel")
    .getByRole("button", { name: "Kapat", exact: true })
    .click();
  // No window width makes the list scroll sideways.
  for (const width of [1100, 880, 879, 780, 600]) {
    await page.setViewportSize({ width, height: 800 });
    expect(
      await page.evaluate(() => {
        const wrap = document.querySelector(".meeting-table").parentElement;
        return [
          document.documentElement.scrollWidth <= innerWidth,
          wrap.scrollWidth <= wrap.clientWidth,
        ];
      }),
      `${width}px`,
    ).toEqual([true, true]);
  }
});

test("a long meeting title wraps like the other lists while its boxes stay on the first line", async ({
  page,
}) => {
  const title =
    "DYRK Test Planlaması hakkında yapılan toplantı denemesi ve sonuçlarının değerlendirilmesi";
  await page.addInitScript(
    (raw) => localStorage.setItem("is-takip-v1", raw),
    JSON.stringify({
      version: 1,
      records: [meeting("wrap", { title, decision: "Karar." })],
    }),
  );
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto("/");
  await page
    .locator('#nav [data-view="meeting"]')
    .evaluate((item) => item.click());
  const row = page.locator(
    '.meeting-table tr[data-record-row][data-id="wrap"]',
  );
  const name = row.locator(".meeting-title");
  await expect(name).toHaveText(title);
  const geometry = await row.evaluate((element) => {
    const box = (selector) =>
      element.querySelector(selector).getBoundingClientRect();
    const titleBox = box(".meeting-title");
    const symbol = box(".record-decision-trigger");
    return {
      lines: Math.round(
        titleBox.height /
          parseFloat(
            getComputedStyle(element.querySelector(".meeting-title"))
              .lineHeight,
          ),
      ),
      clipped:
        element.querySelector(".meeting-title").scrollWidth >
        element.querySelector(".meeting-title").clientWidth + 1,
      symbolMiddle: symbol.top + symbol.height / 2,
      titleMiddle: titleBox.top + titleBox.height / 2,
      symbolRightOfTitle: symbol.left >= titleBox.right,
      statusTop: box("td.status-col > *").top,
      rowTop: element.getBoundingClientRect().top,
    };
  });
  expect(geometry.lines).toBeGreaterThan(1);
  expect(geometry.clipped).toBe(false);
  expect(geometry.symbolRightOfTitle).toBe(true);
  expect(
    Math.abs(geometry.symbolMiddle - geometry.titleMiddle),
  ).toBeLessThanOrEqual(2);
  expect(geometry.statusTop - geometry.rowTop).toBeLessThan(24);
});
