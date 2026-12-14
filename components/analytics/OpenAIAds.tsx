"use client";

import { useEffect } from "react";
import { useSession } from "next-auth/react";
import {
  hashOpenAIAdsEmail, initializeOpenAIAds, isOpenAIAdsEnabled,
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

