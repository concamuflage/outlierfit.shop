# Playwright Tests

Browser and API scenarios are written in Gherkin under `features/` and run with
`playwright-bdd` and Playwright. Jenkins runs regression scenarios on staging and
separate read-only `@smoke` features on production.

## Coverage Map

Counts include all five password-policy outline rows, not just the outline title.

| Playwright feature | Cases | Checks |
| --- | ---: | --- |
| `features/ui/signup_login.feature` | 8 | Unverified/wrong-password rejection, delivery/sender/link, resend, duplicate signup, five invalid passwords |
| `features/ui/ResetPassword.feature` | 2 | Verified/unverified reset, delivered reset link, new-password login, verification status after reset |
| `features/ui/modal.feature` | 1 | Open, switch, and close auth modals |
| `features/ui/cart.feature` | 1 | Both categories, quantity changes, subtotal, one flat shipping fee |
| `features/ui/CartAndDrawerSyn.feature` | 2 | Variant IDs, quantities, shipping, and total equality in both directions |
| `features/ui/checkout.feature` | 2 | Saved/empty addresses, alternative selections, editing, adding shipping and separate billing |
| `features/ui/paymentDev.feature` | 3 | New-user card payment, webhook fulfillment, invoice email/PDF/link, browser Back and Stripe Back |
| `features/ui/referral-checkout.feature` | 1 | API login, referral discount, paid total, and invoice code |
| `features/ui/referral-link-credit.feature` | 1 | Guest referral link, automatic code, two UI payments, credit maturation and redemption, invoice |
| `features/ui/product-reviews.feature` | 2 | Signup API, purchase-only review eligibility, three published ratings, public average |
| `features/api/orders-api.feature` | 1 | Order list/detail, paid/unshipped state, item snapshots |
| `features/api/orders-invoice-api.feature` | 1 | Complete invoice metadata, both addresses, prices, sizes, quantities |
| `features/api/cart-api.feature` | 1 | Save/retrieve/clear, item IDs, quantities, address selections |
| `features/api/checkout-api.feature` | 1 | Local mock payment, list/detail/invoice, both PDF endpoints, stock deduction |
| `features/api/profile-api.feature` | 1 | Authentication/password checks, deletion, subsequent login rejection |

Additional regression coverage includes the two existing desktop/mobile modal
login/cart cases, production URL rejection, live Stripe key rejection, and forced
failure-path fixture cleanup.

## Feature Files And Step Definitions

Browser features live in `features/ui/` and HTTP API features in `features/api/`.
Shared steps live in `steps/`. Production features and steps use separate directories.
For example, `features/ui/signup_login.feature` includes:

```gherkin
Scenario: User cannot sign up twice with the same email address
  When I try to sign up with an existing verified email
  Then signup should say that the account already exists
```

Files such as `steps/auth.steps.ts` bind those steps to real actions and assertions. Shared page
objects and the `sandbox` fixture preserve cleanup. `npm run bddgen` validates
all steps and generates `.features-gen/`, which is ignored and must not be edited.
The npm test commands regenerate it automatically before running Playwright.

Run one feature, for example:

```bash
PLAYWRIGHT_BASE_URL=http://localhost:3100 RUN_MAIL_TESTS=1 \
npm test -- features/ui/signup_login.feature
```

Checkout tests use private catalog variants and disposable accounts. Invoice
email checks confirm the sender and validate the linked PDF; the app sends a
download link, not a PDF attachment.

## Setup And Run

Settings come only from the project-root `.env.local`, with process environment
overrides. No additional env file is needed. Use Node 22 and installed Chrome.

```bash
cd /Users/Mark_1/project888/playwright-tests
npm ci
npm run typecheck
```

Start a local app in another terminal. Explicit origins keep email/reset/payment
links on this app instead of another project using port 3000:

```bash
cd /Users/Mark_1/project888
CLIENT_ORIGIN=http://localhost:3100 NEXTAUTH_URL=http://localhost:3100 \
APP_URL=http://localhost:3100 EMAIL_VERIFICATION_APP_URL=http://localhost:3100 \
npm run dev -- --port 3100
```

For reliable browser runs, prefer a local production build instead of Fast Refresh:

```bash
cd /Users/Mark_1/project888
npm run build
npm run start
```

The root `.env.local` must set `APP_URL=http://localhost:3000` (and matching
`NEXTAUTH_URL` / `CLIENT_ORIGIN`) for that server. `APP_URL` controls verification,
reset, invoice, and Stripe redirect links even when `NODE_ENV=production`.
For example, a locally delivered verification link must start with
`http://localhost:3000/verify-email`, not `https://outlierfit.shop/verify-email`.
Optional `EMAIL_VERIFICATION_APP_URL` and `PASSWORD_RESET_APP_URL` override
`APP_URL` for their respective emails. Rebuild/restart after source changes;
restart after changing server env settings. Keep Stripe credentials in test mode.

