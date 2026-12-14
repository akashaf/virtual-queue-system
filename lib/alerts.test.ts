import { describe, expect, test } from "vitest";
import type { CustomerView } from "@/lib/customer/view";
import {
  acknowledgeCalled,
  initialPageAlerts,
  isHeadsUpReached,
  nextPageAlerts,
  shouldKeepAwake,
  NO_PAGE_ALERTS,
  type PageAlerts,
} from "./alerts";

type Ticket = NonNullable<CustomerView["ticket"]>;

/**
 * A view with a threshold of 2, in a Queue Day that has had its first Call next
 * unless `shop` says otherwise, holding the given Ticket (or none).
 */
function view(
  ticket: Partial<Ticket> | null,
  shop: Partial<CustomerView["shop"]> = {},
): CustomerView {
  return {
    shop: {
      id: "s-1",
      name: "Kedai Ali",
      isActive: true,
      joiningState: "open",
      waitingCount: 5,
      headsUpThreshold: 2,
      dayStarted: true,
      ...shop,
    },
    ticket: ticket && {
      id: "t-1",
      number: 17,
      status: "waiting",
      position: 5,
      lastCallChoice: null,
      carriedOver: false,
      removedReason: null,
      ...ticket,
    },
    estimate: null,
    joinBan: null,
    nextNoShowBans: false,
  };
}

/** Feeds a page one refetch after another, as the customer page does. */
function watch(...views: CustomerView[]): PageAlerts {
  let alerts = NO_PAGE_ALERTS;
  for (let i = 1; i < views.length; i++) {
    alerts = nextPageAlerts(alerts, views[i - 1], views[i]);
  }
  return alerts;
}

describe("isHeadsUpReached", () => {
  test("is true for a Waiting Ticket at or inside the threshold", () => {
    expect(isHeadsUpReached(view({ position: 3 }))).toBe(false);
    expect(isHeadsUpReached(view({ position: 2 }))).toBe(true);
    expect(isHeadsUpReached(view({ position: 0 }))).toBe(true);
  });

  test("is false for a Ticket that is not Waiting, and for no Ticket", () => {
    // Every other status has position 0, which would otherwise read as "next".
    expect(isHeadsUpReached(view({ status: "called", position: 0 }))).toBe(false);
    expect(isHeadsUpReached(view({ status: "served", position: 0 }))).toBe(false);
    expect(isHeadsUpReached(view(null))).toBe(false);
  });

  test("is false before the Queue Day's first Call next, however near the front", () => {
    // After Close Shop the next day's front Tickets sit inside the threshold all
    // night; nobody is being served, so nobody should head back yet (#41).
    expect(isHeadsUpReached(view({ position: 0 }, { dayStarted: false }))).toBe(false);
    expect(
      isHeadsUpReached(view({ position: 0, carriedOver: true }, { dayStarted: false })),
    ).toBe(false);
  });
});

describe("shouldKeepAwake", () => {
  test("holds the screen for a Waiting Ticket once the day has started, and in the chair", () => {
    expect(shouldKeepAwake(view({ position: 5 }))).toBe(true);
    expect(shouldKeepAwake(view({ status: "called", position: 0 }))).toBe(true);
  });

  test("lets the screen sleep for a Waiting Ticket before the first Call next", () => {
    // After Close Shop the page would otherwise keep the screen on all night (#41).
    expect(shouldKeepAwake(view({ position: 0 }, { dayStarted: false }))).toBe(false);
  });

  test("still holds it in the chair, whatever the day", () => {
    expect(
      shouldKeepAwake(view({ status: "called", position: 0 }, { dayStarted: false })),
    ).toBe(true);
  });

  test("lets it sleep once the Ticket has ended, or with no Ticket", () => {
    expect(shouldKeepAwake(view({ status: "served", position: 0 }))).toBe(false);
    expect(shouldKeepAwake(view(null))).toBe(false);
  });
});

