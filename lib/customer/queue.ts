import "server-only";
import { functionErrorReason } from "@/lib/error-reporting";
import { toQueueAlerts, type Mutated } from "@/lib/push";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  CUSTOMER_ERRORS,
  toCustomerView,
  type CustomerView,
  type CustomerError,
  type LastCallChoice,
} from "./view";

/**
 * Customer traffic reaches Postgres through the secret-key client, never the
 * browser's: a Customer has no session, and the device cookie the server has
 * already read is the whole of their claim (backend.md §3).
 */

/** The Customer page's view of a Shop, or null when the slug belongs to no Shop. */
export async function fetchCustomerView(
  slug: string,
  deviceId: string | null,
): Promise<CustomerView | null> {
  const { data, error } = await createAdminClient().rpc("get_customer_view", {
    p_slug: slug,
    p_device_id: deviceId ?? undefined,
  });

  if (error) throw new Error(`get_customer_view failed: ${error.message}`);

  return data === null ? null : toCustomerView(data);
}

export interface CreateTicketRequest {
  slug: string;
  deviceId: string;
  name: string;
}

export type CreateTicketOutcome =
  | { ok: true; view: CustomerView }
  | { ok: false; reason: "join_banned"; banEndsAt: string }
  | { ok: false; reason: CustomerError | "failed" };

/**
 * Creates the Customer's Ticket, or says why not.
 *
 * Every rule lives in `join_queue`: checking any of them anywhere but inside
 * the locked transaction would let two Customers take the same last place.
 */
export async function createTicket(
  request: CreateTicketRequest,
): Promise<Mutated<CreateTicketOutcome>> {
  const { data, error } = await createAdminClient().rpc("join_queue", {
    p_slug: request.slug,
    p_device_id: request.deviceId,
    p_name: request.name,
  });

  if (error?.message === "join_banned") {
    // The one refusal with something to add: when the Join Ban ends.
    return {
      outcome: { ok: false, reason: "join_banned", banEndsAt: error.details },
      alerts: [],
    };
  }

  if (error) {
    return {
      outcome: { ok: false, reason: functionErrorReason("join_queue", error, CUSTOMER_ERRORS) },
      alerts: [],
    };
  }

  // `join_queue` returns jsonb, which the generated types can only call `Json`;
  // the shape is pinned by the `{ result, alerts }` contract in backend.md §5.
  const { result, alerts } = data as unknown as { result: unknown; alerts: unknown };
  return {
    outcome: { ok: true, view: toCustomerView(result) },
    alerts: toQueueAlerts(alerts),
  };
}

export type TicketOutcome =
  | { ok: true; view: CustomerView }
  | { ok: false; reason: CustomerError | "failed" };

/**
 * The Customer gives up their place, from the Queue or from the chair.
 *
 * The device id is the whole of their claim, so it goes to the function rather
 * than being checked here: a Ticket another device holds is not this one's to
 * find, and says so with the same token as a Ticket that has already ended.
 */
export async function leaveTicket(
  ticketId: string,
  deviceId: string,
): Promise<Mutated<TicketOutcome>> {
  return customerCall("leave_queue", { p_ticket_id: ticketId, p_device_id: deviceId });
}

/**
 * The Customer's answer to Last Call: stay today, or move to the next Queue
 * Day. Recorded only while the question is open, and changeable until Close
 * Shop — `choose_last_call` holds both rules.
 */
export async function chooseTicketLastCall(
  ticketId: string,
  deviceId: string,
  choice: LastCallChoice,
): Promise<Mutated<TicketOutcome>> {
  return customerCall("choose_last_call", {
    p_ticket_id: ticketId,
    p_device_id: deviceId,
    p_choice: choice,
  });
}

async function customerCall(
  fn: "leave_queue" | "choose_last_call",
  args: { p_ticket_id: string; p_device_id: string; p_choice?: LastCallChoice },
): Promise<Mutated<TicketOutcome>> {
  const { data, error } = await createAdminClient().rpc(fn, args);

  if (error) {
    return {
      outcome: { ok: false, reason: functionErrorReason(fn, error, CUSTOMER_ERRORS) },
      alerts: [],
    };
  }

  const { result, alerts } = data as unknown as { result: unknown; alerts: unknown };
  return {
    outcome: { ok: true, view: toCustomerView(result) },
    alerts: toQueueAlerts(alerts),
  };
}
