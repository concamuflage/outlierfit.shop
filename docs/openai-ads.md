# OpenAI Ads purchase measurement

The storefront uses Pixel `9rARSzzBoa45hNsjaXgcCm` with the official
`https://bzrcdn.openai.com/sdk/oaiq.min.js` SDK. It loads only at
`https://outlierfit.shop`; local and staging visits never load the live Pixel.
Development can opt into a separate test Pixel as described below.
Debug logging is disabled. The Pixel ID is public configuration, not a secret.

Login supplies `user.email_sha256` through `oaiq("init", ...)`. Email is trimmed,
lowercased, UTF-8 encoded, and hashed with SHA-256 before this explicit handoff.
For example, ` Buyer@Example.com ` is hashed as `buyer@example.com`.
Logout initializes an empty matching user object. Customer email is not added
to confirmation-page markup for tracking.

The confirmation page reads `/api/ads/openai/purchase?orderId=174`. This private,
noncached endpoint requires the signed-in owner, a paid order, and a matching
paid receipt from live Stripe Checkout (`cs_live_...`). It returns the receipt's
actual amount and currency, including discounts. Pending webhook/payment-link
results are retried for up to 20 seconds. Mock and Stripe test purchases are excluded
from production reporting; the explicit local test mode uses test receipts instead.

For example, a $38.94 payment sends:

```js
oaiq("measure", "order_created",
  { type: "contents", amount: 3894, currency: "USD" },
  { event_id: "order_174" });
```

A browser marker plus an in-memory guard prevents repeat confirmation visits
from queuing the same purchase. The stable event ID also supports OpenAI's
deduplication. This is browser measurement: ad blockers, network failure, or a
customer never returning from Stripe can prevent delivery. No server-side
Conversions API integration is installed.

The SDK retains its documented measurement-consent behavior. It defaults to
allowed unless a denial is stored; an existing consent manager can call
`window.oaiq?.("consent", false)` before initialization, then `true` after consent.
The integration does not override a stored denial. Publish appropriate tracking
disclosures and connect required consent choices before activating ads where needed.

Production smoke tests block both `bzrcdn.openai.com` and `bzr.openai.com` so
automated visits do not send ad activity. Unit tests run entirely offline:

```bash
node --test test/unit/openai-ads.test.cjs test/unit/next-server.test.cjs
```

To inspect delivery after deployment, open **Conversions → Data Source → Test**
for this Pixel in Ads Manager. Test events still count in normal analytics;
local/staging test transactions deliberately do not generate production Pixel events.
Campaign conversion configuration must select `order_created` to match this implementation.

## Test locally with a separate Pixel

Create a separate Web Pixel in Ads Manager and copy its ID. Test-labeled events
still count in analytics, so the production Pixel ID is rejected for local use.
Start the development server from the project root:

```bash
NEXT_PUBLIC_OPENAI_ADS_TEST_PIXEL_ID=YOUR_SEPARATE_TEST_PIXEL_ID npm run dev
```

Alternatively add that setting to `.env.local` and restart `npm run dev`. This
public ID is not a secret. The opt-in works only with `NODE_ENV=development` on
localhost, 127.0.0.1, or ::1. It never enables staging or a production build.

In Ads Manager, select **Test** on the separate Pixel, enter
`http://localhost:3000`, and start the test session. In the opened browser tab,
sign in and complete a Stripe test-mode checkout using the existing development
payment setup. Stripe's webhook must reach the development server so the order
and paid receipt are saved. Return to the confirmation page.

The SDK logs debug activity. The request to
`/api/ads/openai/purchase?orderId=...` should return 200 with the real test receipt's
amount, uppercase currency, hashed email, and an ID such as `dev_order_174`.
The browser should send a measurement request to `bzr.openai.com`, and the test
Pixel's Event Stream should receive `order_created`. Refresh the confirmation
page to confirm another event is not queued. Mock payments remain excluded.

Events may appear with a delay. Testing from the browser opened by Ads Manager
keeps the same-origin test session labeling; changing between localhost and
127.0.0.1 starts a different origin. Remove the env setting and restart the dev
server to disable local measurement. Offline unit tests verify our code but do
not establish that OpenAI received an event; the Event Stream provides that check.

References: [Measurement Pixel](https://developers.openai.com/ads/measurement-pixel),
[supported event amounts](https://developers.openai.com/ads/supported-events).
