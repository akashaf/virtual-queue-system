import {
  backdateCalls,
  callAndGiveUp,
  expect,
  join,
  seedJoinBan,
  seedShop,
  signInAsOwner,
  test,
} from "./helpers";

test.use({
  permissions: ["notifications"],
});

test("a Customer leaves the queue, and the Owner's board empties", async ({
  page,
  browser,
}) => {
  const { email, password, shop } = await seedShop();
  await join(page, shop.slug, "Ali");

  const owner = await browser.newContext();
  const dashboard = await owner.newPage();
  await signInAsOwner(dashboard, email, password);
  await expect(dashboard.getByText("Waiting 1 · In chair 0")).toBeVisible();

  await page.getByRole("button", { name: "Leave queue" }).click();
  await expect(page.getByText("Leave the queue?")).toBeVisible();
  await page.getByRole("button", { name: "Leave", exact: true }).click();

  await expect(page.getByText("You left the queue")).toBeVisible();
  await expect(dashboard.getByText("Waiting 0 · In chair 0")).toBeVisible();

  // Tapping past it is what brings the join form back.
  await page.getByRole("button", { name: "Join queue" }).click();
  await expect(page.getByLabel("Your name")).toBeVisible();

  await owner.close();
});

test("a Customer who changed their mind can stay", async ({ page }) => {
  const { shop } = await seedShop();
  await join(page, shop.slug, "Ali");

  await page.getByRole("button", { name: "Leave queue" }).click();
  await page.getByRole("button", { name: "Stay in the queue" }).click();

  await expect(page.getByText("#001")).toBeVisible();
});

test("the Owner removes a Customer, and their page says so", async ({
  page,
  browser,
}) => {
  const { email, password, shop } = await seedShop();
  await join(page, shop.slug, "Ali");

  const owner = await browser.newContext();
  const dashboard = await owner.newPage();
  await signInAsOwner(dashboard, email, password);

  await dashboard.getByRole("button", { name: "More for #001" }).click();
  await dashboard.getByRole("menuitem", { name: "Remove" }).click();
  await expect(dashboard.getByText("Remove #001 · Ali?")).toBeVisible();
  await dashboard.getByRole("button", { name: "Remove", exact: true }).click();

  await expect(page.getByText("Your ticket was removed")).toBeVisible();
  await expect(dashboard.getByText("Waiting 0 · In chair 0")).toBeVisible();

  await owner.close();
});

test("No-show waits five minutes, then lets the Customer come back", async ({
  page,
  browser,
}) => {
  const { email, password, shop } = await seedShop();
  await join(page, shop.slug, "Ali");

  const owner = await browser.newContext();
  const dashboard = await owner.newPage();
  await signInAsOwner(dashboard, email, password);
  await dashboard.getByRole("button", { name: "Call next" }).click();
  await expect(page.getByText("It's your turn")).toBeVisible();

  // The chair waits with the Customer, counting down rather than going quiet.
  const noShow = dashboard.getByRole("button", { name: /No-show/ });
  await expect(noShow).toBeDisabled();
  await expect(noShow).toContainText(/No-show \d:\d\d/);

  await backdateCalls(shop.id, 6);
  await dashboard.goto("/dashboard");
  await dashboard.getByRole("button", { name: /^No-show for #\d{3}$/ }).click();

  await expect(page.getByText("You missed your turn")).toBeVisible();
  await expect(dashboard.getByText("Waiting 0 · In chair 0")).toBeVisible();

  // Join again is the ordinary join form: a fresh Join, at the back.
  await page.getByRole("button", { name: "Join again" }).click();
  await page.getByLabel("Your name").fill("Ali");
  await page.getByRole("button", { name: "Join queue" }).click();

  await expect(page.getByText("#002")).toBeVisible();
  await expect(dashboard.getByText("Waiting 1 · In chair 0")).toBeVisible();

  await owner.close();
});

const WARNING =
  "Miss one more turn here in the next 30 days and you won't be able to join for 30 days.";
const WARNING_MS =
  "Jika anda terlepas satu lagi giliran di sini dalam 30 hari akan datang, anda tidak boleh menyertai giliran selama 30 hari.";

/** The Malaysian date `days` from now, as the Customer page writes it. */
function malaysianDate(days: number, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "Asia/Kuala_Lumpur",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(Date.now() + days * 24 * 60 * 60 * 1000);
}

test("a Customer is warned after a second No-show, and the third starts a Join Ban", async ({
  page,
  browser,
}) => {
  const { email, password, shop } = await seedShop();
  await join(page, shop.slug, "Ali");
  await expect(page.getByText("#001")).toBeVisible();

  const owner = await browser.newContext();
  const dashboard = await owner.newPage();
  await signInAsOwner(dashboard, email, password);
  const joinAgain = async (number: string) => {
    await page.getByRole("button", { name: "Join again" }).click();
    await page.getByLabel("Your name").fill("Ali");
    await page.getByRole("button", { name: "Join queue" }).click();
    await expect(page.getByText(number)).toBeVisible();
  };

  await callAndGiveUp(dashboard, shop.id);
  await expect(page.getByText("You missed your turn")).toBeVisible();
  await expect(page.getByText(WARNING)).toHaveCount(0);
  await joinAgain("#002");

  await callAndGiveUp(dashboard, shop.id);
  await expect(page.getByText("You missed your turn")).toBeVisible();
  await expect(page.getByText(WARNING)).toBeVisible();
  await page.getByRole("button", { name: "BM", exact: true }).click();
  await expect(page.getByText(WARNING_MS)).toBeVisible();
  await page.getByRole("button", { name: "EN", exact: true }).click();
  await expect(page.getByText(WARNING)).toBeVisible();
  await joinAgain("#003");

  await callAndGiveUp(dashboard, shop.id);
  await expect(page.getByText("You missed your turn")).toBeVisible();
  await expect(page.getByText(WARNING)).toHaveCount(0);
  await page.getByRole("button", { name: "Join again" }).click();
  await expect(
    page.getByText(
      `You've missed 3 turns here recently. You can join again on ${malaysianDate(30, "en-MY")}.`,
    ),
  ).toBeVisible();
  await expect(page.getByLabel("Your name")).toHaveCount(0);
  await page.getByRole("button", { name: "BM", exact: true }).click();
  await expect(
    page.getByText(
      `Anda telah terlepas 3 giliran di sini baru-baru ini. Anda boleh menyertai semula pada ${malaysianDate(30, "ms-MY")}.`,
    ),
  ).toBeVisible();

  await owner.close();
});

test("a join form left open when a Join Ban starts shows the ban once it is sent", async ({
  page,
}) => {
  const { shop } = await seedShop();
  await join(page, shop.slug, "Ali");
  await expect(page.getByText("#001")).toBeVisible();
  await page.getByRole("button", { name: "Leave queue" }).click();
  await page.getByRole("button", { name: "Leave", exact: true }).click();
  await page.getByRole("button", { name: "Join queue" }).click();
  await page.getByLabel("Your name").fill("Ali");

  // No refetch gets through, so the page cannot know of the ban before the press.
  await page.route("**/api/s/*/me", (route) => route.abort());
  const device = (await page.context().cookies()).find(({ name }) => name === "vq_device");
  await seedJoinBan(shop.id, device!.value, 10);
  await page.getByRole("button", { name: "Join queue" }).click();

  await expect(
    page.getByText(`You can join again on ${malaysianDate(10, "en-MY")}.`),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
});