describe("nextPageAlerts: Heads-up", () => {
  test("fires when the Ticket crosses into the threshold while the page watches", () => {
    const alerts = watch(view({ position: 3 }), view({ position: 2 }));

    expect(alerts.headsUpTicketId).toBe("t-1");
  });

  test("stays quiet while the Ticket is still behind the threshold", () => {
    const alerts = watch(view({ position: 5 }), view({ position: 4 }), view({ position: 3 }));

    expect(alerts.headsUpTicketId).toBeNull();
  });

  test("fires once per page, however the position moves afterwards", () => {
    const once = watch(view({ position: 3 }), view({ position: 2 }));

    // Pushed back out (the threshold changed, say) and in again.
    const again = nextPageAlerts(
      nextPageAlerts(once, view({ position: 2 }), view({ position: 3 })),
      view({ position: 3 }),
      view({ position: 1 }),
    );

    expect(again).toBe(once);
  });

  test("does not fire for a Ticket that joins already inside the threshold", () => {
    // The Customer is looking at the page that says how many are ahead; the
    // database stamps that Ticket silently for the same reason.
    const alerts = watch(view(null), view({ position: 1 }));

    expect(alerts.headsUpTicketId).toBeNull();
  });

  test("does not fire for a page that first loads inside the threshold", () => {
    const alerts = watch(view({ position: 1 }), view({ position: 0 }));

    expect(alerts.headsUpTicketId).toBeNull();
  });

  test("does not fire for joining again, which is a new Ticket rather than a move", () => {
    const alerts = watch(
      view({ id: "old", status: "no_show", position: 0 }),
      view({ id: "new", position: 1 }),
    );

    expect(alerts.headsUpTicketId).toBeNull();
  });

  test("does not fire when Close Shop carries the Ticket to the front of the next day", () => {
    // The Customer chose to come back tomorrow; "head back now" at closing time
    // would be wrong. The next day has not started, which is what keeps it quiet.
    const alerts = watch(
      view({ position: 5, lastCallChoice: "carry" }),
      view({ position: 0, carriedOver: true }, { dayStarted: false }),
    );

    expect(alerts.headsUpTicketId).toBeNull();
  });

  test("does not fire overnight as the Ticket moves up a day that has not started", () => {
    const alerts = watch(
      view({ position: 3 }, { dayStarted: false }),
      view({ position: 1 }, { dayStarted: false }),
    );

    expect(alerts.headsUpTicketId).toBeNull();
  });

  test("fires when the day starts with the Ticket already inside the threshold", () => {
    // The first Call next: the carried Ticket ahead is Called, this one moves to
    // the front, and the day starts in the same view.
    const alerts = watch(
      view({ position: 1, carriedOver: true }, { dayStarted: false }),
      view({ position: 0, carriedOver: true }),
    );

    expect(alerts.headsUpTicketId).toBe("t-1");
  });

  test("fires for a Carried-over Ticket that later crosses into the threshold", () => {
    const alerts = watch(
      view({ position: 4, carriedOver: true }),
      view({ position: 2, carriedOver: true }),
    );

    expect(alerts.headsUpTicketId).toBe("t-1");
  });

  test("gives way to Called when the Ticket skips straight to the chair", () => {
    const alerts = watch(view({ position: 3 }), view({ status: "called", position: 0 }));

    expect(alerts.headsUpTicketId).toBeNull();
    expect(alerts.ringingTicketId).toBe("t-1");
  });
});

describe("nextPageAlerts: Called", () => {
  test("starts ringing when a Waiting Ticket is Called", () => {
    const alerts = watch(view({ position: 0 }), view({ status: "called", position: 0 }));

    expect(alerts.ringingTicketId).toBe("t-1");
  });

  test("rings when a Called view follows one that lost the Ticket", () => {
    // #31: a refetch sent before the join had set the device cookie answered
    // with no Ticket, and landed after the join's own Waiting view. The page
    // never held Waiting just before Called, yet the Customer is in the chair.
    const alerts = watch(
      view(null),
      view({ position: 0 }),
      view(null),
      view({ status: "called", position: 0 }),
    );

    expect(alerts.ringingTicketId).toBe("t-1");
  });

  test("keeps ringing across refetches until acknowledged", () => {
    const called = view({ status: "called", position: 0 });
    const alerts = watch(view({ position: 0 }), called, called, called);

    expect(alerts.ringingTicketId).toBe("t-1");
  });

  test("stops for good once acknowledged", () => {
    const called = view({ status: "called", position: 0 });
    const acknowledged = acknowledgeCalled(watch(view({ position: 0 }), called));

    expect(acknowledged.ringingTicketId).toBeNull();
    expect(nextPageAlerts(acknowledged, called, called).ringingTicketId).toBeNull();
  });

  test("stays stopped once acknowledged, even after a view that lost the Ticket", () => {
    const called = view({ status: "called", position: 0 });
    const lost = view(null);
    const acknowledged = acknowledgeCalled(watch(view({ position: 0 }), called));

    const alerts = nextPageAlerts(nextPageAlerts(acknowledged, called, lost), lost, called);

    expect(alerts.ringingTicketId).toBeNull();
  });

  test("stops when the Ticket leaves the chair", () => {
    const alerts = watch(
      view({ position: 0 }),
      view({ status: "called", position: 0 }),
      view({ status: "served", position: 0 }),
    );

    expect(alerts.ringingTicketId).toBeNull();
  });

  test("rings for a page that loads already Called", () => {
    // iPhone Safari discards background tabs, so this is often a Customer coming
    // back to a page that reloaded while they were away.
    expect(initialPageAlerts(view({ status: "called", position: 0 }))).toEqual({
      headsUpTicketId: null,
      ringingTicketId: "t-1",
      acknowledgedTicketId: null,
    });
  });

  test("starts a page that loads in any other state quiet", () => {
    expect(initialPageAlerts(view({ position: 0 }))).toBe(NO_PAGE_ALERTS);
    expect(initialPageAlerts(view({ status: "served", position: 0 }))).toBe(NO_PAGE_ALERTS);
    expect(initialPageAlerts(view(null))).toBe(NO_PAGE_ALERTS);
  });

  test("does not start ringing on a refetch that finds the Ticket still Called", () => {
    // Once acknowledged, the page holds no ringing Ticket; another Called view
    // must not bring the chime back.
    const called = view({ status: "called", position: 0 });

    expect(watch(called, called).ringingTicketId).toBeNull();
  });

  test("does not ring again when a Done is undone", () => {
    // The Customer was told once and is in the chair; the Owner mis-tapped.
    const alerts = watch(
      view({ status: "served", position: 0 }),
      view({ status: "called", position: 0 }),
    );

    expect(alerts.ringingTicketId).toBeNull();
  });
});
