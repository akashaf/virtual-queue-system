# Backend Spec: Barbershop Virtual Queue (MVP)

Vocabulary follows [CONTEXT.md](../../CONTEXT.md). Related: [frontend.md](./frontend.md), [third-party.md](./third-party.md), [ADRs](../adr/).

## 1. Scope

In scope for the MVP:
- Customer join, position tracking, leave, and the Last Call choice
- The Owner queue operations
- The Operator admin API
- Web Push dispatch through OneSignal
- A scheduled daily job: the midnight close and cleanup
- Billing counts

Out of scope: payments, WhatsApp/SMS, multi-shop Owners, Barbers, In-person Customers.

## 2. Architecture

```
Browser (customer / owner)
  │  Server Actions (mutations)      Route Handlers (reads, operator API, cron)
  ▼                                   ▼
Next.js 16 on Netlify (Free plan; functions region us-east-2, Singapore is paid-only) ── after() ──► OneSignal REST API ──► browser push services
  │  supabase-js (@supabase/ssr)
  ▼
Supabase (ap-southeast-1): Postgres + Auth + Realtime
  │  trigger on tickets ──► realtime.send('queue_changed') ──► subscribed browsers refetch
```

Principles:
- **Every queue rule lives in a Postgres function.** Each function locks the Shop row (`SELECT … FOR UPDATE`) first, so all mutations for one Shop run one at a time. Two simultaneous "Call next" presses therefore call two different Tickets.
- **Next.js is a thin layer.** It authenticates the caller, calls one function, and then uses `after()` to send any push notifications the function returned.
- **Realtime carries no data.** It only sends a "queue changed" ping. Clients refetch their own view from a Route Handler, so names never reach customer browsers.
- **Next 16 conventions apply:**
  - Use `proxy.ts`, not `middleware.ts`
  - `params`, `searchParams`, `cookies()` and `headers()` are async
  - Read `node_modules/next/dist/docs/` before implementing

## 3. Data model

All timestamps are `timestamptz`, stored in UTC. Business-date logic uses `Asia/Kuala_Lumpur`.

### `shops`
| column | type | notes |
|---|---|---|
| id | uuid pk | |
| slug | text unique not null | Printed in the QR code, **immutable** after creation. Pattern `^[a-z0-9-]{3,40}$` |
| name | text not null | |
| owner_user_id | uuid unique not null → `auth.users.id` | One Owner per Shop |
| heads_up_threshold | int not null default 3 | Must be ≥ 1 |
| max_queue_size | int not null default 30 | Counts Waiting + Called |
| is_active | boolean not null default true | false = Deactivated Shop |
| joining_state | enum `open` \| `last_call` \| `closed` not null default `open` | Whether the Queue takes new Tickets (Joining, CONTEXT.md). Transitions in §4 |
| current_queue_day_id | uuid → `queue_days.id` | Always set once the Shop is created |
| created_at | timestamptz default now() | |

### `queue_days`
| column | type | notes |
|---|---|---|
| id | uuid pk | |
| shop_id | uuid → shops | |
| started_at | timestamptz not null | |
| last_call_at | timestamptz null | |
| closed_at | timestamptz null | null = the current Queue Day |
| next_number | int not null default 1 | Ticket number counter |

