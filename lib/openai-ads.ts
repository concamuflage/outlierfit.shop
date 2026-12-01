import { openAIAdsConfig } from "@/lib/openai-ads-config";
export { OPENAI_ADS_PIXEL_ID } from "@/lib/openai-ads-config";

type PixelQueue = ((...args: unknown[]) => void) & { q?: unknown[][] };

declare global {
  interface Window {
    oaiq?: PixelQueue;
  }
}

export type OpenAIAdsPurchase = {
  eventId: string;
  amount: number;
  currency: string;
  emailSha256: string;
};

const queuedPurchases = new Set<string>();

/** Resolves browser configuration; e.g. a separate test ID opts localhost into development measurement. */
function browserConfig() {
  return typeof window === "undefined" ? null : openAIAdsConfig(
    window.location.origin, process.env.NODE_ENV, process.env.NEXT_PUBLIC_OPENAI_ADS_TEST_PIXEL_ID,
  );
}

/** Enables production or explicitly configured local testing; e.g. staging stays disabled. */
export function isOpenAIAdsEnabled() {
  return Boolean(browserConfig());
}

/** Hashes normalized email as UTF-8 SHA-256, e.g. " Buyer@Example.com " hashes as "buyer@example.com". */
export async function hashOpenAIAdsEmail(email: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email.trim().toLowerCase()));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Creates the SDK's command queue once; calls made before the async download are preserved. */
function pixelQueue() {
  if (!isOpenAIAdsEnabled()) return null;
  if (!window.oaiq) {
    /** Queues SDK commands, e.g. ["init", { pixelId: "..." }] before the SDK finishes loading. */
    const queue: PixelQueue = (...args) => { queue.q!.push(args); };
    queue.q = [];
    window.oaiq = queue;
    const script = document.createElement("script");
    script.async = true;
    script.src = "https://bzrcdn.openai.com/sdk/oaiq.min.js";
    document.head.appendChild(script);
  }
  return window.oaiq;
}

/** Updates matching identity without raw email; local test configuration enables SDK debug logging. */
export function initializeOpenAIAds(emailSha256?: string) {
  const config = browserConfig();
  if (!config) return;
  pixelQueue()?.("init", {
    pixelId: config.pixelId,
    debug: config.debug,
    user: emailSha256 ? { email_sha256: emailSha256 } : {},
  });
}

/** Queues confirmed purchases once per Pixel, e.g. dev_order_174 is isolated from production order_174. */
export function trackOpenAIAdsPurchase(purchase: OpenAIAdsPurchase) {
  const config = browserConfig();
  const eventPattern = config?.testMode ? /^dev_order_[1-9]\d*$/ : /^order_[1-9]\d*$/;
  if (!config || !eventPattern.test(purchase.eventId)
    || !Number.isSafeInteger(purchase.amount) || purchase.amount < 0
    || !/^[A-Z]{3}$/.test(purchase.currency) || !/^[a-f0-9]{64}$/.test(purchase.emailSha256)) return;
  const key = `openai-ads:${config.pixelId}:${purchase.eventId}`;
  if (queuedPurchases.has(key)) return;
  try {
    if (window.localStorage.getItem(key)) return;
  } catch { /* Storage restrictions must not prevent checkout or measurement. */ }

  initializeOpenAIAds(purchase.emailSha256);
  window.oaiq!("measure", "order_created", {
    type: "contents", amount: purchase.amount, currency: purchase.currency,
  }, { event_id: purchase.eventId });
  // Store only an event ID, never email or its hash. The SDK also receives a stable deduplication ID.
  queuedPurchases.add(key);
  try { window.localStorage.setItem(key, "queued"); } catch { /* In-memory deduplication still works. */ }
}
