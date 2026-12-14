# Google Ads purchase conversions

The Google Ads purchase destination is `AW-18606070440/JstxCOWi88IdEKi1iKhF`.
This is public tracking configuration, not a credential. The integration reuses
the Google tag `G-SBD4K910T7` already loaded by the root layout. The Google Ads
destination must be connected to that tag in Google's settings; no second tag
loader is installed.

`PurchaseConversions` reads the existing private
`/api/ads/openai/purchase?orderId=174` endpoint once for both ad platforms. That
endpoint checks the signed-in order owner and a matching, paid Stripe receipt.
Google reporting runs only on `https://outlierfit.shop`, for live payments in
USD. Local, staging, mock, and Stripe test payments never generate live Google
Ads conversions, including when the separate local OpenAI test Pixel is enabled.

The example snippet's `value: 1.0`, `currency: 'CNY'`, and empty transaction ID are
replaced with saved payment facts. For a $38.94 payment on order 174:

```js
gtag('event', 'conversion', {
  send_to: 'AW-18606070440/JstxCOWi88IdEKi1iKhF',
  value: 38.94,
  currency: 'USD',
  transaction_id: '174',
});
```

Stripe/OpenAI amounts are integer cents; Google Ads' value is a dollar amount.
The payment amount already reflects applied discounts. A per-destination browser
marker prevents repeat confirmation visits from queuing the same conversion.
Google also receives the stable transaction ID for duplicate detection. A marker
means queued, not confirmed delivered. Browser blocking, failure to return from
Stripe, or network errors can prevent delivery.

No `new_customer` flag is sent because returning/new customer classification has
not been implemented. The existing Google tag's consent settings remain in effect.
If the Ads account reports in CNY, Google may convert the submitted USD value for
reporting; that does not change the currency charged to the customer.

After deployment, use Google Tag Assistant to inspect the purchase conversion
destination, USD value, and transaction ID on a qualifying paid order. Offline
unit tests verify event construction and deduplication without sending events.

References:
[transaction-specific values](https://support.google.com/google-ads/answer/6095947),
[transaction ID deduplication](https://support.google.com/google-ads/answer/6386790),
[conversion currencies](https://support.google.com/google-ads/answer/13064032).