### `tickets`
| column | type | notes |
|---|---|---|
| id | uuid pk | |
| shop_id | uuid → shops | Denormalised for billing queries |
| queue_day_id | uuid → queue_days | Changes when the Ticket is carried over |
| number | int not null | Unique per `queue_day_id`. Shown to customers as `#017` |
| customer_name | text null | 1–30 characters, counted as Postgres `length()` does — an emoji is one, not the two that `String.length` sees. Set to null 30 days after `finished_at` (PDPA) |
| device_id | uuid null | From the `vq_device` cookie. Set to null together with the name |
| status | enum `waiting` `called` `served` `no_show` `left` `removed` | |
| removed_reason | enum `owner` `close_shop` `carry_over_expired` null | |
| last_call_choice | enum `stay` \| `carry` null | |
| carried_over_at | timestamptz null | Non-null = Carried-over Ticket, which can carry over only once |
| heads_up_sent_at | timestamptz null | |
| joined_at | timestamptz not null default now() | |
| called_at, served_at, finished_at | timestamptz null | `finished_at` = when the status became final |
| counts_toward_join_ban | boolean not null default false | Set to true by `mark_no_show`. A No-show from before Join Bans existed (#45) keeps the default and counts toward nothing |

Indexes and constraints:
- `shops.name` must not be blank
- Partial unique index on `queue_days (shop_id) WHERE closed_at IS NULL`: a Shop has exactly one Queue Day open at a time. Close Shop must therefore close the current Queue Day before opening the next one, not after
- `(queue_day_id, number)` unique
- Partial unique index `(shop_id, device_id) WHERE status IN ('waiting','called')` enforces one active Ticket per device per Shop. Scoped to the Shop rather than the Queue Day, so a Ticket left open across a Close Shop still blocks a second one. A null `device_id`, which is what erasure leaves behind, never collides
- Partial index `(queue_day_id, number) WHERE status = 'waiting'` serves both numbers a Customer sees: their position and the waiting count
- `(shop_id, served_at) WHERE status = 'served'` for billing queries
- `(queue_day_id, device_id, joined_at desc)` finds the Ticket a device last took in a Queue Day, which is what `get_customer_view` answers with
- `(shop_id, device_id, finished_at) WHERE counts_toward_join_ban` counts a device's No-shows at a Shop, which every customer view does
- `tickets.customer_name` is null or 1-30 characters; `tickets.number` is at least 1

### `push_sends`
| column | type | notes |
|---|---|---|
| id | uuid pk | |
| ticket_id | uuid → tickets on delete cascade | |
| kind | text | `heads_up`, `called`, `last_call` or `shop_closed` |
| outcome | text | `sent`, `no_subscriber` or `error` |
| notification_id | text null | OneSignal's id, when `sent` |
| created_at | timestamptz | |

One row per alert the dispatcher tried to send (#29). Push subscriptions themselves live in OneSignal, under the Ticket id as External ID ([ADR 0005](../adr/0005-onesignal-delivers-web-push.md)), not in our database. An ended Ticket is simply never alerted again. Its OneSignal user is deleted 30 days after it finishes, with the rest of its personal data (§9).

### `join_bans`
| column | type | notes |
|---|---|---|
| shop_id | uuid → shops on delete cascade | |
| device_id | uuid not null | From the `vq_device` cookie, and nothing else: clearing site data gets round a ban, which is accepted ([ADR 0007](../adr/0007-joining-needs-no-location.md)) |
| starts_at | timestamptz not null | When the third No-show was marked |
| ends_at | timestamptz not null | 30 days later |

Primary key `(shop_id, device_id, starts_at)`: a ban that has ended stays until the nightly job deletes it (§9), and the device could earn its next one before then. No Data API role can touch the table, `service_role` included; only the functions below read and write it. A ban cannot be lifted in the MVP.

### Row Level Security
- Enable RLS on every table.
- **Anonymous role:** no table access and no function execute grants. Customer operations go through Next.js using the service-role client, after the server has read the device cookie.
- **Authenticated role (Owner):** `SELECT` on `shops`, `queue_days` and `tickets` only where `shops.owner_user_id = auth.uid()`. No direct writes. All writes go through `security definer` functions that check `auth.uid()`.

## 4. Ticket state machine

| From | Action | Actor | To | Guard |
|---|---|---|---|---|
| — | Join | Customer | waiting | Shop active, `joining_state = open`, no running Join Ban for this device at the Shop, queue size < max, no active Ticket on this device. No location check ([ADR 0007](../adr/0007-joining-needs-no-location.md)); a No-show who comes back joins the same way, at the back |
| waiting | Call next | Owner | called | Lowest `number` among Waiting in the current Queue Day |
| called | Done | Owner | served | — |
| served | Undo | Owner | called | `now() - served_at ≤ 2 min`, and the device holds no newer active Ticket |
| called | No-show | Owner | no_show | `now() - called_at ≥ 5 min` |
| waiting / called | Leave | Customer | left | Device matches |
| waiting / called | Remove | Owner | removed (`owner`) | — |
| waiting | Close Shop | system | removed (`close_shop`) | `last_call_choice ≠ carry`, or it is already a Carried-over Ticket |
| waiting | Close Shop | system | waiting, moved to the new Queue Day | `last_call_choice = carry` and `carried_over_at IS NULL` |
| waiting | daily cron | system | removed (`carry_over_expired`) | `carried_over_at < now() - 3 days` |

Rules:
- **Join Ban** (#45): a device's third No-show at one Shop within 30 days starts a ban there of 30 days, from the moment that No-show is marked. Only No-shows count, by `finished_at`; Served, Left and Removed never do, and other Shops are unaffected. The window and the ban are the same length, so when a ban ends the No-shows that earned it have left the window and counting starts afresh. No-show is final (Undo takes only a Served Ticket), so nothing ever reverts a ban.
- **Position** = the number of Waiting Tickets in the same Queue Day with a lower `number`. Called Tickets are not ahead of anyone.
- **Heads-up:** after any mutation, every Waiting Ticket with `position ≤ heads_up_threshold` and `heads_up_sent_at IS NULL` gets `heads_up_sent_at = now()` — once the Queue Day has Started, meaning a Ticket in it has a `called_at` (`queue_day_started(queue_day_id)`). Before that nothing is stamped, whatever the mutation (#41).
  - Tickets included in the function's return value are sent a push.
  - The exception is the Join call itself: a Ticket that joins already inside the threshold of a Started day is marked sent without a push, because the customer is looking at the page. One that joins before the day has Started is not marked: the day's first Call next tells it with everyone else.

**Joining** (`shops.joining_state`, #44, [ADR 0007](../adr/0007-joining-needs-no-location.md)):

| From | Action | Actor | To |
|---|---|---|---|
| closed | Open Shop | Owner | open |
| open | Last Call | Owner | last_call |
| last_call | Reopen joining | Owner | open |
| open / last_call | Close Shop | Owner | closed, in the next Queue Day |
| open | Midnight close | system | closed, in the same Queue Day |

- Only Join depends on it being `open`. Call next, Done, Undo, No-show, Remove and Leave work in every state, so the Owner can serve Carried-over Tickets before opening.
- A Shop in `last_call` at midnight stays there: it takes no joins already, and its Owner can still take Last Call back.
- A new Shop starts `open`, until its first Close Shop or midnight close.

## 5. Postgres functions

All functions are `security definer` with `search_path = ''` and lock the Shop row first. Each returns `{ result, alerts }`. `alerts` is `[{ ticket_id, kind }]`, with `kind ∈ heads_up | called | last_call | shop_closed`, and Next.js dispatches them. The read-only `get_*` functions are the exception: they return their view directly, because there is nothing to alert about.

**Refusals are raised, not returned.** A rule a Customer or Owner has run into is `raise exception '<token>'`, which reaches supabase-js as `{ code: 'P0001', message: '<token>' }`. The tokens are the ones listed per function below, and TypeScript switches on them (`lib/customer/view.ts`); any other message is a bug rather than a situation, and is logged as one. Constraint violations keep their own SQLSTATE, so a name that is too long is a `23514` and not a token.

Some helpers are never called from outside the database, and are revoked from every role including `service_role`:
- `queue_day_started(queue_day_id)` — whether the Queue Day has Started (CONTEXT.md): any of its Tickets has a `called_at`. Derived rather than stored: only `call_next` sets `called_at`, a Waiting Ticket never has one (carried ones included), and no Ticket row is deleted, so it cannot go back to false. Guards every Heads-up stamp (§4, #41) and is `day_started` in the customer view.
- `customer_view_json(shop, ticket)` — builds the payload below. Shared by `get_customer_view` and `join_queue`, so a join and the refetch that follows it cannot disagree.
- `lock_owner_shop()` — the caller's Shop, locked, or `shop_inactive`. The first line of every owner mutation.
- `lock_ticket_shop(ticket_id)` — the Shop a Ticket belongs to, locked, or a null row. The first line for the Customer mutations that name a Ticket rather than a Shop. It answers with a null row rather than raising, so each caller can use its own word for a Ticket it cannot act on.
- `owner_ticket(shop, ticket_id, statuses[])` — one of the caller's Tickets in one of the expected statuses, or `ticket_not_found`. Takes an array because Remove accepts a Ticket from the Queue and from the chair alike.
- `add_ticket(shop, name, device_id)` — the insert behind a Join: check the Queue's size (`queue_full`), take the next number, stamp `heads_up_sent_at` on a Ticket that arrives already inside the threshold of a Started Queue Day, insert. The Shop must already be locked, which is what makes the size check safe against a simultaneous join.
- `join_ban_window()` — the 30 days a No-show counts for and a Join Ban lasts, one value on purpose (§4). `join_ban_threshold()` — the 3 No-shows that start one.
- `counting_no_shows(shop_id, device_id)`, `join_ban_ends_at(shop_id, device_id)` — how many of the device's No-shows count toward a ban now, and when its running ban ends (null without one).
- `no_show_window()`, `ticket_ref_json(ticket)` — the 5 minutes, and the `{ id, number }` an Owner's screen gets back from an ending.
- `called_ticket_json(ticket)`, `served_ticket_json(ticket)` — one Ticket as the Owner's screen shows it, shared by the mutations and `get_owner_queue` so a press and the refetch after it cannot disagree.
- `undo_window()` — the 2 minutes, in one place, so `undo_served` and `get_owner_queue` cannot drift apart.
- `broadcast_queue_changed()` — the trigger function behind [§6](#6-realtime).
- `served_ticket_price_sen()` — the 25 sen a Served Ticket costs, in one place, so the Owner's month-to-date amount and the Operator's invoice cannot price it differently (#13).
- `malaysia_day(date)`, `billing_month(date)`, `current_billing_month()` — a Malaysian calendar day, the Billing Month holding a date, and the Billing Month now, each as a `tstzrange` of the instants it spans in `Asia/Kuala_Lumpur`. The one definition of those bounds: `get_owner_history`, `billing_summary` and `operator_shops` all read them.
- `served_count(shop_id, span)` — a Shop's Served Tickets in a span, `status = 'served'` only, compared with the span's bounds rather than `<@` so the `(shop_id, served_at)` index serves it. Every Served count in the app goes through it, so the Owner's month so far, the Operator's `servedThisMonth` and the invoice cannot disagree.
- `estimated_wait(shop, ticket)` — the Estimated Wait range below, or null. Lives beside `customer_view_json`, which is its only caller, so every path that returns the customer view carries the same estimate.
- `stamp_heads_ups(shop)` — the §4 Heads-up rule in one place: stamps every Waiting Ticket inside the threshold that has not been told, and returns them as `heads_up` alerts. The last thing every mutation does, including the ones that move nobody up, so a Ticket owed a Heads-up for any reason — a threshold raised under it — is told by the very next press. A joining Ticket is never among them: in a Started day `add_ticket` has already stamped it, and before then nothing is stamped. Stamps nothing until the Queue Day has Started (#41), which covers every caller at once: Close Shop opens the next day with the carried Tickets at its front, and without the guard the first join or leave before anyone was called pushed "almost your turn" to them. `close_shop` itself still does not call it (#11). The new day's first Call next sets `called_at` before stamping, so that press tells whoever is owed one. A carried Ticket keeps its `heads_up_sent_at` for the same reason the Heads-up is one-time per Ticket (CONTEXT.md): one already told is not told again tomorrow.

### Customer functions (execute granted to `service_role` only)
- `join_queue(slug, device_id, name)` → `{ result: <the customer view below>, alerts }`. A join moves nobody up, so its alerts are only ever Heads-ups an earlier change left owed — never the joining Ticket
  - No location is asked for or checked ([ADR 0007](../adr/0007-joining-needs-no-location.md)). The Queue limits abuse with one active Ticket per device, No-show and the Join Ban.
  - Checked in this order: `shop_inactive`, `shop_closed` (Joining is Closed), `last_call`, `join_banned`, `already_in_queue`, `queue_full`.
  - `join_banned` (#45) carries the ban's `ends_at`, an ISO timestamp, as the error's `detail`, so the page can say when to come back.
  - A slug no Shop has raises `shop_inactive` too. A printed QR code outlives the Shop it was printed for, and a Customer holding an old one needs the same answer either way.
  - A Ticket that joins already inside the Heads-up Threshold of a Started Queue Day gets `heads_up_sent_at = now()` and no alert, per §4 (before the day has Started it is left unstamped, and the first Call next tells it): the Customer is looking at the page that is about to tell them how many are ahead, and marking it is what stops the next mutation alerting them for nothing. The threshold is measured against the Queue only, so Called Tickets do not push a new joiner out of it.
  - A null or blank name is refused as a `23514`, the same as one over 30 characters. The column itself allows null, because erasure leaves one behind.
- `leave_queue(ticket_id, device_id)` → the customer view
  - Allowed from the chair as well as from the Queue (§12 rule 5).
  - Errors: `ticket_not_found`, which is also what a Ticket belonging to another device gets: the device id is part of the lookup, not a check after it.
- `choose_last_call(ticket_id, device_id, choice)` → the customer view
  - Only allowed while `joining_state = last_call` and the Ticket is Waiting.
  - Can be changed until Close Shop.
  - Errors: `not_last_call` outside Last Call — the Owner reopened or closed just as the Customer tapped — and `ticket_not_found`, which covers another device's Ticket and one no longer Waiting alike.
- `get_customer_view(slug, device_id)` → `{ shop: { id, name, is_active, joining_state, waiting_count, heads_up_threshold, day_started }, ticket: { id, number, status, position, last_call_choice, carried_over, removed_reason } | null, estimate: { min_minutes, max_minutes } | null, join_ban: { ends_at } | null, next_no_show_bans }`
  - Never returns other customers' names, and never the rest of the Queue.
  - `waiting_count` belongs to the Shop rather than to the Ticket, because the join form shows it before there is a Ticket to hang it on.
  - `heads_up_threshold` is what the page shows "Head back to the shop now" against, and what it watches a Ticket cross to decide when to chime (frontend.md §3.3). A Shop setting, so it tells the browser nothing about anyone else.
  - `day_started` is whether the current Queue Day has had its first Call next (`queue_day_started`). The page shows no Heads-up banner and holds no wake lock for a Waiting Ticket until it is true (frontend.md §3.1, §3.3). False straight after Close Shop, and on a new Shop's first day until its first call.
  - `shop.id` is the `shop:{id}` topic the page subscribes to ([§6](#6-realtime)); a Customer cannot listen for their own Shop without it. Nothing is authorised by it: the topic is public and carries no data, and every read still comes back through this function with the device cookie.
  - `position` is the number of Waiting Tickets with a lower number, and is `0` for any other status: a Called Ticket is in a chair and a finished one is out of the Queue altogether, so counting past them would report somebody else's wait
  - `ticket` is the last Ticket this device took in the Shop's **current Queue Day**, whatever became of it — not only an active one. #7 changed this: No-show, Removed and Served are three different screens, and a page that only ever sees a Ticket disappear cannot tell them apart.
  - Scoped to the current Queue Day, so a Customer returning tomorrow meets the join form. Which ending has already been *read* is the browser's business, and stays in `sessionStorage` (frontend.md §3.1).
  - One exception to that scope: when the current day holds nothing for the device, a Ticket that Close Shop removed is looked for in a day closed within the last 6 hours. Close Shop moves the whole day into the past at once, so without this the one ending a Customer is owed *tonight* — "shop closed, come back tomorrow" — would vanish with it. Time-boxed because a Customer who does come back tomorrow must meet the join form, not last night's goodbye. `removed_reason` is what lets the page tell that goodbye apart from the Owner's Remove.
  - Returns SQL `null` for a slug no Shop has, so the page can show a missing Shop and a Deactivated Shop the same way.
  - `estimate` (#12) is the Estimated Wait range below, and is null until the Shop has Served enough today — and for any Ticket not Waiting: a Called Ticket is in a chair, so the wait it estimates is over.
  - `join_ban` is the device's running Join Ban at this Shop, and `next_no_show_bans` whether it has no ban and exactly two of its No-shows count, so that one more would start one. Both follow the device rather than the Ticket: the ban is still there on a later Queue Day, when `ticket` is null.
  - Delivered so far (#12): everything above.

### Owner functions (execute granted to `authenticated`, check that `auth.uid()` owns the Shop)
- `call_next()`: error `queue_empty`. Moves the lowest-numbered Waiting Ticket in the current Queue Day to Called. Separate from marking one Served, so several may be Called at once. Its alerts are a `called` alert for that Ticket, then the Heads-ups the Tickets behind are now owed
  - `undo_served` sends no second `called` alert: the Customer was told once, and is in the chair
- `mark_served(ticket_id)`, `undo_served(ticket_id)` (errors `undo_expired`, `back_in_queue`), `mark_no_show(ticket_id)` (error `too_early`), `remove_ticket(ticket_id)`
  - `mark_no_show` waits the full five minutes from `called_at`; the Customer may be walking over, and a No-show is final. It frees the device, so the Customer can join again, at the back, unless this was the third within 30 days: then it writes the Join Ban, under the same Shop lock (§4)
  - `remove_ticket` takes a Ticket from the Queue or the chair alike, with `removed_reason = owner`
  - `back_in_queue`: Done frees the device, so the Customer may already hold a new Ticket. Putting the old one back would give them two active Tickets, which the one-active-Ticket-per-device index refuses — and a raw `23505` is no way to tell an Owner that the person in front of them is queueing again
- Every owner function raises `shop_inactive` when the caller runs no active Shop, because each one starts by locking their Shop
- Every function that names a Ticket raises `ticket_not_found` when it is not one of the caller's, is not in their current Queue Day, or is no longer in a status the action accepts. One token for all three: an Owner learns nothing about another Shop's Queue, and a stale button on their own screen is told the same true thing — that Ticket is not one they can act on now
- `open_shop()` (#44): sets `joining_state = open` from `closed`. Does nothing when already `open`, because two Owner phones may both press it. Error `last_call` during Last Call, which `cancel_last_call` is for
- `start_last_call()`
  - Only from `open`: error `shop_closed` while Joining is Closed. Pressed again during Last Call it does nothing, so the Queue is not alerted twice.
  - Sets `joining_state = last_call` and `queue_days.last_call_at`.
  - Returns a `last_call` alert for every Waiting Ticket.
- `cancel_last_call()`: sets `joining_state = open` and keeps existing choices. Error `shop_closed` while Joining is Closed, or a phone still showing **Reopen joining** after Close Shop would open the next day without Open Shop
- `close_shop(sign_in_max_days)`
  - Error `shop_closed` while Joining is Closed. Two phones may both show Last Call, and a second press would otherwise end the new Queue Day too and Remove its Carried-over Tickets, which have used their one carry.
  - Error `tickets_still_called` if any Ticket is Called; the Owner must resolve those first.
  - `sign_in_max_days` is `OWNER_SIGN_IN_MAX_DAYS`, passed by the Server Action; anything below 1 is a `22023`.
  - Closes the current Queue Day and creates a new one.
  - Moves carry-choice Tickets to the new Queue Day, numbered 1..k in their original order, with `carried_over_at = now()` and `last_call_choice = null`.
  - Removes the remaining Waiting Tickets, each with a `shop_closed` alert.
  - Sets `joining_state = closed`: the new Queue Day takes no joins until Open Shop (#44).
  - Ends every one of the caller's Sign-ins at least `sign_in_max_days` old, on any device, by deleting their `auth.sessions` rows as `revoke_owner_sessions` does (ADR 0006). Younger Sign-ins and other Owners' are left alone, and a refused Close Shop ends none. Returns `{ carried_over, removed, signed_out }`, where `signed_out` says whether the calling device's own Sign-in was among them. Not Supabase's `[auth.sessions] timebox`, even on Pro: that logs Owners out mid-day.
- `get_owner_queue()` → `{ shop: { id, name, joining_state }, waiting: [{ id, number, name, joined_at, last_call_choice, carried_over }], called: [{ id, number, name, called_at, no_show_in_ms }], just_served: [{ id, number, name, undo_expires_in_ms }] }` for the current Queue Day
  - `last_call_choice` and `carried_over` (#11) feed the Waiting rows' badges, and the Close Shop confirmation counts them the way `close_shop` will act: only an unspent carry choice moves
  - `no_show_in_ms` counts down to when No-show is allowed, measured by the database for the same reason `undo_expires_in_ms` is — a tablet with a wrong clock must not offer a button the function would answer `too_early`
  - `just_served` is the Tickets Served within the Undo window, most recent first, each also carrying the `called_at` and `no_show_in_ms` of the call it came from. It is what makes the Undo survive a reload and appear on the Shop's other phone — and `undo_served` leaves `called_at` alone, so the screen has to be able to put the Customer back in the chair they were already in rather than starting their clock again
  - `undo_expires_in_ms` is measured by the database rather than by the screen, so a tablet with a wrong clock cannot offer an Undo that `undo_served` would then refuse. The screen counts it down on its own clock from the moment it arrives
  - Takes no Shop argument: it finds the Shop from `auth.uid()`, so a request cannot name one.
  - Raises `shop_inactive` when the caller runs no active Shop. The dashboard treats that as a state, not a failure — a layout and its page render at the same time, so the page cannot lean on the layout's redirect having happened first.
  - Delivered so far (#7): all four keys.
- `get_owner_history(days int default 30)` → `{ today: [{ id, number, name, status, joined_at, called_at, served_at }], served_by_day: [{ day, served_count }], this_month: { served_count, amount_sen } }`
  - `today` is every Ticket in the current Queue Day, whatever became of it, in number order — a Queue Day rather than a calendar date, because that is what the numbers restart with.
  - `served_by_day` is one entry per Malaysian calendar date (`YYYY-MM-DD`) over the last `days` days including today, newest first, a quiet day included at `0`.
  - `this_month` is the Billing Month so far, counted and priced as `billing_summary` will invoice it. Only `status = 'served'` counts anywhere, so an undone Done is not billed.
  - `days` outside 1–366 is a `22023`, not a token: nothing an Owner does can send one.
  - Finds the Shop from `auth.uid()` and raises `shop_inactive` like `get_owner_queue`.
  - Delivered so far (#13): all three keys.

### Estimated Wait (inside `get_customer_view`)
- Take Served Tickets in the current Queue Day ordered by `served_at`.
- If fewer than 5, return null.
- Otherwise `gap` = the median interval between consecutive `served_at` values, using the last 10. This reflects throughput, so it accounts for several chairs working at once.
- `estimate = (position + 1) × gap`, returned as a range of −30% to +30%, rounded to 5 minutes.

### Operator and cron functions (`service_role` only)
- `create_shop(slug, name, owner_user_id, heads_up_threshold?, max_queue_size?)` → the Shop
  - Inserts the Shop and opens its first Queue Day in one transaction, so a Shop can never exist without a current Queue Day.
  - Omitted settings take the column defaults, which are written down only in the schema.
  - The Owner's Auth user has to exist first, and lives outside this transaction: see [§8](#8-operator-admin-api).
- `billing_summary(month text 'YYYY-MM')` → `[{ slug, name, served_count, amount_sen }]`, where `amount_sen = served_count × 25`
  - Month bounds are computed in `Asia/Kuala_Lumpur`.
  - Every Shop is listed, oldest first, Deactivated ones included and a Shop that Served nobody at `0`, so "nothing to invoice" is never confused with "not counted".
  - A month that is not `YYYY-MM` is a `22023`; the admin API checks first.
  - Delivered so far (#13): all of it.
- `midnight_close()` → the number of Shops it closed (#44). Sets `joining_state = closed` on every Shop that is `open`, locking them in id order. A bare count rather than an envelope: it changes no Ticket, so there is nobody to alert
- `expire_carried_over()` → `{ result: { expired }, alerts }`
  - Removes Waiting Tickets with `carried_over_at < now() - 3 days` as `carry_over_expired`. A Called one is left in the chair.
  - Locks each affected Shop in id order, then returns the Heads-ups the Tickets behind are now owed. None for a Deactivated Shop, which cannot call anyone, nor for one whose current Queue Day has not Started.
- `erase_expired_personal_data()` → `{ erased_tickets, erased_ticket_ids, deleted_push_sends, deleted_join_bans }`. Sets `customer_name` and `device_id` to null where `finished_at < now() - 30 days`, and deletes `push_sends` rows older than 30 days and `join_bans` rows past their `ends_at`
  - The cron route then deletes each erased Ticket's user in OneSignal (`DELETE /apps/{app_id}/users/by/external_id/{ticketId}`), which takes the phone's subscription with it. 404 is the usual answer, for a Customer who never allowed alerts; other failures go to Sentry and are not retried
  - Never deletes a Ticket: Served ones are billed, and the rest are counted in the Owner's history.
  - Updates only Tickets that still hold a name or device, so a second run counts and touches nothing. Partial index `tickets_awaiting_erasure` keeps the nightly search for names and devices to exactly those.
  - Delivered so far (#15): both functions.
- `revoke_owner_sessions(user_id)` deletes the user's rows from `auth.sessions`, and the refresh tokens cascade with them. An access JWT already issued is still accepted by the Data API until it expires, so the JWT expiry is 10 minutes; the Auth server itself refuses a `getUser()` for a deleted session at once, which is what the dashboard layout asks on every render.
- `operator_shops(slug?)` → rows of every Shop column but `owner_user_id`, plus `owner_email` (joined from `auth.users`, so the API makes no Auth round trip per Shop) and `served_this_month`, the Served Tickets in the current Billing Month (Malaysia time; `status = 'served'` only, so an undone Done is not counted). With a slug, that one Shop or no rows. Both the list and the single-Shop reads go through it, so they cannot disagree.
  - Delivered so far (#14): both functions.

## 6. Realtime

- An `AFTER INSERT OR UPDATE` trigger on `tickets` and `shops` calls `realtime.send(jsonb_build_object('at', now()), 'queue_changed', 'shop:' || shop_id, false)`. One trigger function serves both tables, taking the column that holds the Shop id from its trigger argument.
- The payload carries **no ticket data**. A public broadcast is acceptable because it reveals only activity timing.
- Clients subscribe to `shop:{shop_id}` and refetch their view when a ping arrives, debounced by 300 ms.
- Clients also poll every 30 s and on `visibilitychange`, because mobile browsers drop sockets in the background.
- All three live in `lib/queue-changed.ts`, which both the Customer page and the dashboard use, so the two screens cannot fall out of step with each other.
- `realtime.send` swallows its own failures as a warning, so a Realtime outage can never roll back the mutation that triggered it; the poll covers the gap.

## 7. Next.js server surface

### Server Actions (mutations)
| Action | Auth | Calls |
|---|---|---|
| `joinQueue(slug, formData)`, called by the join form's `useActionState` action | Device cookie (created here if missing) | `join_queue` |
| `leaveQueue(ticketId)`, `chooseLastCall(ticketId, choice)` | Device cookie | Matching function |
| `callNext()`, `markServed(id)`, `undoServed(id)`, `markNoShow(id)`, `removeTicket(id)`, `openShop()`, `startLastCall()`, `cancelLastCall()`, `closeShop()` | Supabase session, Shop active | Matching function via the user-JWT client |
| `signIn(email, password)`, `signOut()` | — | Supabase Auth. `signIn` rejects Deactivated Shops, and makes the password sign-in alone with the secret key to forward the Owner's IP (third-party.md §3) |
| `signOutOtherDevices()` | Supabase session | Supabase Auth `signOut({ scope: "others" })`, through `endOtherSignIns` in `lib/auth/owner.ts` |

`signOutOtherDevices()` ends every Sign-in of the Owner but the calling device's, and answers an `OwnerOutcome` like the queue actions, refused only as `failed`. It asks `getUser()` first, because supabase-js treats a logout refused for a missing Sign-in as success: a device that has itself been signed out is sent to `/login` rather than told it worked. The other devices learn at once, since the dashboard layout's `getUser()` is refused for an ended Sign-in; their access JWTs stay good for the Data API until they expire, as with `revoke_owner_sessions`.

When `close_shop` answers `signed_out: true`, `closeShop()` clears the Sign-in's cookies and redirects to `/login?error=weekly`. The alerts still go: they were handed to `after()` first.

After a successful call, each action runs `after(() => dispatchAlerts(alerts))`.

Device cookie `vq_device`:
- Random UUID
- `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=34560000` (400 days, the browser maximum)
- `Secure` is set in production only. `next dev` on a LAN address is plain HTTP, where the browser would drop the cookie without a word and no Customer could ever hold a Ticket.
- Minted by the `joinQueue` Server Action, which is the only place it can be: Server Components cannot write cookies, so the first join is what gives a browser its identity.
- Read back as a UUID or not at all. A forged value would otherwise reach a `uuid` parameter and turn into a 500 instead of a view with no Ticket in it.

### Route Handlers (reads, `cache: no-store`)
- `GET /api/s/[slug]/me` → `get_customer_view`. 404 when the slug has no Shop. Reads the device from the raw `Cookie` header rather than `cookies()`, which keeps it testable as Request in, Response out
- `GET /api/owner/queue` → `get_owner_queue`. 403 `shop_inactive` when the caller runs no active Shop
- `GET /api/owner/history` → `get_owner_history`, with the default 30 days. 403 `shop_inactive` like the Queue

### Proxy (`proxy.ts`)
- Refreshes the Supabase session cookie using the `@supabase/ssr` pattern.
- Optimistically redirects `/dashboard/*` to `/login` when there is no session.
- The authoritative check, including `is_active`, happens in the dashboard layout and inside every owner function.

### Push dispatch (`lib/push.ts`)
- `dispatchAlerts(alerts)`:
  1. Load the alerted Tickets' numbers and Shops.
  2. Send one OneSignal notification per alert (`POST https://api.onesignal.com/notifications`), to `include_aliases.external_id = [ticketId]` on the `push` channel. TTL 10 min for `called` and `heads_up`, 1 h for the others; priority 10 for `called` and `heads_up`, 5 otherwise; `web_push_topic` is the kind, so a newer alert of a kind replaces the older one.
  3. Write one `push_sends` row per alert: `sent` with OneSignal's id, `no_subscriber` when OneSignal answers with an empty id, `error` when it refuses or cannot be reached.
  4. Report errors to Sentry, with the status code only.
- Text: `headings` is the Shop's name and `contents` the message (`pushHeadsUp`, `pushCalled`, `pushLastCall`, `pushShopClosed` in `lib/i18n`), both as `{ en, ms }`. OneSignal shows the language the page set with `OneSignal.User.setLanguage`. `url` is `{APP_BASE_URL}/s/{slug}`.

## 8. Operator admin API

Requests need `Authorization: Bearer <OPERATOR_API_KEY>`, compared in constant time. Missing or wrong key returns 401. Responses are JSON unless stated otherwise.

| Method & path | Body | Effect |
|---|---|---|
| `POST /api/operator/shops` | `{ slug, name, ownerEmail, ownerPassword, headsUpThreshold?, maxQueueSize? }`. Any other field is a 400, a Shop location included (ADR 0007) | Creates the Auth user with `auth.admin.createUser({ email_confirm: true })`, the Shop and its first Queue Day. `ownerPassword` has the same ≥ 10 character minimum as a reset, so a created password is never weaker than a replaced one. If the Shop insert fails, deletes the Auth user. Returns the Shop, `queueUrl`, `qrUrl` |
| `GET /api/operator/shops` | — | `{ shops: [...] }`: every Shop with `ownerEmail`, `isActive` and `servedThisMonth`, oldest first |
| `GET /api/operator/shops/[slug]` | — | One Shop, with `queueUrl` and `qrUrl` as the create returned them |
| `PATCH /api/operator/shops/[slug]` | Any of `{ name, headsUpThreshold, maxQueueSize, isActive }` | Updates the Shop and returns it as `GET` does. Setting `isActive: false` also calls `revoke_owner_sessions`. A body naming `slug` is a 400 that says the slug cannot be changed; any other unknown field is a 400 too, so a typo cannot pass as a no-op |
| `POST /api/operator/shops/[slug]/owner-password` | `{ password }` (≥ 10 characters) | `auth.admin.updateUserById`, then `revoke_owner_sessions`. 204 |
| `GET /api/operator/shops/[slug]/qr.png` | — | 1024×1024 PNG with error correction level M and a 4-module quiet zone, encoding `${APP_BASE_URL}/s/${slug}`. `Content-Disposition: inline; filename="<slug>-qr.png"` |
| `GET /api/operator/billing?month=YYYY-MM` | — | `billing_summary`. Returns `{ month, shops: [{ slug, name, servedCount, amountSen }], totalSen }`. The month is required: the run is normally for the month just ended, and a default would guess |

Shops are never deleted; they are deactivated instead. Every Shop response carries `servedThisMonth`, the Served count in the current Billing Month — `0` on the create response, since a Shop that has just opened has Served nobody.

Responses use camelCase, so the database's column names are not part of the API. Errors are `{ error, field?, message? }`:

| Status | `error` | When |
|---|---|---|
| 400 | `invalid_body` | Malformed JSON, or a field the `field` key names |
| 400 | `invalid_query` | A query parameter the `field` key names is missing or malformed |
| 401 | `unauthorized` | Missing or wrong bearer key |
| 404 | `not_found` | No Shop has the slug |
| 409 | `slug_taken`, `email_taken` | The slug or the owner email is already used |
| 500 | `internal_error` | Anything else; the detail is logged, not returned |

`POST /api/operator/shops` writes to two systems that cannot share a transaction. It creates the Auth user first, because `shops.owner_user_id` references it, then calls `create_shop`. If the Shop is rejected the Auth user is deleted again, so that retrying with a corrected slug doesn't then fail on a duplicate email.

## 9. Scheduled jobs (Netlify Scheduled Functions)

Netlify Scheduled Functions can't be called by URL in production and have a short execution limit. So the schedule lives in a tiny Netlify function, and the work stays in a Next.js Route Handler that the whole app shares.

`netlify/functions/daily.mts`:
```ts
export default async () => {
  const response = await fetch(`${process.env.URL}/api/cron/daily`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
  })
  if (!response.ok) throw new Error(`POST /api/cron/daily answered ${response.status}`)
}
export const config = { schedule: '0 16 * * *' } // 16:00 UTC = 00:00 Malaysia time
```

It throws on a missing `URL` or `CRON_SECRET` and on a failed call, so a broken run shows as failed in the Netlify function log. `URL` is one of the three read-only variables Netlify provides to functions at runtime. It imports nothing from the app, because Netlify bundles it separately from Next.js.

`POST /api/cron/daily`:
- Verifies `Authorization: Bearer ${CRON_SECRET}` in constant time; returns 401 otherwise. Netlify does **not** add this header automatically, so the scheduled function sends it.
- Runs `midnight_close` first (#44), so a failure further down never leaves Shops open overnight: every Shop with `joining_state = open` becomes `closed`. No Ticket changes, the Queue Day does not end, and Shops in `last_call` are left alone. The schedule is midnight for this step; the cleanup runs with it.
- Then runs `expire_carried_over`, dispatches the resulting alerts, then runs `erase_expired_personal_data`.
- Must be idempotent, because a manual "Run now" from the Netlify UI or a retry may call it twice. A run during the day is not harmless, though: the midnight close also closes the Shops open for business, and their Owners have to press Open Shop again.
- Sends the alerts inline rather than in `after()`, because nobody is waiting on this response except the scheduled function.
- Answers `200 { joiningClosed, expired, alerts, erasedTickets, deletedPushSends, deletedJoinBans, deletedOneSignalUsers }`: counts only, never names. `joiningClosed` is how many Shops the midnight close closed. Anything unexpected is reported to Sentry and answered `500 { error: "internal_error" }`. A missing `CRON_SECRET` crashes through, as a missing Operator key does.
- The bearer check, the 401, and the reported 500 all come from `bearerRoute` in `lib/bearer.ts`, which the Operator API uses too.
- Delivered so far (#15): all of it.

## 10. Environment variables

| Name | Where | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | client + server | Supabase |
| `SUPABASE_SECRET_KEY` | server only | Customer and Operator functions; Owner password sign-in, to forward the Owner's IP |
| `NEXT_PUBLIC_ONESIGNAL_APP_ID` | client + server | OneSignal app, for the Web SDK and the REST API |
| `ONESIGNAL_REST_API_KEY` | server only, secret | OneSignal REST API |
| `OPERATOR_API_KEY` | server | Admin API |
| `CRON_SECRET` | server | Cron route |
| `APP_BASE_URL` | server | QR target: `https://virtual-queue-system.netlify.app` in production |
| `OWNER_SIGN_IN_MAX_DAYS` | server | How old a Sign-in must be for Close Shop to end it (ADR 0006): `7`. Required, a positive whole number; otherwise Close Shop fails before closing anything |
| `NEXT_PUBLIC_SENTRY_DSN` | client + server | Error tracking. Absent: nothing is sent |
| `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN` | build | Source-map upload. Without the token the build skips it |

## 11. Testing

- **Types:** `bun run db:types` regenerates `lib/supabase/database.types.ts` from the local database, and every Supabase client is parameterised with it. Run it after each migration, and commit the result, so `tsc` catches a query that no longer matches the schema.
- **Queue rules (Vitest against `supabase start`):** these tests always run against the local stack, never the cloud project. One test file per function, covering:
  - Every row of the state machine table, including guards and error codes
  - Concurrent `call_next` from two connections calls two different Tickets
  - A concurrent join at `max_queue_size - 1` admits exactly one
  - Heads-up fires once and not on join inside the threshold
  - Close Shop carry-over renumbering and removal
  - A carried-over Ticket can't carry twice; 3-day expiry
  - A No-show joins again from the same device, at the back
  - Join Ban: three No-shows within 30 days and not spread over more; Served, Left, Removed and No-shows from before #45 not counting; ending after 30 days with the count afresh; one Shop and one device only; its place in the order of refusals; the nightly job deleting the ones that ended
  - Undo within and after 2 minutes; No-show before and after 5 minutes
  - Close Shop ending the caller's old Sign-ins on every device, leaving young ones and other Owners' alone, and ending none when refused
  - Sign out other devices ending the Owner's other Sign-ins, keeping the calling device's and other Owners', and failing for a device already signed out
  - Owner sign-in forwarding `x-nf-client-connection-ip` (never `x-forwarded-for`) with the secret key, and looking up the Shop and signing out with the publishable key
  - Close Shop refused while a Ticket is Called; Last Call cancel keeps choices; Leave while Called
  - Billing month boundaries in Malaysia time (a Ticket served at 23:59 MYT on the 31st vs 00:01 on the 1st)
  - Personal-data erasure
  - An Owner can't act on another Shop
- **Admin API:** create, patch, deactivate, password reset, QR response type, 401 without the key.
- **End-to-end:** see [frontend.md](./frontend.md#testing).

## 12. Deferred items and confirmed rules

**Deferred (agreed):**
- Recovering a Ticket after the browser data is cleared (for example a secret ticket link)
- Owner forgot-password by email (needs a custom domain and Resend)
- WhatsApp alerts
- Automated invoicing and payment
- A "+1 served in person" counter
- Barbers
- Multi-shop Owners

**Rules confirmed after the first draft (2026-09-13):**
1. **Close Shop is blocked while any Ticket is Called.** Auto-resolving would either bill an unconfirmed haircut or drop a real one.
2. **Last Call can be cancelled** ("Reopen joining") before Close Shop. Existing stay/next-day choices are kept; a new Last Call can change them.
3. **Carried-over Tickets are renumbered 1..k** in the new Queue Day, in their original order. They are at the front anyway, and keeping old numbers would clash with the new day's numbers.
4. *Withdrawn ([ADR 0007](../adr/0007-joining-needs-no-location.md)):* joining needs no location, so there is no Join Radius or tolerance to tune.
5. **Leave is allowed while Called**, not only while Waiting, so the Owner frees the chair immediately instead of waiting 5 minutes for No-show.
6. *Withdrawn with rule 4:* a No-show who wants to come back joins again like anyone else, at the back of the Queue.
