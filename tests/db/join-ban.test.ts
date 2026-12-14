import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Client } from "pg";
import {
  callNext,
  connectDb,
  createShop,
  resetTestData,
  serviceClient,
  signInAs,
  type OwnerClient,
} from "./helpers";

const DAY_MS = 24 * 60 * 60 * 1000;

let db: Client;

beforeAll(async () => {
  db = await connectDb();
  await resetTestData(db);
});

afterAll(async () => {
  await db.end();
});

async function openedShop() {
  const { owner, shop } = await createShop();
  return { shop, owner: await signInAs(owner.email, owner.password) };
}

function tryJoin(slug: string, deviceId: string) {
  return serviceClient().rpc("join_queue", {
    p_slug: slug,
    p_device_id: deviceId,
    p_name: "Ali",
  });
}

async function join(slug: string, deviceId: string) {
  const { data, error } = await tryJoin(slug, deviceId);
  if (error) throw new Error(error.message);
  return (data as unknown as { result: { ticket: { id: string } } }).result.ticket;
}

/** The device joins, is called, and never comes. */
async function missTurn(owner: OwnerClient, slug: string, deviceId: string) {
  const ticket = await join(slug, deviceId);
  await callNext(owner);
  await db.query(
    "update public.tickets set called_at = now() - interval '6 minutes' where id = $1",
    [ticket.id],
  );
  const { error } = await owner.rpc("mark_no_show", { p_ticket_id: ticket.id });
  if (error) throw new Error(error.message);
  return ticket;
}

async function missTurns(owner: OwnerClient, slug: string, deviceId: string, times: number) {
  for (let i = 0; i < times; i++) await missTurn(owner, slug, deviceId);
}

/** Moves everything a device has done at any Shop `ago` (a Postgres interval) into the past. */
async function timePasses(deviceId: string, ago: string) {
  await db.query(
    "update public.tickets set finished_at = finished_at - $1::interval where device_id = $2",
    [ago, deviceId],
  );
  await db.query(
    `update public.join_bans
     set starts_at = starts_at - $1::interval, ends_at = ends_at - $1::interval
     where device_id = $2`,
    [ago, deviceId],
  );
}

async function joinError(slug: string, deviceId: string) {
  return (await tryJoin(slug, deviceId)).error?.message;
}

/** What the Customer page is told about bans. */
async function banView(slug: string, deviceId?: string) {
  const { data, error } = await serviceClient().rpc("get_customer_view", {
    p_slug: slug,
    ...(deviceId === undefined ? {} : { p_device_id: deviceId }),
  });
  if (error) throw new Error(error.message);
  const { join_ban, next_no_show_bans } = data as unknown as {
    join_ban: { ends_at: string } | null;
    next_no_show_bans: boolean;
  };
  return { join_ban, next_no_show_bans };
}

async function runCleanup() {
  const { data, error } = await serviceClient().rpc("erase_expired_personal_data");
  if (error) throw new Error(error.message);
  return data as unknown as { deleted_join_bans: number };
}

async function banCount(deviceId: string) {
  const { rows } = await db.query(
    "select count(*)::int as n from public.join_bans where device_id = $1",
    [deviceId],
  );
  return rows[0].n as number;
}

