import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Client } from "pg";
import {
  anonClient,
  connectDb,
  createShop,
  joinQueue,
  openShop,
  resetTestData,
  serviceClient,
  signInAs,
  type OwnerClient,
} from "./helpers";

let db: Client;

beforeAll(async () => {
  db = await connectDb();
  await resetTestData(db);
});

afterAll(async () => {
  await db.end();
});

async function joiningStateOf(shopId: string) {
  const { rows } = await db.query("select joining_state from public.shops where id = $1", [shopId]);
  return rows[0].joining_state as string;
}

async function closeShop(client: OwnerClient) {
  const { error } = await client.rpc("close_shop", { p_sign_in_max_days: 7 });
  if (error) throw new Error(error.message);
}

/** A Shop whose Owner has pressed Close Shop, with `carried` Tickets taken to the next Queue Day. */
async function closedShop({ carried = 0 } = {}) {
  const { owner, shop } = await createShop();
  const client = await signInAs(owner.email, owner.password);
  const tickets: { id: string }[] = [];
  const devices: string[] = [];
  for (let i = 0; i < carried; i++) {
    const deviceId = crypto.randomUUID();
    const { data, error } = await serviceClient().rpc("join_queue", {
      p_slug: shop.slug,
      p_device_id: deviceId,
      p_name: `Customer ${i + 1}`,
    });
    if (error) throw new Error(error.message);
    tickets.push((data as unknown as { result: { ticket: { id: string } } }).result.ticket);
    devices.push(deviceId);
  }
  await client.rpc("start_last_call");
  for (const [i, ticket] of tickets.entries()) {
    const { error } = await serviceClient().rpc("choose_last_call", {
      p_ticket_id: ticket.id,
      p_device_id: devices[i],
      p_choice: "carry",
    });
    if (error) throw new Error(error.message);
  }
  await closeShop(client);
  return { shop, client, tickets, devices };
}

describe("Joining while Closed", () => {
  test("Close Shop leaves Joining Closed, and a join is refused with shop_closed", async () => {
    const { shop } = await closedShop();

    expect(await joiningStateOf(shop.id)).toBe("closed");
    await expect(joinQueue(shop.slug)).rejects.toThrow("shop_closed");
  });

  test("a Deactivated Shop says shop_inactive first, and a device with a Ticket hears shop_closed", async () => {
    const { shop, devices } = await closedShop({ carried: 1 });
    const joinAgain = async () => {
      const { error } = await serviceClient().rpc("join_queue", {
        p_slug: shop.slug,
        p_device_id: devices[0],
        p_name: "Ali",
      });
      return error?.message;
    };

    expect(await joinAgain()).toBe("shop_closed");
    await db.query("update public.shops set is_active = false where id = $1", [shop.id]);
    expect(await joinAgain()).toBe("shop_inactive");
  });

  test("a Customer holding a Carried-over Ticket still sees it, and can Leave", async () => {
    const { shop, tickets, devices } = await closedShop({ carried: 1 });

    const { data: view } = await serviceClient().rpc("get_customer_view", {
      p_slug: shop.slug,
      p_device_id: devices[0],
    });
    expect(view).toMatchObject({
      shop: { joining_state: "closed" },
      ticket: { id: tickets[0].id, status: "waiting", carried_over: true },
    });

    const { data: left, error } = await serviceClient().rpc("leave_queue", {
      p_ticket_id: tickets[0].id,
      p_device_id: devices[0],
    });
    expect(error).toBeNull();
    expect(left).toMatchObject({ result: { ticket: { status: "left" } } });
  });

  test("Call next, Done, Undo, No-show and Remove all work before Open Shop", async () => {
    const { shop, client, tickets } = await closedShop({ carried: 3 });

    const called = await client.rpc("call_next");
    expect(called.error).toBeNull();
    expect(called.data).toMatchObject({ result: { id: tickets[0].id, number: 1 } });
    expect((await client.rpc("mark_served", { p_ticket_id: tickets[0].id })).error).toBeNull();
    expect((await client.rpc("undo_served", { p_ticket_id: tickets[0].id })).error).toBeNull();

    await client.rpc("call_next");
    await db.query(
      "update public.tickets set called_at = now() - interval '6 minutes' where id = $1",
      [tickets[1].id],
    );
    expect((await client.rpc("mark_no_show", { p_ticket_id: tickets[1].id })).error).toBeNull();
    expect((await client.rpc("remove_ticket", { p_ticket_id: tickets[2].id })).error).toBeNull();

    // None of it opens the Shop.
    expect(await joiningStateOf(shop.id)).toBe("closed");
  });

  test("Last Call is refused with shop_closed, and alerts nobody", async () => {
    const { shop, client } = await closedShop({ carried: 1 });

    const { data, error } = await client.rpc("start_last_call");

    expect(error?.message).toBe("shop_closed");
    expect(data).toBeNull();
    expect(await joiningStateOf(shop.id)).toBe("closed");
  });

  test("Reopen joining from a phone still showing Last Call does not open a closed Shop", async () => {
    const { shop, client } = await closedShop();

    const { error } = await client.rpc("cancel_last_call");

    expect(error?.message).toBe("shop_closed");
    expect(await joiningStateOf(shop.id)).toBe("closed");
  });
});

describe("open_shop", () => {
  test("opens Joining, behind the Carried-over Tickets", async () => {
    const { shop, client } = await closedShop({ carried: 2 });

    const { data, error } = await client.rpc("open_shop");

    expect(error).toBeNull();
    expect(data).toEqual({ result: { joining_state: "open" }, alerts: [] });
    expect(await joiningStateOf(shop.id)).toBe("open");
    const joined = await joinQueue(shop.slug);
    expect(joined).toMatchObject({ number: 3, position: 2 });
  });

  test("does nothing when the Shop is already open", async () => {
    const { shop, client } = await closedShop();
    await openShop(client);

    const { data, error } = await client.rpc("open_shop");

    expect(error).toBeNull();
    expect(data).toEqual({ result: { joining_state: "open" }, alerts: [] });
    expect(await joiningStateOf(shop.id)).toBe("open");
  });

  test("is refused during Last Call, which Reopen joining is for", async () => {
    const { owner, shop } = await createShop();
    const client = await signInAs(owner.email, owner.password);
    await client.rpc("start_last_call");

    const { error } = await client.rpc("open_shop");

    expect(error?.message).toBe("last_call");
    expect(await joiningStateOf(shop.id)).toBe("last_call");
  });

  test("opens only the caller's own Shop, and is not reachable without a session", async () => {
    const mine = await closedShop();
    const theirs = await closedShop();

    await openShop(mine.client);

    expect(await joiningStateOf(theirs.shop.id)).toBe("closed");
    expect((await anonClient().rpc("open_shop")).error).not.toBeNull();
    expect(await joiningStateOf(theirs.shop.id)).toBe("closed");
  });
});
