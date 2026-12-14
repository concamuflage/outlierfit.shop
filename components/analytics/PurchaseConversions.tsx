"use client";

import { useEffect } from "react";
import { isOpenAIAdsEnabled, trackOpenAIAdsPurchase, type OpenAIAdsPurchase } from "@/lib/openai-ads";
import { isGoogleAdsEnabled, trackGoogleAdsPurchase } from "@/lib/google-ads";

/** Verifies order ownership/payment once for both ad platforms, e.g. a forged orderId URL cannot report a sale. */
export default function PurchaseConversions({ orderId }: { orderId: string | null }) {
  useEffect(() => {
    if ((!isOpenAIAdsEnabled() && !isGoogleAdsEnabled()) || !orderId || !/^[1-9]\d*$/.test(orderId)) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let attempts = 0;
    let tagAttempts = 0;

    /** Waits up to five seconds for the existing gtag queue; SDK download completion is not required. */
    function measureGooglePurchase(purchase: OpenAIAdsPurchase) {
      if (controller.signal.aborted) return;
      try {
        if (!trackGoogleAdsPurchase(purchase) && ++tagAttempts < 20) {
          timer = window.setTimeout(() => { measureGooglePurchase(purchase); }, 250);
        }
      } catch { /* A tracking failure never changes the completed order. */ }
    }

    /** Retries webhook/payment-linking races for up to 20 seconds without changing checkout UI. */
    async function measurePaidOrder() {
      try {
        // This existing private endpoint supplies the authoritative paid receipt for both platforms.
        const response = await fetch(`/api/ads/openai/purchase?orderId=${encodeURIComponent(orderId!)}`, {
          cache: "no-store", signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 202 && ++attempts < 10) {
          timer = window.setTimeout(() => { void measurePaidOrder(); }, 2000);
        } else if (response.status === 200) {
          const purchase = await response.json() as OpenAIAdsPurchase;
          if (controller.signal.aborted) return;
          // Keep the platforms independent: a blocked OpenAI Pixel must not suppress the Google conversion.
          try { trackOpenAIAdsPurchase(purchase); } catch { /* Continue to Google tracking. */ }
          measureGooglePurchase(purchase);
        }
      } catch { /* Ad blockers, network failures, and navigation never interrupt the purchase flow. */ }
    }
    void measurePaidOrder();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [orderId]);
  return null;
}
