# Virtual Queue System

Walk-in customers join a Shop's queue from their phone instead of waiting on site, and are alerted when their turn approaches. Shop owners run the queue from a dashboard. Barbershops are the first market, so some examples below speak of haircuts and chairs; the terms themselves are meant to hold for any walk-in business.

## Language

### People and places

**Operator**:
The platform owner who onboards Shops and creates Owner accounts. Not a Shop user.
_Avoid_: Admin, super-admin

**Shop**:
A single business location with exactly one Queue (today, a barbershop). Onboarded manually by the Operator, never self-registered.
_Avoid_: Store, outlet, branch, tenant

**Owner**:
The person who logs in to run a Shop's Queue. One Owner account belongs to one Shop.
_Avoid_: Admin, merchant, staff, user

**Customer**:
An unauthenticated walk-in person holding a Ticket. Identified only by the display name they enter and the device they joined from.
_Avoid_: User, client, guest

**In-person Customer**:
Not modelled. Someone waiting physically without a Ticket is served outside the system, is never recorded, and never billed.

**Deactivated Shop**:
A Shop the Operator has switched off. Its Queue accepts no Tickets and its Owner cannot log in; its history is kept.

**Sign-in**:
An Owner being logged in on one device. Each device has its own, which ends at the first Close Shop seven or more days after it began, or earlier when the Owner signs out, or signs out other devices from another one.
_Avoid_: Session, login

**Barber**:
Not modelled, nor is any individual server. The Queue is shop-wide; any free chair (or counter) takes the next Ticket.

### Queue

**Queue**:
The single, shop-wide, first-come ordering of a Shop's active Tickets.
_Avoid_: Line, list, waitlist, booking

**Ticket**:
One Customer's place in a Queue, from joining until it reaches a final status. A device may hold at most one active Ticket per Shop.
_Avoid_: Entry, booking, reservation, appointment, transaction

**Ticket status**:
- **Waiting**: in the Queue, not yet called.
- **Called**: the Owner has summoned the Customer to a chair.
- **Served**: the Owner marked the service done (at a barbershop, the haircut). Final once the 2-minute Undo window passes; within it the Owner may revert it to Called.
- **No-show**: called but never arrived. Final.
- **Left**: the Customer cancelled their own Ticket. Final.
- **Removed**: taken out by the Owner or by the system. Final.

**Call next**:
The Owner action that moves the first Waiting Ticket to Called. Separate from marking a Ticket Served, so several Tickets may be Called at once (one per free chair).

### Joining and alerts

**Joining**:
Whether a Shop's Queue accepts new Tickets right now: **Open**, **Last Call**, or **Closed**. A Customer may join from anywhere while it is Open; where they are is never checked.

**Join Ban**:
A 30-day period in which one device may not create Tickets at one Shop, starting from that device's third No-show at that Shop within 30 days. Counting starts afresh when it ends. Other Shops are unaffected.
_Avoid_: Block, blacklist, suspension

**Heads-up**:
The one-time alert sent the first time a Waiting Ticket has the Shop's Heads-up Threshold (default 3) or fewer Waiting Tickets ahead of it, once its Queue Day has Started. Before then nobody is told to head back, however near the front: a Ticket inside the threshold is told at the day's first Call next. Distinct from the alert sent on being Called.
_Avoid_: Reminder, warning

**Estimated Wait**:
A rough range shown to a Waiting Customer, derived from the pace of recent Served Tickets in the current Queue Day — the gaps between serves, so several chairs working at once read as a faster queue. Hidden until enough Tickets have been Served.

### The queue day

**Queue Day**:
The span between two Close Shop actions. Ticket numbers restart at each new Queue Day. Not tied to calendar dates or opening hours.
_Avoid_: Session, shift, business day

**Started**:
A Queue Day has Started once it has had its first Call next. Close Shop opens the next Queue Day at once, with Joining Closed and the Carried-over Tickets at its front, so a day can wait all night before it Starts. No Heads-up goes out before it does.
_Avoid_: Opened, begun (the day exists, and takes joins, before it Starts)

**Open Shop**:
The Owner action that sets Joining to Open. Needed after every Close Shop, so a Queue takes new Tickets only on a day its Owner has opened it. Call next works before it, for the Carried-over Tickets.
_Avoid_: Start (that is Started, the first Call next)

**Last Call**:
The Owner action that stops new Tickets from joining and tells every Waiting Customer the shop is closing soon. Only possible while Joining is Open.

**Close Shop**:
The Owner action that ends the current Queue Day. Unresolved Waiting Tickets become Removed. The next Queue Day begins with Joining Closed.

**Midnight close**:
At 00:00 Malaysia time, any Shop whose Joining is still Open becomes Closed, so a Shop whose Owner forgot Close Shop takes no joins overnight. No Ticket is touched and the Queue Day does not end.

**Carried-over Ticket**:
A Waiting Ticket whose Customer chose, after Last Call, to move to the next Queue Day. It goes to the front of that day in original order, may carry over only once, and is Removed after 3 days.
_Avoid_: Booking, reservation, deferred ticket

**Served Ticket**:
A Ticket that reached Served. The only billable event: the Owner is charged RM0.25 each from their first day, invoiced monthly by the Operator. Belongs to the calendar month (Malaysia time) in which it was marked Served. Never deleted.
_Avoid_: Transaction, sale, completed order

**Billing Month**:
A calendar month in Asia/Kuala_Lumpur time, used to total a Shop's Served Tickets for its invoice.
