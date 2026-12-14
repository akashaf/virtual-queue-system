import {
  expect,
  join,
  seedShop,
  seedTicket,
  setJoiningState,
  shopJoiningState,
  signInAsOwner,
  test,
} from "./helpers";

// Notifications granted, or the push explanation sheet blocks every later tap.
test.use({
  permissions: ["notifications"],
});

const CLOSED_EN =
  "Kedai Gunting Rambut Ali isn't taking new joins right now. Scan again when it opens.";
const CLOSED_MS =
  "Kedai Gunting Rambut Ali tidak menerima giliran baharu buat masa ini. Imbas semula apabila kedai dibuka.";

test("the Owner opens the Shop, and the Customer waiting at the door can join", async ({
  page,
  browser,
}) => {
  const { email, password, shop } = await seedShop();
  await seedTicket(shop.slug, "Siti");
  await setJoiningState(shop.id, "closed");

  // Closed: the notice in place of the join form, in both languages.
  await page.goto(`/s/${shop.slug}`);
  await expect(page.getByText(CLOSED_EN)).toBeVisible();
  await expect(page.getByLabel("Your name")).toHaveCount(0);
  await page.getByRole("button", { name: "BM", exact: true }).click();
  await expect(page.getByText(CLOSED_MS)).toBeVisible();
  await page.getByRole("button", { name: "EN", exact: true }).click();
  await expect(page.getByText(CLOSED_EN)).toBeVisible();

  const owner = await browser.newContext();
  const dashboard = await owner.newPage();
  await signInAsOwner(dashboard, email, password);
  await expect(dashboard.getByText("Closed", { exact: true })).toBeVisible();
  await expect(dashboard.getByRole("button", { name: "Last Call" })).toHaveCount(0);

  // Whoever is already in the Queue can be called before the Shop opens.
  await dashboard.getByRole("button", { name: "Call next" }).click();
  await expect(dashboard.getByText("Waiting 0 · In chair 1")).toBeVisible();

  await dashboard.getByRole("button", { name: "Open Shop" }).click();
  await expect(dashboard.getByText("Open", { exact: true })).toBeVisible();
  await expect(dashboard.getByRole("button", { name: "Open Shop" })).toHaveCount(0);
  await expect(dashboard.getByRole("button", { name: "Last Call" })).toBeVisible();
  await expect.poll(() => shopJoiningState(shop.id)).toBe("open");

  // The open page turns into the join form by itself, and the join goes through.
  await expect(page.getByLabel("Your name")).toBeVisible();
  await page.getByLabel("Your name").fill("Ali");
  await page.getByRole("button", { name: "Join queue" }).click();
  await expect(page.getByText("#002")).toBeVisible();
  await expect(dashboard.getByText("Ali", { exact: true })).toBeVisible();

  await owner.close();
});

test("a Customer keeps their Ticket while joining is closed, and can Leave", async ({ page }) => {
  const { shop } = await seedShop();
  await join(page, shop.slug, "Ali");
  // The device cookie comes with the join's answer, which join() does not wait for: a
  // reload before it would find this browser holding no Ticket.
  await expect(page.getByText("#001")).toBeVisible();
  await setJoiningState(shop.id, "closed");

  await page.goto(`/s/${shop.slug}`);
  await expect(page.getByText("#001")).toBeVisible();
  await page.getByRole("button", { name: "Leave queue" }).click();
  await page.getByRole("button", { name: "Leave", exact: true }).click();
  await expect(page.getByText("You left the queue")).toBeVisible();

  await page.getByRole("button", { name: "Join queue" }).click();
  await expect(page.getByText(CLOSED_EN)).toBeVisible();
});