Run non-mail/non-payment regression tests:

```bash
cd /Users/Mark_1/project888/playwright-tests
PLAYWRIGHT_BASE_URL=http://localhost:3100 npm run test:regression
```

All tests use a fresh browser context. Database tests additionally create unique
accounts, private product variants with 20 units, and their own addresses/orders.
The imported Shirts and T-shirts catalog supplies taxonomy prerequisites; tests
do not deduct or restore shared product inventory. Teardown runs on failure too
and transactionally removes owned rows, including Stripe/payment dependencies.
Open, owned Stripe test sessions are expired before deletion. Cleanup errors are
reported as failures, not hidden. No personal/shared configured account is edited.

Cart, cart/drawer synchronization, checkout/address review, and payment-cancellation
scenarios use API login for setup. For example, `I am a verified disposable customer`
calls `authenticate(page.request, account)` before opening `/products`; cookies are
shared with that scenario's browser, and the visible Sign out button confirms the
browser is authenticated. Saved-address setup uses the same method after seeding
the scenario's own addresses. No scenario reuses another test's account or session.
Explicit login steps in signup/password-reset scenarios, the modal-login regression,
and the new-customer payment scenario still exercise the UI login form.

The sandbox seeds accounts for tests that only need an existing customer.
`sandbox.account({ mail: true })` creates a Gmail alias and marks its account
verified in PostgreSQL. `sandbox.account({ mail: true, verified: false })` keeps
the account unverified so its password reset must verify it. The sandbox can
update only accounts created by the current test.

Local parallel browser scenarios also use distinct simulated client IPs for
same-origin `/api/store/auth/*` requests. For example, two signup scenarios have
different reserved `2001:db8::/32` addresses, so they do not consume each other's
ten-attempt IP bucket. The real endpoint, validation, email send, and rate limit
still execute; multiple attempts within one scenario keep the same client IP.
Only the test fixture changes headers: no application limit is disabled or raised.
No identity headers are added to Stripe, Gmail, other app routes, or staging.
Staging still needs to respect the shared client-IP and provider rate limits;
this local isolation does not promise unrestricted parallel email sending there.

## Opt-in External Tests

Mail needs Gmail read credentials (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`GMAIL_REFRESH_TOKEN`, or a temporary `GMAIL_ACCESS_TOKEN`), `RESEND_FROM_EMAIL`,
and working app email delivery. `TEST_EMAIL_BASE` defaults to the existing Gmail
test mailbox; every scenario uses a unique plus alias. Polling defaults to 120
seconds (`GMAIL_POLL_TIMEOUT_MS`), accepts only fresh mail for the recipient, and
checks link origin instead of silently rewriting a production link to staging.

Only the dedicated signup and resend scenarios send and read verification
messages. The reset scenarios read reset messages, and the successful card
payment scenario reads its invoice message.

The order shipping scenario places a paid order through local mock checkout,
then verifies the admin dashboard, the buyer's order history, and the delivered
message through the Gmail API. It uses the shipping migration and the existing
`TEST_REFERRAL_ADMIN_EMAIL` and `ADMIN_PASSWORD` credentials.
The account must be listed in `ADMIN_EMAILS`. Keep Resend enabled and run against the same origin
configured in `APP_URL`. From the repository root:

```bash
PLAYWRIGHT_BASE_URL=http://localhost:3000 RUN_MAIL_TESTS=1 RUN_MOCK_PAYMENT_TESTS=1 \
npm --prefix playwright-tests test -- features/ui/order-shipping.feature
```

The local `chromium-shipping` project keeps the video even on success. Open the
scenario in `npm run report` from `playwright-tests` and select its video attachment.

The resend-verification scenario records the original delivered link without
opening it, then confirms the resend response and waits for a different link.
For example, an original token delivered within two seconds of the resend cannot
satisfy the new-message lookup. This avoids following an invalidated token while
Gmail is still indexing the replacement email; timestamp tolerance alone cannot
distinguish the two messages.

```bash
PLAYWRIGHT_BASE_URL=http://localhost:3100 RUN_MAIL_TESTS=1 \
npm run test:mail -- --grep-invert @payment
```

Payment scenarios require a test key and explicit opt-in. Each hosted session's
actual `livemode=false`, `cs_test_` ID, and owner are checked before card entry.
The successful-payment case also requires mail and genuine webhook delivery to
the app (Stripe CLI forwarding for localhost, or the staging test webhook).
Do not use synthetic `cs_test_api_*` IDs, fake successful responses, or test cards
on production. No test is retried automatically after a payment click.

