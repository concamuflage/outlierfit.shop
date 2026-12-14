export const GOOGLE_ADS_PURCHASE_DESTINATION = "AW-18606070440/JstxCOWi88IdEKi1iKhF";

type GooglePurchase = { eventId: string; amount: number; currency: string };

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

const queuedPurchases = new Set<string>();

/** Enables live Google Ads conversions only on the storefront, e.g. localhost and staging never report sales. */
export function isGoogleAdsEnabled() {
  return typeof window !== "undefined" && window.location.origin === "https://outlierfit.shop";
}

/** Sends verified USD receipts once, e.g. 3894 Stripe cents become value: 38.94 and order_174 becomes ID "174". */
export function trackGoogleAdsPurchase(purchase: GooglePurchase): boolean {
  if (!isGoogleAdsEnabled() || !/^order_[1-9]\d*$/.test(purchase.eventId)
    || !Number.isSafeInteger(purchase.amount) || purchase.amount < 0 || purchase.currency !== "USD") return true;
  const transactionId = purchase.eventId.slice("order_".length);
  const key = `google-ads:${GOOGLE_ADS_PURCHASE_DESTINATION}:${transactionId}`;
  if (queuedPurchases.has(key)) return true;
  try { if (window.localStorage.getItem(key)) return true; } catch { /* Storage may be restricted. */ }
  // Reuse the existing Google tag; return false only while its inline initialization has not run.
  if (typeof window.gtag !== "function") return false;
  window.gtag("event", "conversion", {
    send_to: GOOGLE_ADS_PURCHASE_DESTINATION,
    value: purchase.amount / 100,
    currency: purchase.currency,
    transaction_id: transactionId,
  });
  queuedPurchases.add(key);
  try { window.localStorage.setItem(key, "queued"); } catch { /* In-memory deduplication still works. */ }
  return true;
}
