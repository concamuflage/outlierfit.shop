"use client";

import { useEffect } from "react";
import { useSession } from "next-auth/react";
import {
  hashOpenAIAdsEmail, initializeOpenAIAds, isOpenAIAdsEnabled, trackOpenAIAdsPurchase,
  type OpenAIAdsPurchase as Purchase,
} from "@/lib/openai-ads";

/** Initializes site-wide matching and follows login/logout, e.g. returning buyers need not re-enter email. */
export default function OpenAIAds() {
  const { data: session, status } = useSession();
  const email = session?.user?.email;

  useEffect(() => { initializeOpenAIAds(); }, []);
  useEffect(() => {
    if (!isOpenAIAdsEnabled() || status === "loading") return;
    let cancelled = false;
    if (email) {
      void hashOpenAIAdsEmail(email).then(hash => {
        if (!cancelled) initializeOpenAIAds(hash);
      }).catch(() => { /* Unavailable Web Crypto must not affect shopping. */ });
    } else {
      initializeOpenAIAds();
    }
    return () => { cancelled = true; };
  }, [email, status]);
  return null;
}

/** Reads owned payment facts before measuring, e.g. a forged success URL cannot create a paid conversion. */
export function OpenAIAdsPurchase({ orderId }: { orderId: string | null }) {
  useEffect(() => {
    if (!isOpenAIAdsEnabled() || !orderId || !/^[1-9]\d*$/.test(orderId)) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let attempts = 0;
    /** Retries webhook/payment-linking races for up to 20 seconds without changing checkout UI. */
    async function measurePaidOrder() {
      try {
        const response = await fetch(`/api/ads/openai/purchase?orderId=${encodeURIComponent(orderId!)}`, {
          cache: "no-store", signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 202 && ++attempts < 10) {
          timer = window.setTimeout(() => { void measurePaidOrder(); }, 2000);
        } else if (response.status === 200) {
          const purchase = await response.json() as Purchase;
          if (!controller.signal.aborted) trackOpenAIAdsPurchase(purchase);
        }
      } catch { /* Ad blockers, network failures, and navigation never interrupt the purchase flow. */ }
    }
    void measurePaidOrder();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [orderId]);
  return null;
}