`features/ui/referral-checkout.feature` seeds verified accounts A and B and
reads A's referral code using A's API session. B signs in through
`page.request` so the browser uses B's session cookies. A private $34.99 shirt
with $8.95 shipping and a $5 referral discount must
charge $38.94. Assertions compare the cart, real Stripe payment, owned invoice
JSON and drawn PDF text (code, discount and total). A cannot read B's invoice.
The sandbox fixture removes both users and their owned DB data after pass/failure.
When the test downloads the PDF against localhost outside CI, it saves a
separate copy in the repository's Git-ignored `.local/playwright-invoices/`
directory. The test prints the path, for example
`referral-invoice-order-111-<uuid>.pdf`. Copies survive test cleanup and reruns;
delete them manually when you no longer need them.

For local runs, stop any Stripe listener forwarding to a different app instance
that shares this database. In a separate terminal, forward the test-mode webhook
to the same port as `PLAYWRIGHT_BASE_URL`:

```bash
stripe listen --events checkout.session.completed \
  --forward-to http://localhost:3001/api/stripe/webhook
```

Wait for the listener to print `Ready!` and start the app on port 3001 with
that listener's `STRIPE_WEBHOOK_SECRET`. A successful run shows a forwarded
`checkout.session.completed` request with HTTP 200. If the checkout status
stays pending with HTTP 409, check that the listener is forwarding to the same
port and that the app is using its signing secret.

```bash
PLAYWRIGHT_BASE_URL=http://localhost:3001 RUN_PAYMENT_TESTS=1 \
npm test -- features/ui/referral-checkout.feature
```

This scenario needs the referral migration, a Stripe test key with coupon-write
permission, and local webhook forwarding. Tags `@regression @payment` put it in
staging's serial external-service lane;
production smoke never includes it. No payment is retried automatically.

The local-only `features/ui/referral-link-credit.feature` covers the full earn
and spend flow. B opens A's link as a guest, signs in with a sandbox account, and
pays in Stripe Checkout. The fixture
backdates only B's disposable test order so the existing admin API can record
delivery 31 days ago and the normal 30-day rule can make A's $5 available.
A pays through Stripe Checkout and the test verifies the PDF's $5 discount and
$38.94 total, plus the ledger showing the deduction was entirely store credit.
Both payments are test mode, and the sandbox cleans up both orders and credits.

Set `TEST_REFERRAL_ADMIN_EMAIL` and `ADMIN_PASSWORD` in the local
environment for an existing verified test account included in `DEV_ADMIN_EMAILS`.
With the test-mode webhook listener targeting the same port as the dev app:

```bash
PLAYWRIGHT_BASE_URL=http://localhost:3000 RUN_PAYMENT_TESTS=1 \
RUN_REFERRAL_CREDIT_TESTS=1 npm test -- features/ui/referral-link-credit.feature
```

```bash
PLAYWRIGHT_BASE_URL=http://localhost:3100 RUN_PAYMENT_TESTS=1 RUN_MAIL_TESTS=1 \
npm run test:payment
```

The mock endpoint is development-only and remains disabled on staging/production:

```bash
PLAYWRIGHT_BASE_URL=http://localhost:3100 RUN_MOCK_PAYMENT_TESTS=1 \
npm test -- --grep @dev-only
```

### Product Review Scenarios

The review feature creates its accounts through the real signup API, marks
them verified in PostgreSQL, and buys through local mock checkout. From the
repo root, run `npm run migrate:up` against the same local database the dev server
uses. The review migrations create the `product_reviews` table and add its
`admin_reply` column. Start the app with `RESEND_API_KEY=''` to prevent the
four API signups from using Resend quota:

```bash
RESEND_API_KEY='' APP_URL=http://localhost:3100 NEXTAUTH_URL=http://localhost:3100 \
npm run dev -- --port 3100
```

Then run the feature from the repo root:

```bash
PLAYWRIGHT_BASE_URL=http://localhost:3100 RUN_MOCK_PAYMENT_TESTS=1 RUN_REVIEW_SIGNUP_TESTS=1 \
npm --prefix playwright-tests test -- features/ui/product-reviews.feature
```

The review scenarios use their own product and customers. Ratings of 5, 4, and
2 display as `3.7 out of 5` to a guest. Run the delivered-mail scenarios against
a separate server with Resend configured.

The purchase-eligibility scenario signs in with `TEST_REFERRAL_ADMIN_EMAIL`
and `ADMIN_PASSWORD` to post a store reply. The account must be
verified and included in `ADMIN_EMAILS`.

The local `chromium-reviews` project retains a video for every `@ProductReviews`
scenario, including successful runs. Open a review result in `npm run report`
to watch its recording. To select the review project explicitly, run
`npm test -- --project=chromium-reviews` with the same review opt-ins.

