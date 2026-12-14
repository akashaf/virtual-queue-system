"use client";

import { useActionState, useCallback, useState, useSyncExternalStore } from "react";
import { classifyActionFailure } from "@/lib/action-failure";
import {
  checkCustomerName,
  isFinalStatus,
  type CustomerView,
  type CustomerError,
  type NameProblem,
} from "@/lib/customer/view";
import { format, type Dictionary, type Lang } from "@/lib/i18n";
import { REFETCH_TIMEOUT_MS, useCatchUp, useOutOfDate } from "@/lib/out-of-date";
import { useQueueChanged } from "@/lib/queue-changed";
import { formatMalaysiaDate } from "@/lib/time";
import { createViewOrder } from "@/lib/view-order";
import {
  acknowledgeCalled,
  initialPageAlerts,
  isHeadsUpReached,
  nextPageAlerts,
  shouldKeepAwake,
  type PageAlerts,
} from "@/lib/alerts";
import { unlockAudio, useAlertEffects } from "@/lib/alert-effects";
import { reportUnexpected } from "@/lib/error-reporting";
import { installGate, isStandalone } from "@/lib/install-gate";
import {
  chooseLastCall,
  joinQueue,
  leaveQueue,
  type JoinResult,
  type TicketActionResult,
} from "./actions";
import { Called } from "./called-ticket";
import { JoinForm } from "./join-form";
import { Announcement, Blocked, Busy, InAppBrowserWarning } from "./page-notices";
import { PushExplanationSheet, usePushAlerts } from "./push-alerts";
import { Ended } from "./ticket-ending";
import { Waiting } from "./waiting-ticket";

/**
 * The Ticket whose ending this tab has already been shown and tapped past.
 *
 * The server keeps answering with a finished Ticket for the rest of the Queue
 * Day, because that is the only way the page can know *which* ending it was.
 * Dismissal is the browser's business, not the Shop's, so it is kept here
 * (frontend.md §3.1) — and per session, so a Customer coming back later meets
 * the join form rather than yesterday's news.
 */
const DISMISSED_TICKET_KEY = "vq_dismissed_ticket";

/**
 * What the page is busy with. The Customer's *place* lives in `view`, which the
 * server owns; this is only what the page is doing about it. A join in flight
 * is `useActionState`'s pending flag, not a stage.
 */
type Stage =
  | { kind: "idle" }
  | { kind: "leaving" }
  | { kind: "choosing" }
  | { kind: "rejected"; reason: CustomerError | "failed" };

/** The waits, each with something to say while it lasts. */
type BusyStage = "joining" | Extract<Stage, { kind: "leaving" | "choosing" }>["kind"];

