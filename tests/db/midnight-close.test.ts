import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Client } from "pg";
import {
  anonClient,
  callNext,
  connectDb,
  createShop,
  joinQueue,
  openShop,
  resetTestData,
  serviceClient,
  signInAs,
} from "./helpers";

let db: Client;

beforeAll(async () => {
  db = await connectDb();
  await resetTestData(db);
});

afterAll(async () => {
  await db.end();
});

async function shopRow(shopId: string) {
  const { rows } = await db.query(
    "select joining_state, current_queue_day_id from public.shops where id = $1",
    [shopId],
  );
  return rows[0] as { joining_state: string; current_queue_day_id: string };
}

async function ticketsOf(shopId: string) {
  const { rows } = await db.query("select * from public.tickets where shop_id = $1 order by number", [
    shopId,
  ]);
  return rows;
}

async function midnightClose() {
  const { data, error } = await serviceClient().rpc("midnight_close");
  if (error) throw new Error(error.message);
  return data;
}

describe("midnight_close", () => {
  test("closes Joining at an open Shop, touching no Ticket and not ending the Queue Day", async () => {
    const { owner, shop } = await createShop();
    const client = await signInAs(owner.email, owner.password);
    await joinQueue(shop.slug, "Ali");
    await joinQueue(shop.slug, "Siti");
    await callNext(client);
    const before = await ticketsOf(shop.id);

    const closed = await midnightClose();

    expect(closed).toBeGreaterThanOrEqual(1);
    expect(await shopRow(shop.id)).toEqual({
      joining_state: "closed",
      current_queue_day_id: shop.current_queue_day_id,
    });
    expect(await ticketsOf(shop.id)).toEqual(before);
    await expect(joinQueue(shop.slug)).rejects.toThrow("shop_closed");

    // The Owner opens the same Queue Day again in the morning.
    await openShop(client);
    expect(await joinQueue(shop.slug)).toMatchObject({ number: 3 });
  });

  test("leaves a Shop in Last Call alone, so it can still be reopened", async () => {
    const { owner, shop } = await createShop();
    const client = await signInAs(owner.email, owner.password);
    await client.rpc("start_last_call");

    await midnightClose();

    expect((await shopRow(shop.id)).joining_state).toBe("last_call");
    expect((await client.rpc("cancel_last_call")).error).toBeNull();
    expect((await shopRow(shop.id)).joining_state).toBe("open");
  });

  test("counts only the Shops it closed, so a second run counts none", async () => {
    await createShop();
    await midnightClose();

    expect(await midnightClose()).toBe(0);
  });

  test("cannot be called by a browser or an Owner", async () => {
    const { owner, shop } = await createShop();
    const client = await signInAs(owner.email, owner.password);

    expect((await anonClient().rpc("midnight_close")).error).not.toBeNull();
    expect((await client.rpc("midnight_close")).error).not.toBeNull();
    expect((await shopRow(shop.id)).joining_state).toBe("open");
  });
});
