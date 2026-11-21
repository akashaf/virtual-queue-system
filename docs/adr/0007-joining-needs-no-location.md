# Joining needs no location; the Owner opens the Shop and No-shows earn a Join Ban

Supersedes [ADR 0002](0002-join-radius-location-check.md). Some Customers keep location sharing off on their phones and will not turn it on, and under ADR 0002 they could not join at all. So a Customer may now join from anywhere, and where they are is never checked. The Shop stores no coordinates. What used to keep the Queue honest is now three other rules. Joining is open only after the Owner taps **Open Shop**, and every Close Shop and the midnight close (00:00 Malaysia time) close it again, so a photo of the poster or a shared link only works on a day the Shop is open. Each device may hold one active Ticket per Shop. A device's third No-show at a Shop within 30 days earns it a 30-day **Join Ban** at that Shop.

## Considered Options

- **Keep the Join Radius and let Customers without location ask the Owner to add them.** Rejected: it puts work on the Owner at the counter, and the Owner has no way to add a Ticket.
- **Opening hours per Shop** instead of Open Shop. Rejected: hours, holidays and days off would all need maintaining, and a Shop that opens late would still take joins at the listed time.
- **A QR code that changes every day.** Rejected for the same reason as in ADR 0002: it needs an in-shop screen or a new poster every day.
- **Ban by phone number (SMS code) or browser fingerprint** instead of the device cookie. Rejected: an SMS costs money and amounts to an account, and fingerprinting is unreliable on iPhones and is tracking. A ban tied to the cookie is dodged by clearing site data. We accept that.

## Consequences

- Someone at home with the link can join while the Shop is open. No-show and the Join Ban are what stop that from paying off.
- Rejoin went with the Join Radius. It existed only to exempt a No-show from the location check, so a No-show Customer now just joins again at the back of the Queue.
- The device ID is now also used to count No-shows, kept no longer than the existing 30-day erasure. At the product owner's decision, the privacy notice does not mention this. A Customer finds out from the warning after their second No-show and from the ban screen.
- No-shows from before this change count toward nothing.
