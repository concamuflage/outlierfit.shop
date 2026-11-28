# Referral Store Credit

All referral owners are ordinary verified users. There are no affiliate roles or
separate partner accounts. This follows Jihuota's per-account codes, checkout
attribution and post-payment bonus tracking, but not its cash/refund payouts.

## Customer Flow

1. Sign in and open Profile > Referrals for a permanent code and `/r/OF...` link.
2. A valid link stores an HttpOnly, SameSite=Lax attribution cookie for 30 days
   and opens the catalog. Customers sign up through the normal signup form.
3. At checkout, a new customer's first paid order can use the code for $5 off.
   Manually entering another user's code is supported. A code cannot refer its
   own account, and a refunded previous purchase still counts as a paid order.
4. A genuine paid Stripe webhook creates one $5 referral reward. It starts as
   awaiting delivery. Admin-recorded delivery starts the existing 30-day return
   window. Pending rewards do not count toward spendable credit.
5. After 30 days, a paid order without a return or refund earns $5 store credit.
   Eligibility is derived from database time whenever the balance is read; it
   does not depend on a scheduled job running at an exact time.
6. On future orders, customers can opt into applying available credit to items,
   never more than the merchandise subtotal. For example, a $24.99 tee with $5
   credit costs $19.99 plus the unchanged $8.95 shipping fee.

Referral discounts/store credit cannot stack with Stripe promotion codes in the
same session. The combined referral/credit amount is a fixed server-created
Stripe coupon. Item prices, eligibility, cents and balances are never accepted
from browser totals. The gross item subtotal and discounted paid order total
are stored separately; Stripe's received amount must match the discounted total.

## Administration

The development allowlist is server-only:

```ini
DEV_ADMIN_EMAILS=zhanlian@bu.edu
```

Restart the development server after editing `.env.local`. Sign in as that
verified ordinary account and follow Profile > Referrals > Manage referrals,
or open `/admin/referrals`. The allowlist does not create an account or verify it.
Both the page and every admin API request check the authenticated database user.
Other users cannot gain access by changing a request email or a client-side flag.

Access is enabled only for `NODE_ENV=development` or explicitly
`APP_ENV=development` (for a local production-mode build). Production/staging
must not set `APP_ENV=development`. Production admin access is deliberately not
provisioned by this development-only mechanism.

Record the actual delivery timestamp, not the order or shipment date. The server
rejects dates before payment or in the future. Start a return as soon as a return
request is accepted, including one requested just before the deadline. This blocks
the reward immediately, even if the item arrives later. Mark receipt when the
item comes back. Only an open return can be cancelled. Every change requires an
audit note and saves the acting admin, order, action and timestamp.

Any partial or full Stripe refund disqualifies the associated referral reward.
A fully refunded purchase restores any store credit spent on that purchase.
Partial refunds do not automatically restore spent credit; an operator must
review the appropriate cash/credit split. Late returns/refunds can remove credit
already earned; if spent, later rewards first offset the resulting balance deficit.
The admin screen records logistics only; it does not itself issue refunds.

## Setup And Deployment

Run the additive migration through the existing migration command:

```bash
npm run migrate:up
```

Do not delete or replace the existing baseline. Staging/production pipelines run
this migration before deploying the artifact. No data is copied from dev.

Stripe restricted API keys need Coupons write access in addition to the existing
Checkout/PaymentIntent permissions. Webhook destinations must subscribe to:

- `checkout.session.completed` (existing paid-order fulfillment)
- `checkout.session.async_payment_succeeded` (fulfillment after a delayed payment succeeds)
- `checkout.session.async_payment_failed` (releases holds after a terminal delayed-payment failure)
- `checkout.session.expired` (releases abandoned credit holds)
- `charge.refunded` (disqualifies rewards for partial/full refunds)

Configure these separately for local CLI forwarding, staging test mode and
production live mode. Code changes do not alter Stripe Dashboard subscriptions
or Secret Manager values. Do not enable live-mode payment tests.

## Consistency And Recovery

Credit holds are serialized per account and counted against available balance.
The next checkout expires a previous open owned session before releasing its
hold. A completed payment's hold cannot be released this way. Paid-order stock
deduction, reward creation and credit consumption commit together. Duplicate
webhook delivery returns the existing order rather than deducting/awarding twice.

If Stripe's response is lost before its session ID can be persisted, its hold is
retained rather than risking double-spending. An operator must reconcile the
owned Stripe session with `referral_checkouts` before releasing that hold. Never
release a hold for a paid session. Refund records are retained by PaymentIntent
ID, so a refund event arriving before order fulfillment is applied once its
payment is linked. Orders without referrals preserve their existing flow.

Self-referral prevention is account-based. It does not establish that different
email accounts belong to different people; monitor abuse before scaling the
program. The current implementation does not add device/card fingerprinting.

Tests are authored under `test/unit/referrals.test.cjs`; they are not run as part
of implementation when the user has requested manual test execution.

```bash
node --test test/unit/referrals.test.cjs
RUN_REFERRAL_DB_TESTS=1 node --test test/unit/referrals.test.cjs
```

The second command additionally checks actual SQL maturity, return/refund effects
and concurrent credit holds in a temporary isolated schema on the local dev
database (`localhost:5433/clothes`). It refuses cloud/production DB overrides.
