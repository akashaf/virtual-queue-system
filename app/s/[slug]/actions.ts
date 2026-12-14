"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import {
  chooseTicketLastCall,
  createTicket,
  leaveTicket,
  type TicketOutcome,
} from "@/lib/customer/queue";
import { dispatched, type Mutated } from "@/lib/push";
import {
  checkCustomerName,
  type CustomerView,
  type CustomerError,
  type NameProblem,
} from "@/lib/customer/view";
import { DEVICE_COOKIE, deviceCookieOptions, isDeviceId } from "@/lib/device-cookie";
import { isUuid } from "@/lib/uuid";
import { isLang, LANG_COOKIE, LANG_COOKIE_MAX_AGE } from "@/lib/i18n";

export type JoinResult =
  | { status: "joined"; view: CustomerView }
  | { status: "rejected"; reason: "join_banned"; banEndsAt: string }
  | { status: "rejected"; reason: CustomerError | "failed" }
  | { status: "invalid_name"; problem: NameProblem };

/**
 * Creates the Customer's Ticket, minting the device cookie if this browser has
 * never joined anything before. Called by the join form's action
 * (`useActionState` in the customer page), which adds the slug.
 *
 * The name arrives from a browser and is checked as such: measured the way the
 * column is, whatever the page already checked.
 */
export async function joinQueue(
  slug: string,
  formData: FormData,
): Promise<JoinResult> {
  const name = formData.get("name");
  const checked = checkCustomerName(typeof name === "string" ? name : "");
  if (!checked.ok) return { status: "invalid_name", problem: checked.problem };

  const outcome = dispatched(
    await createTicket({ slug, deviceId: await requireDeviceId(), name: checked.name }),
  );

  if (outcome.ok) return { status: "joined", view: outcome.view };
  return outcome.reason === "join_banned"
    ? { status: "rejected", reason: outcome.reason, banEndsAt: outcome.banEndsAt }
    : { status: "rejected", reason: outcome.reason };
}

/** Remembers the Customer's choice of language for the next visit. */
export async function chooseLang(formData: FormData): Promise<void> {
  const lang = String(formData.get("lang") ?? "");
  if (!isLang(lang)) return;

  const cookieStore = await cookies();
  cookieStore.set(LANG_COOKIE, lang, {
    // Readable by scripts and sent cross-site: it is a display preference, and
    // nothing is authorised by it.
    sameSite: "lax",
    path: "/",
    maxAge: LANG_COOKIE_MAX_AGE,
  });

  const slug = String(formData.get("slug") ?? "");
  if (slug) revalidatePath(`/s/${slug}`);
}

/**
 * The device id in the cookie, or a fresh one. A Server Action is the only place
 * this can happen: Server Components cannot write cookies, so the first join is
 * what gives a browser its identity.
 */
async function requireDeviceId(): Promise<string> {
  const cookieStore = await cookies();

  const existing = cookieStore.get(DEVICE_COOKIE)?.value;
  if (isDeviceId(existing)) return existing;

  const deviceId = crypto.randomUUID();
  cookieStore.set(DEVICE_COOKIE, deviceId, deviceCookieOptions);
  return deviceId;
}

export type TicketActionResult =
  | { status: "done"; view: CustomerView }
  | { status: "rejected"; reason: CustomerError | "failed" };

/**
 * The Customer gives up their place, from the Queue or from the chair.
 *
 * Proven with the device cookie this server already holds, never with anything
 * the request says: a Ticket another device holds is not this one's to end,
 * and the function is what decides that.
 */
export async function leaveQueue(ticketId: unknown): Promise<TicketActionResult> {
  return deviceAction(ticketId, leaveTicket);
}

/**
 * The Customer's answer to Last Call. The choice is checked here the way every
 * browser-supplied value is — a Server Action is a public endpoint, and only
 * the two real answers may reach an enum parameter.
 */
export async function chooseLastCall(
  ticketId: unknown,
  choice: unknown,
): Promise<TicketActionResult> {
  if (choice !== "stay" && choice !== "carry") {
    return { status: "rejected", reason: "failed" };
  }
  return deviceAction(ticketId, (id, deviceId) =>
    chooseTicketLastCall(id, deviceId, choice),
  );
}

async function deviceAction(
  ticketId: unknown,
  act: (ticketId: string, deviceId: string) => Promise<Mutated<TicketOutcome>>,
): Promise<TicketActionResult> {
  if (!isUuid(ticketId)) return { status: "rejected", reason: "failed" };

  const cookieStore = await cookies();
  const deviceId = cookieStore.get(DEVICE_COOKIE)?.value;
  // No cookie means this browser has never joined anything, so it holds no
  // Ticket to act on — the same answer as naming someone else's.
  if (!isDeviceId(deviceId)) return { status: "rejected", reason: "ticket_not_found" };

  const outcome = dispatched(await act(ticketId, deviceId));
  return outcome.ok
    ? { status: "done", view: outcome.view }
    : { status: "rejected", reason: outcome.reason };
}