Production hosts and production-named databases are blocked. For staging, the
process must also point DB settings at the staging database (for example via a
local tunnel), and email links must use the staging origin. A fixture's NextAuth
session is checked against its exact DB user ID before API assertions.

## Reports And CI

`npm test -- --list` lists discovered scenarios and native checks without running
them. `npm run test:headed`
opens Chrome; `npm run test:ui` opens Playwright's UI. `npm run report` displays
`playwright-report`; JUnit output is `test-results/junit.xml`. Failed browser tests
include a screenshot/video. Local recordings and per-scenario artifacts live
under `$TMPDIR/outlierfit-playwright-<workspace-id>/test-results/` so live writes
do not trigger Next.js Fast Refresh. Use the HTML report or the attachment path
printed by Playwright to open them. Local HTML reports play retained videos at
0.01×, so a 4-second recording takes about 6 minutes 40 seconds at the browser's
normal speed. The original `video.webm` remains in the run's results directory.
Staging keeps using `test-results/`.
Trace archives are retained on staging failures. Local runs skip trace
packaging by default. To collect one for a focused local run, use
`npm test -- --trace=retain-on-failure features/ui/cart.feature`.
Keep artifacts private: they can include test mail links and hosted Checkout URLs.

Tags are `@smoke`, `@regression`, `@api`, `@mail`, `@payment`, and `@dev-only`.
The default `npm test` run skips mail/payment/mock cases unless their flags are
set. `npm run test:regression` remains the quick local subset excluding mail,
payment, and mock cases. `npm run test:regression:staging` selects all regression
cases except `@dev-only`, using up to three workers. It requires mail/payment opt-ins;
the Jenkins wrapper supplies those flags and staging/CI credentials automatically.

Staging uses separate projects: `chromium-ui` runs ordinary UI scenarios fully
in parallel (including scenarios in the same feature), capped at three workers.
`chromium-external` runs UI cases tagged `@mail` or `@payment` one at a time;
`api` and `support` also each have a one-worker cap. The global cap is three, not
three workers per project added together. Filters are disjoint, so email/payment
cases do not also run in `chromium-ui`. Results merge into the same JUnit/HTML
reports. Normal local commands keep their existing single-worker default.

After staging deployment and the HTTPS health check, `Jenkinsfile.staging` runs
`bash scripts/deploy/ci.sh staging regression`. This post-deployment gate includes both API and browser scenarios,
Gmail verification/reset, and real test-mode Stripe payment/cancellation. Build
unit checks are unchanged. The manual
`Jenkinsfile.staging.full-tests` job uses the same Playwright regression command.

The wrapper installs this package's pinned dependencies, uses the Jenkins VM's
installed Chrome, reads `outlierfit-staging-env` and `outlierfit-ci-env` in memory,
and installs Playwright's matching FFmpeg binary using `npx playwright install ffmpeg`.
Chrome alone does not supply the versioned FFmpeg cache used by failure-video
recording. Both staging regression and production smoke install it as the Jenkins
user after `npm ci`; a missing/download-failed binary stops setup before tests.
The wrapper connects fixtures to the staging DB through an SSH tunnel. It rejects a live
Stripe key, production DB, or wrong configured origin, and disables proxies.
No local dev credentials are uploaded. Jenkins collects JUnit and HTML reports,
including failed-test artifacts, before any promotion can proceed. Keep artifacts
private because they may contain temporary mail or Checkout links. These changes
take effect when the configured Jenkins branch receives the updated files.

## Production Smoke Features

Production promotion now runs `npm run test:smoke:production` from Jenkins after
the health check and before finalization.

`features/production/smoke.feature` contains `@smoke @production-safe` scenarios
for public catalog/photos, product details, and shipping/returns. For example,
`Customers can inspect a listed product` opens a catalog link and checks the name
and Generic brand. These are executable Gherkin scenarios, not the old script.

`playwright.production.config.ts` pins `https://outlierfit.shop`, loads only
`production/` step definitions/fixtures, and never imports the staging database
fixture. The fixture blocks non-read-only browser requests; there is no signup,
email verification, cart modification, or test-card payment on live production.
Google Analytics `POST /g/collect` beacons to `https://www.google-analytics.com`
and `https://www.google.com` are aborted without failing the smoke gate, preventing
test page views from reaching analytics. All other writes still abort and fail,
including `POST https://outlierfit.shop/g/collect` and `POST /api/cart`.
Existing staging `@smoke` cases that create accounts or payments are deliberately
not included. The normal/staging config excludes `features/production/` entirely.

The production command generates `.features-gen-production/` and produces separate
`playwright-report-production/` and `test-results-production/junit.xml` reports.
One worker runs with no retries. Only test dependencies are installed on Jenkins;
the promoted application artifact is not rebuilt or modified. Jenkins archives
the reports and rolls the production backend back if this gate fails.
