import { type Page } from "@playwright/test";
import {
  callAndGiveUp,
  expect,
  join,
  seedShop,
  seedTicket,
  setJoiningState,
  startQueueDay,
  signInAsOwner,
  test,
} from "./helpers";

/**
 * Screenshots of every Customer state, and the board before Open Shop, at the
 * 360px floor, in light and dark, into `.shots/` (`bun run shots`). Not tests:
 * nothing here asserts a design, it only waits for each state so a reviewer — or
 * an agent that cannot open a browser — can look at the rendered page.
 */

test.use({
  permissions: ["notifications"],
  viewport: { width: 360, height: 780 },
});

for (const scheme of ["light", "dark"] as const) {
  test.describe(scheme, () => {
    test.use({ colorScheme: scheme });

    const shot = (page: Page, name: string) =>
      page.screenshot({ path: `.shots/customer-${name}-${scheme}.png`, fullPage: true });

    test("join form", async ({ page }) => {
      const { shop } = await seedShop();
      await seedTicket(shop.slug, "Siti");
      await page.goto(`/s/${shop.slug}`);
      await expect(page.getByText("1 person waiting now")).toBeVisible();
      await shot(page, "join");
    });

    test("joining closed", async ({ page }) => {
      const { shop } = await seedShop();
      await setJoiningState(shop.id, "closed");
      await page.goto(`/s/${shop.slug}`);
      await expect(page.getByText("isn't taking new joins right now")).toBeVisible();
      await shot(page, "joining-closed");
    });

    test("second No-show, then a Join Ban", async ({ page, browser }) => {
      const { email, password, shop } = await seedShop();
      const owner = await browser.newContext();
      const dashboard = await owner.newPage();
      await signInAsOwner(dashboard, email, password);

      for (const turn of [1, 2, 3]) {
        if (turn === 1) await page.goto(`/s/${shop.slug}`);
        else await page.getByRole("button", { name: "Join again" }).click();
        await page.getByLabel("Your name").fill("Ali");
        await page.getByRole("button", { name: "Join queue" }).click();
        await expect(page.getByText(`#00${turn}`)).toBeVisible();
        await callAndGiveUp(dashboard, shop.id);
        await expect(page.getByText("You missed your turn")).toBeVisible();
        if (turn === 2) {
          await expect(page.getByText("Miss one more turn here")).toBeVisible();
          await shot(page, "no-show-warning");
        }
      }
      await owner.close();

      await page.getByRole("button", { name: "Join again" }).click();
      await expect(page.getByText("You've missed 3 turns here recently.")).toBeVisible();
      await shot(page, "join-ban");
    });

    test("owner board, joining closed", async ({ page }) => {
      const { email, password, shop } = await seedShop();
      await seedTicket(shop.slug, "Siti");
      await setJoiningState(shop.id, "closed");
      await signInAsOwner(page, email, password);
      await expect(page.getByRole("button", { name: "Open Shop" })).toBeVisible();
      await page.screenshot({ path: `.shots/owner-joining-closed-${scheme}.png`, fullPage: true });
    });

    test("waiting, then out of date", async ({ page, context }) => {
      // Four ahead, against the default threshold of three: plain Waiting.
      const { shop } = await seedShop();
      for (const name of ["Siti", "Ahmad", "Mei", "Raj"]) await seedTicket(shop.slug, name);
      await join(page, shop.slug, "Ali");
      await expect(page.getByText("4 people ahead of you")).toBeVisible();
      await shot(page, "waiting");

      await context.setOffline(true);
      await expect(page.getByText("Not up to date")).toBeVisible();
      await shot(page, "out-of-date");
    });

    test("heads-up", async ({ page }) => {
      const { email, password, shop } = await seedShop();
      await startQueueDay(shop.slug, email, password);
      await seedTicket(shop.slug, "Siti");
      await join(page, shop.slug, "Ali");
      await expect(page.getByText("Head back to the shop now")).toBeVisible();
      await shot(page, "heads-up");
    });

    test("not calling yet", async ({ page }) => {
      // First in a Queue Day nobody has been called in, as after Close Shop.
      const { shop } = await seedShop();
      await join(page, shop.slug, "Ali");
      await expect(page.getByText("You're first in line.", { exact: false })).toBeVisible();
      await shot(page, "not-calling-yet");
    });

    test("called, then left", async ({ page, browser }) => {
      const { email, password, shop } = await seedShop();
      await join(page, shop.slug, "Ali");

      const owner = await browser.newContext();
      const dashboard = await owner.newPage();
      await signInAsOwner(dashboard, email, password);
      await dashboard.getByRole("button", { name: "Call next" }).click();
      await expect(page.getByText("It's your turn")).toBeVisible();
      await shot(page, "called");
      await owner.close();

      await page.getByRole("button", { name: "Leave queue" }).click();
      await page.getByRole("button", { name: "Leave", exact: true }).click();
      await expect(page.getByText("You left the queue")).toBeVisible();
      await shot(page, "left");
    });
  });
}