/** The Customer page for one Shop: joining, Waiting, being Called and the Ticket's ending. */
export function CustomerQueue({
  slug,
  initialView,
  readAt,
  dict,
  lang,
  userAgent,
  inAppBrowser,
}: {
  slug: string;
  initialView: CustomerView;
  /** When the server read `initialView`, which may be well before this page woke up. */
  readAt: string;
  dict: Dictionary;
  /** For dates, and for OneSignal, so a closed page is still alerted in this language. */
  lang: Lang;
  /** The request's, so the server can tell which phones the gate might stop. */
  userAgent: string | null;
  inAppBrowser: boolean;
}) {
  // The view and the alerts move together: every alert is decided by comparing
  // the view the page had with the one that just arrived (lib/alerts.ts).
  const [page, setPage] = useState<{ view: CustomerView; alerts: PageAlerts }>(() => ({
    view: initialView,
    alerts: initialPageAlerts(initialView),
  }));
  const { view, alerts } = page;
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [name, setName] = useState("");
  const [nameProblem, setNameProblem] = useState<NameProblem | null>(null);

  // The join has to run in the browser: its tap unlocks sound, and its answer
  // offers push and moves the page on. A form submitted before hydration would
  // instead post as a plain form, so the button waits. This is the
  // hydration-safe way to ask "is the browser running this yet?": the server
  // snapshot is false and the client's is true.
  const hydrated = useSyncExternalStore(subscribeToNothing, onClient, onServer);

  // The iPhone install gate (frontend.md §3.2 step 0). Whether the page is
  // running as a Home Screen app is only known in the browser, so for a phone
  // that might be installed the server answers "pending", and the form waits
  // for the browser's answer instead of flashing a Join button it may not keep.
  // A webview is never installed, so its answer is already certain.
  const gate = useSyncExternalStore(
    subscribeToNothing,
    () => installGate(navigator.userAgent, isStandalone()),
    () => {
      const outside = installGate(userAgent, false);
      return outside === "install" ? "pending" : outside;
    },
  );

  const storageKey = `${DISMISSED_TICKET_KEY}:${slug}`;

  // Views land out of order; a refetch sent before a newer view is dropped (#31).
  const [order] = useState(createViewOrder);

  const show = useCallback((next: CustomerView) => {
    setPage((current) => ({
      view: next,
      alerts: nextPageAlerts(current.alerts, current.view, next),
    }));
  }, []);

  // The open page is the alert of last resort, so a page that has stopped
  // updating has to say so: otherwise "3 ahead" from twenty minutes ago reads
  // as true. The same notice as the Owner's board (frontend.md §4.2).
  const { outOfDate, updatedAt, settle, raise } = useOutOfDate(readAt);

  // An action's result is a view this page made, newer than any refetch in
  // flight — and proof the page is up to date, which an older refetch failing
  // afterwards must not undo.
  const receive = useCallback(
    (next: CustomerView) => {
      settle(order.claim(), true);
      show(next);
    },
    [order, show, settle],
  );

  const refetch = useCallback(async () => {
    const issued = order.next();
    try {
      const response = await fetch(`/api/s/${slug}/me`, {
        cache: "no-store",
        // A stalled request on a weak link would otherwise never fail at all.
        signal: AbortSignal.timeout(REFETCH_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`customer refetch: ${response.status}`);
      const next = (await response.json()) as CustomerView;
      settle(issued, true);
      if (order.accept(issued)) show(next);
    } catch {
      // Offline, timed out, a server error, or the tab was frozen mid-request.
      settle(issued, false);
    }
  }, [slug, order, show, settle]);

  useQueueChanged(view.shop.id, refetch);

  const active = view.ticket !== null && !isFinalStatus(view.ticket.status);

  // Only while there is a Ticket to be out of date about.
  useCatchUp(outOfDate && active, refetch);

  const push = usePushAlerts(active && view.ticket ? view.ticket.id : null, lang);
  useAlertEffects(alerts, {
    headsUpTitle: dict.headsUpTitle,
    calledTitle: dict.calledTitle,
    keepAwake: shouldKeepAwake(view),
    unlockAudioOnTap: active,
  });

  // sessionStorage is where dismissal lives, so the page reads it from there
  // rather than shadowing it in state. The server snapshot is "nothing
  // dismissed", which is also what a tab that has never held a Ticket reads.
  const dismissed = useSyncExternalStore(
    subscribeToDismissals,
    () => sessionStorage.getItem(storageKey),
    () => null,
  );

  const ended =
    view.ticket && isFinalStatus(view.ticket.status) && view.ticket.id !== dismissed
      ? view.ticket
      : null;

  // The join form's action. Its answer lands in the page's own state (the view,
  // the Blocked screen, the name's problem) rather than in the action state, so
  // that Try again and the next view can move past it.
  const [, joinAction, joining] = useActionState(
    async (_previous: JoinResult | null, formData: FormData): Promise<JoinResult | null> => {
      const result = await reachServer(() => joinQueue(slug, formData));

      if (typeof result === "string") {
        setStage({ kind: "rejected", reason: "failed" });
        return null;
      }
      if (result.status === "joined") {
        receive(result.view);
        // Step 5 of the join flow: the explanation sheet, if there is one to show.
        push.offerPush();
      } else if (result.status === "invalid_name") {
        setNameProblem(result.problem);
      } else if (result.reason === "join_banned") {
        // The ban's own screen, rather than a refusal with a Try again that cannot help.
        // The answer is only the ban, so it goes onto whatever view is showing now, and
        // outranks a refetch sent before it.
        order.claim();
        setPage((current) => ({
          ...current,
          view: { ...current.view, joinBan: { endsAt: result.banEndsAt } },
        }));
      } else {
        setStage({ kind: "rejected", reason: result.reason });
      }
      return result;
    },
    null,
  );

  async function act(
    run: () => Promise<TicketActionResult>,
    busy: Exclude<BusyStage, "joining">,
  ): Promise<TicketActionResult> {
    setStage({ kind: busy });
    const result = await reachServer(run);
    if (result === "unreachable" && view.ticket?.status === "waiting") {
      // It may still have landed, so go back to the Ticket under the
      // out-of-date notice and let a refetch say what happened, as the Owner's
      // board does (frontend.md §4.2). Only Waiting has that notice; anywhere
      // else the Customer is told it did not work, and can try again.
      raise();
      setStage({ kind: "idle" });
      return { status: "rejected", reason: "failed" };
    }
    if (typeof result === "string") {
      if (result === "unreachable") raise();
      setStage({ kind: "rejected", reason: "failed" });
      return { status: "rejected", reason: "failed" };
    }
    if (result.status === "done") {
      receive(result.view);
      setStage({ kind: "idle" });
    } else {
      setStage({ kind: "rejected", reason: result.reason });
    }
    return result;
  }

  /** Runs before the form's action, and stops it when the name will not do. */
  function handleJoinSubmit(event: React.FormEvent) {
    const checked = checkCustomerName(name);
    if (!checked.ok) {
      // A prevented submit is one React does not hand to the action.
      event.preventDefault();
      setNameProblem(checked.problem);
      return;
    }
    setNameProblem(null);

    // Synchronously, while this is still the tap: iOS will not let the page play
    // a sound later unless one was started inside a user gesture (§3.2 step 2).
    unlockAudio();
  }

  function tryAgain() {
    setStage({ kind: "idle" });
    // A refused join may well have been a race with another Customer, so start
    // again from what the server says rather than from what the page remembers.
    void refetch();
  }

  // Above every screen (frontend.md §3.1): these webviews get no Web Push, and
  // some of them drop the page as soon as the Customer switches away.
  const withWarning = (screen: React.ReactNode) => (
    <>
      {inAppBrowser ? <InAppBrowserWarning message={dict.inAppBrowserWarning} /> : null}
      {screen}
    </>
  );

  const busy = joining ? "joining" : isBusy(stage) ? stage.kind : null;
  if (busy) {
    return withWarning(<Busy message={busyMessage(busy, dict)} />);
  }

  if (stage.kind === "rejected") {
    return withWarning(
      <Blocked
        title={rejectionMessage(stage.reason, dict, view.shop.name)}
        action={dict.tryAgain}
        onRetry={tryAgain}
      />
    );
  }

  if (ended) {
    return withWarning(
      <Ended
        ticket={ended}
        nextNoShowBans={view.nextNoShowBans}
        dict={dict}
        onDismiss={() => rememberDismissed(storageKey, ended.id)}
      />
    );
  }

  if (view.ticket && active) {
    const ticket = view.ticket;
    const leave = () => void act(() => leaveQueue(ticket.id), "leaving");

    return withWarning(
      <>
        <PushExplanationSheet
          open={push.status === "ask"}
          dict={dict}
          onAllow={() => void push.allowPush(ticket.id)}
          onDecline={push.declinePush}
        />
        {ticket.status === "called" ? (
          <Called
            ticket={ticket}
            dict={dict}
            ringing={alerts.ringingTicketId === ticket.id}
            onAcknowledge={() =>
              setPage((current) => ({
                ...current,
                alerts: acknowledgeCalled(current.alerts),
              }))
            }
            onLeave={leave}
          />
        ) : (
          <Waiting
            ticket={ticket}
            estimate={view.estimate}
            dict={dict}
            headsUp={isHeadsUpReached(view)}
            dayStarted={view.shop.dayStarted}
            lastCall={view.shop.joiningState === "last_call"}
            pushStatus={push.status}
            onTurnOnPush={() => void push.allowPush(ticket.id)}
            outOfDate={outOfDate}
            updatedAt={updatedAt}
            onRetry={() => void refetch()}
            onChoose={(choice) =>
              void act(() => chooseLastCall(ticket.id, choice), "choosing")
            }
            onLeave={leave}
          />
        )}
      </>
    );
  }

  if (view.shop.joiningState === "last_call") {
    return withWarning(
      <Announcement shopName={view.shop.name} message={dict.lastCallClosed} />
    );
  }

  if (view.shop.joiningState === "closed") {
    return withWarning(
      <Announcement
        shopName={view.shop.name}
        message={joiningClosedMessage(view.shop.name, dict)}
      />
    );
  }

  // Last, in the order `join_queue` refuses, and before the iPhone install gate:
  // there is nothing to install for until the ban ends.
  if (view.joinBan) {
    return withWarning(
      <Announcement
        shopName={view.shop.name}
        message={format(dict.joinBanned, {
          date: formatMalaysiaDate(view.joinBan.endsAt, lang),
        })}
      />
    );
  }

  const joinForm = (
    <JoinForm
      dict={dict}
      shopName={view.shop.name}
      waitingCount={view.shop.waitingCount}
      name={name}
      onNameChange={(value) => {
        setName(value);
        setNameProblem(null);
      }}
      nameProblem={nameProblem}
      ready={hydrated}
      gate={gate}
      action={joinAction}
      onSubmit={handleJoinSubmit}
    />
  );
  // The gate's own card already says to open the page in Safari.
  return gate === "open_in_safari" ? joinForm : withWarning(joinForm);
}

function isBusy(stage: Stage): stage is Stage & { kind: BusyStage } {
  return stage.kind === "leaving" || stage.kind === "choosing";
}

function busyMessage(stage: BusyStage, dict: Dictionary): string {
  switch (stage) {
    case "leaving":
      return dict.leaving;
    case "choosing":
      return dict.savingChoice;
    case "joining":
      return dict.joining;
  }
}

function joiningClosedMessage(shopName: string, dict: Dictionary): string {
  return format(dict.joiningClosed, { shop: shopName });
}

function rejectionMessage(
  reason: CustomerError | "failed",
  dict: Dictionary,
  shopName: string,
): string {
  switch (reason) {
    case "queue_full":
      return dict.queueFull;
    case "shop_closed":
      return joiningClosedMessage(shopName, dict);
    case "last_call":
      return dict.lastCallClosed;
    case "not_last_call":
      return dict.choiceUnavailable;
    case "already_in_queue":
      return dict.alreadyInQueue;
    case "shop_inactive":
      return dict.shopUnavailable;
    case "ticket_not_found":
      return dict.ticketGone;
    case "failed":
      return dict.joinFailed;
  }
}

/**
 * A Server Action call that never throws (`lib/action-failure.ts` says what a
 * throw means). A page from an older build reloads, and this never settles, so
 * the busy screen stays up until it does; otherwise the page leaves its busy
 * screen rather than hanging there.
 */
async function reachServer<T>(run: () => Promise<T>): Promise<T | "unreachable" | "failed"> {
  try {
    return await run();
  } catch (error) {
    const failure = await classifyActionFailure(error);
    if (failure === "failed") reportUnexpected("customer action", error);
    return failure;
  }
}

const subscribeToNothing = () => () => {};

/**
 * sessionStorage fires no events of its own for the tab that writes to it, so
 * the few readers of the dismissed-Ticket key are kept here and told directly.
 */
const dismissalListeners = new Set<() => void>();

function subscribeToDismissals(onChange: () => void) {
  dismissalListeners.add(onChange);
  return () => {
    dismissalListeners.delete(onChange);
  };
}

function rememberDismissed(key: string, ticketId: string) {
  sessionStorage.setItem(key, ticketId);
  for (const listener of dismissalListeners) listener();
}
const onClient = () => true;
const onServer = () => false;
