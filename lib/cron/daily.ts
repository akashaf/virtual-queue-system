import "server-only";
import {
  dispatchAlerts,
  forgetTicketsInOneSignal,
  toQueueAlerts,
  type OneSignalUserRemover,
  type PushSender,
} from "@/lib/push";
import { createAdminClient } from "@/lib/supabase/admin";

/** What one run did, for the scheduled function's log. Counts only: no names. */
export interface DailyJobReport {
  /** Shops the midnight close found still open. */
  joiningClosed: number;
  expired: number;
  alerts: number;
  erasedTickets: number;
  deletedPushSends: number;
  /** Join Bans that had ended. */
  deletedJoinBans: number;
  deletedOneSignalUsers: number;
}

/**
 * The daily job (backend.md §9), in the order the spec gives: the midnight
 * close, for every Shop still open, then expire stale Carried-over Tickets,
 * push the Heads-ups that moved the Queue up, then erase personal data past its
 * 30 days, here and in OneSignal, along with the Join Bans that have ended.
 *
 * The alerts are sent inline rather than in `after()`: nobody is waiting on
 * this response but the scheduled function, and the job is not done until the
 * Customers who moved up have been told.
 *
 * Safe to run twice in a night: every function only acts on what is still due.
 * Run during the day, the midnight close also closes the Shops open for business,
 * and their Owners have to press Open Shop again.
 */
export async function runDailyJob(
  send?: PushSender,
  removeUser?: OneSignalUserRemover,
): Promise<DailyJobReport> {
  const supabase = createAdminClient();

  // First, so a failure further down never leaves the Shops open overnight.
  const midnightClose = await supabase.rpc("midnight_close");
  if (midnightClose.error) {
    throw new Error(`midnight_close failed: ${midnightClose.error.message}`);
  }

  const expiry = await supabase.rpc("expire_carried_over");
  if (expiry.error) throw new Error(`expire_carried_over failed: ${expiry.error.message}`);
  const { result, alerts: rawAlerts } = expiry.data as {
    result: { expired: number };
    alerts: unknown;
  };
  const alerts = toQueueAlerts(rawAlerts);

  await dispatchAlerts(alerts, send);

  const erasure = await supabase.rpc("erase_expired_personal_data");
  if (erasure.error) {
    throw new Error(`erase_expired_personal_data failed: ${erasure.error.message}`);
  }
  const erased = erasure.data as {
    erased_tickets: number;
    erased_ticket_ids: string[];
    deleted_push_sends: number;
    deleted_join_bans: number;
  };

  const deletedOneSignalUsers = await forgetTicketsInOneSignal(
    erased.erased_ticket_ids,
    removeUser,
  );

  return {
    joiningClosed: midnightClose.data,
    expired: result.expired,
    alerts: alerts.length,
    erasedTickets: erased.erased_tickets,
    deletedPushSends: erased.deleted_push_sends,
    deletedJoinBans: erased.deleted_join_bans,
    deletedOneSignalUsers,
  };
}
