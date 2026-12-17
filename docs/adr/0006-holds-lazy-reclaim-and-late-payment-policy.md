# ADR-0006: Holds reclaimed lazily plus by a sweeper; late-payment rescue

**Context.** A hold must stop blocking seats after its TTL. A payment can also arrive after the TTL.

**Decision.**

- **Correctness** uses the timestamp, not the sweeper: a hold with `heldUntil <= now()` is reservable and
  is taken over by a new reservation under the same row lock.
- The **sweeper** is for tidiness: it sets expired bookings to `EXPIRED` and frees their seats, so the seat
  map and reports stay accurate.
- **Late payment:** a captured payment after expiry confirms the booking only if every seat is still free or
  still ours, under lock. Otherwise the payment is refunded.
- **Checkout** after expiry returns `410 HOLD_EXPIRED`, so a customer is not charged for a released hold.

**Alternatives rejected.**

- _Only the sweeper._ Seats stay blocked for up to one sweep interval, and a stalled sweeper blocks them forever.
- _Always refund late payments._ Simpler, but it refunds customers whose seats are still free, which is a
  worse outcome for them and for us.
- _Always honour late payments._ Would double-sell a seat taken during the gap.

**Consequences.**

- Two code paths confirm a booking (normal and late), distinguished by `lateConfirmed`, so support can see them.
- The policy is one place in `webhook.service.ts`, and it is a product decision.
