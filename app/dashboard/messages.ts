// Kept out of actions.ts on purpose: a "use server" file may only export async
// functions, and adding one `const` there breaks every action in the file.

import { SHOP_INACTIVE } from "@/app/login/messages";
import type { OwnerError } from "@/lib/owner/view";

/**
 * Why Close Shop won't go yet, worded once for its two appearances: the
 * confirmation dialog that can see the chairs itself, and the error toast for
 * a racing press from another device.
 */
export const CHAIRS_STILL_BUSY = "Finish or mark no-show for customers in chair first.";

/**
 * What the Owner is told when a function refuses. The dashboard is English-only
 * (frontend.md §1), so these need no dictionary.
 */
export function ownerErrorMessage(reason: OwnerError | "failed" | "unreachable"): string {
  switch (reason) {
    case "shop_closed":
      // Last Call, Reopen joining or Close Shop from a screen that is behind.
      return "The shop is already closed. Press Open Shop to take customers";
    case "last_call":
      return "Last Call is on. Press Reopen joining instead";
    case "queue_empty":
      return "Nobody waiting";
    case "ticket_not_found":
      // One message for "already done", "already removed" and "not your shop":
      // all three mean the screen is behind, and the refetch will catch it up.
      return "That ticket is no longer in the queue";
    case "undo_expired":
      return "Too late to undo that";
    case "too_early":
      return "Give them a few more minutes";
    case "back_in_queue":
      return "That customer is already back in the queue";
    case "tickets_still_called":
      return CHAIRS_STILL_BUSY;
    case "shop_inactive":
      // The same words the login page uses, so an Owner whose Shop was switched
      // off mid-shift reads one explanation and not two.
      return SHOP_INACTIVE;
    case "failed":
      return "Something went wrong. Please try again.";
    case "unreachable":
      // The press may or may not have landed, so this says only what is known,
      // and does not invite a second press that could call a second Customer.
      return "No connection, so that may not have gone through. The queue will update when you're back online.";
  }
}