describe("a Join Ban", () => {
  test("starts at the third No-show within 30 days and refuses a join for 30 days", async () => {
    const { shop, owner } = await openedShop();
    const device = crypto.randomUUID();
    await missTurn(owner, shop.slug, device);
    await missTurn(owner, shop.slug, device);
    const third = await missTurn(owner, shop.slug, device);

    const { error } = await tryJoin(shop.slug, device);

    expect(error?.message).toBe("join_banned");
    const { rows } = await db.query("select finished_at from public.tickets where id = $1", [
      third.id,
    ]);
    // The refusal says when the ban ends, for the page to show.
    expect(new Date(error!.details).getTime()).toBe(rows[0].finished_at.getTime() + 30 * DAY_MS);
  });

  test("does not start while three No-shows are spread over more than 30 days", async () => {
    const { shop, owner } = await openedShop();
    const device = crypto.randomUUID();
    await missTurn(owner, shop.slug, device);
    await timePasses(device, "15 days");
    await missTurn(owner, shop.slug, device);
    await timePasses(device, "15 days 1 minute");
    await missTurn(owner, shop.slug, device);

    await expect(join(shop.slug, device)).resolves.toBeDefined();
  });

  test("starts when the first of three No-shows is just inside the 30 days", async () => {
    const { shop, owner } = await openedShop();
    const device = crypto.randomUUID();
    await missTurns(owner, shop.slug, device, 2);
    await timePasses(device, "30 days -1 minute");
    await missTurn(owner, shop.slug, device);

    expect(await joinError(shop.slug, device)).toBe("join_banned");
  });

  test("counts only No-shows, never Served, Left or Removed", async () => {
    const { shop, owner } = await openedShop();
    const device = crypto.randomUUID();
    await missTurns(owner, shop.slug, device, 2);

    const served = await join(shop.slug, device);
    await callNext(owner);
    expect((await owner.rpc("mark_served", { p_ticket_id: served.id })).error).toBeNull();
    const left = await join(shop.slug, device);
    const leave = await serviceClient().rpc("leave_queue", {
      p_ticket_id: left.id,
      p_device_id: device,
    });
    expect(leave.error).toBeNull();
    const removed = await join(shop.slug, device);
    expect((await owner.rpc("remove_ticket", { p_ticket_id: removed.id })).error).toBeNull();

    await expect(join(shop.slug, device)).resolves.toBeDefined();
  });

  test("ignores No-shows from before bans existed", async () => {
    const { shop, owner } = await openedShop();
    const device = crypto.randomUUID();
    await missTurns(owner, shop.slug, device, 2);
    // What the migration left on them: a No-show with the column's default.
    await db.query(
      "update public.tickets set counts_toward_join_ban = default where device_id = $1",
      [device],
    );
    await missTurn(owner, shop.slug, device);

    await expect(join(shop.slug, device)).resolves.toBeDefined();
  });

  test("ends after 30 days, and counting starts afresh", async () => {
    const { shop, owner } = await openedShop();
    const device = crypto.randomUUID();
    await missTurns(owner, shop.slug, device, 3);

    await timePasses(device, "30 days -1 minute");
    expect(await joinError(shop.slug, device)).toBe("join_banned");
    await timePasses(device, "1 minute");

    // Two more are not enough; the third starts a new ban, with the old one's
    // row still there until the nightly job.
    await missTurns(owner, shop.slug, device, 2);
    await missTurn(owner, shop.slug, device);
    expect(await joinError(shop.slug, device)).toBe("join_banned");
  });

  test("holds at one Shop and for one device only", async () => {
    const here = await openedShop();
    const elsewhere = await openedShop();
    const device = crypto.randomUUID();
    await missTurns(here.owner, here.shop.slug, device, 2);
    await missTurn(elsewhere.owner, elsewhere.shop.slug, device);
    // Three No-shows, but no three at one Shop.
    await missTurn(here.owner, here.shop.slug, device);

    expect(await joinError(here.shop.slug, device)).toBe("join_banned");
    await expect(join(elsewhere.shop.slug, device)).resolves.toBeDefined();
    await expect(join(here.shop.slug, crypto.randomUUID())).resolves.toBeDefined();
  });

  test("is named after the Shop's own refusals, and before a full Queue", async () => {
    const { shop, owner } = await openedShop();
    const device = crypto.randomUUID();
    await missTurns(owner, shop.slug, device, 3);
    const set = (assignment: string) =>
      db.query(`update public.shops set ${assignment} where id = $1`, [shop.id]);

    await join(shop.slug, crypto.randomUUID());
    await set("max_queue_size = 1");
    expect(await joinError(shop.slug, device)).toBe("join_banned");
    await set("joining_state = 'last_call'");
    expect(await joinError(shop.slug, device)).toBe("last_call");
    await set("joining_state = 'closed'");
    expect(await joinError(shop.slug, device)).toBe("shop_closed");
    await set("is_active = false");
    expect(await joinError(shop.slug, device)).toBe("shop_inactive");
  });

  test("cannot be undone by the Owner, because a No-show is final", async () => {
    const { shop, owner } = await openedShop();
    const device = crypto.randomUUID();
    await missTurns(owner, shop.slug, device, 2);
    const third = await missTurn(owner, shop.slug, device);

    const { error } = await owner.rpc("undo_served", { p_ticket_id: third.id });

    expect(error?.message).toBe("ticket_not_found");
    expect(await joinError(shop.slug, device)).toBe("join_banned");
  });
});

describe("the Customer view of a Join Ban", () => {
  test("warns after the second No-show only, then gives the ban's end", async () => {
    const { shop, owner } = await openedShop();
    const device = crypto.randomUUID();
    const nothing = { join_ban: null, next_no_show_bans: false };
    expect(await banView(shop.slug)).toEqual(nothing);
    expect(await banView(shop.slug, device)).toEqual(nothing);

    await missTurn(owner, shop.slug, device);
    expect(await banView(shop.slug, device)).toEqual(nothing);
    await missTurn(owner, shop.slug, device);
    expect(await banView(shop.slug, device)).toEqual({ join_ban: null, next_no_show_bans: true });
    await missTurn(owner, shop.slug, device);

    const refusal = (await tryJoin(shop.slug, device)).error!;
    expect(await banView(shop.slug, device)).toEqual({
      join_ban: { ends_at: refusal.details },
      next_no_show_bans: false,
    });
    expect(await banView(shop.slug, crypto.randomUUID())).toEqual(nothing);

    await timePasses(device, "30 days");
    expect(await banView(shop.slug, device)).toEqual(nothing);
  });

  test("does not warn a banned device once its first No-show is over 30 days old", async () => {
    const { shop, owner } = await openedShop();
    const device = crypto.randomUUID();
    await missTurn(owner, shop.slug, device);
    await timePasses(device, "30 days -1 minute");
    await missTurns(owner, shop.slug, device, 2);
    await timePasses(device, "2 minutes");

    expect(await banView(shop.slug, device)).toEqual({
      join_ban: { ends_at: expect.any(String) },
      next_no_show_bans: false,
    });
  });

  test("still gives the ban on a later Queue Day, when the device has no Ticket to show", async () => {
    const { shop, owner } = await openedShop();
    const device = crypto.randomUUID();
    await missTurns(owner, shop.slug, device, 3);
    const { error } = await owner.rpc("close_shop", { p_sign_in_max_days: 7 });
    if (error) throw new Error(error.message);

    expect((await banView(shop.slug, device)).join_ban).toEqual({ ends_at: expect.any(String) });
  });
});

describe("the nightly job and Join Bans", () => {
  test("deletes the bans that have ended, and keeps the rest", async () => {
    const { shop, owner } = await openedShop();
    const ended = crypto.randomUUID();
    const running = crypto.randomUUID();
    await missTurns(owner, shop.slug, ended, 3);
    await missTurns(owner, shop.slug, running, 3);
    await runCleanup();
    await timePasses(ended, "30 days");
    await timePasses(running, "30 days -1 minute");

    expect((await runCleanup()).deleted_join_bans).toBe(1);

    expect(await banCount(ended)).toBe(0);
    expect(await banCount(running)).toBe(1);
    expect((await runCleanup()).deleted_join_bans).toBe(0);
  });
});
