import Stripe from "stripe";
import type { Page, Route } from "@playwright/test";
import { expect } from "@playwright/test";
import { assertTestStripeKey, requiredEnvValue } from "./testEnv";


/** Requires deliberate opt-in and a test-only key before a test can create or visit a Checkout Session. */
export function testStripe() {
  const key = assertTestStripeKey(requiredEnvValue("STRIPE_SECRET_KEY"));
  return new Stripe(key, { timeout: 20000, maxNetworkRetries: 0 });
}


/** Waits for the real checkout response, e.g. a referral coupon and hosted session may take longer than a UI assertion. */
export async function start(page: Page, stripe: Stripe, userId: number) {
  let captured: { status: number; sessionId?: string; error?: string } | { failure: string } | undefined;
  const pattern = "**/api/orders/checkout-session";
  /** Forwards once and fulfills before reporting completion so Chrome can follow the hosted Checkout URL. */
  const capture = async (route: Route) => {
    try {
      const response = await route.fetch({ maxRetries: 0, timeout: 45_000 });
      const body = await response.json().catch(() => null);
      await route.fulfill({ response });
      captured = { status: response.status(), sessionId: body?.sessionId, error: typeof body?.error === "string" ? body.error : undefined };
    } catch (error) {
      // Playwright transport errors can include the browser's session cookie in the logged headers.
      captured = { failure: error instanceof Error && error.name === "TimeoutError"
        ? "Checkout session POST exceeded its 45-second response timeout."
        : "Could not complete the checkout session POST." };
      await route.abort().catch(() => undefined);
    }
  };
  await page.route(pattern, capture);
  try {
    await page.getByRole("button", { name: "Pay with card", exact: true }).click();
    await expect.poll(() => Boolean(captured), {
      timeout: 60_000,
      message: "Pay with card did not produce a checkout session response.",
    }).toBe(true);
  } finally {
    await page.unroute(pattern, capture);
  }
  const body = captured!;
  if ("failure" in body) throw new Error(body.failure);
  // A completed HTTP 500 is a server failure, not a missing browser redirect that needs more waiting.
  expect(body.status, body.error || "Checkout session creation failed.").toBe(200);
  expect(body.sessionId).toMatch(/^cs_test_/);
  const session = await stripe.checkout.sessions.retrieve(body.sessionId!);
  expect(session.livemode).toBe(false);
  expect(session.client_reference_id).toBe(String(userId));
  await page.waitForURL(u => u.protocol === "https:" && ["checkout.stripe.com", "pay.stripe.com"].includes(u.hostname), { timeout: 60000 });
  return session;
}

