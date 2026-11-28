import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { cookies } from "next/headers";
import { authOptions } from "@/lib/auth";
import { getStripeServerClient } from "@/lib/server/stripe";
import {
  assertStripeCheckoutSessionRateLimit,
  buildAuthoritativeCheckoutOrderPayload,
  saveStripeCheckoutSession,
  type CheckoutOrderPayload,
} from "@/lib/server/orderPayments";
import { REFERRAL_COOKIE, normalizeReferralCode } from "@/lib/referrals";
import { reserveReferral, releasePreviousReferralCheckout, releaseReferralReservation, attachReferralSession, type ReferralReservation } from "@/lib/server/referrals";

type CheckoutSessionRequestItem = {
  cartItemId: string;
  quantity: number;
  unitPriceUsd: number;
  name?: string;
  color?: string | null;
  size?: string | null;
};

type CheckoutSessionRequestPayload = CheckoutOrderPayload & {
  items: CheckoutSessionRequestItem[];
};

type CheckoutSessionSelectionPayload = {
  shippingAddressId?: unknown;
  billingAddressId?: unknown;
  referralCode?: unknown;
  useReferralCredit?: unknown;
};

function shouldShareCustomerEmailWithStripe() {
  return process.env.NODE_ENV === "production";
}

function getAppOrigin(request: Request) {
  const configuredOrigin = process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL;
  if (!configuredOrigin?.trim() && process.env.NODE_ENV === "production") {
    throw new Error("Missing APP_URL for Stripe checkout redirects.");
  }
  const origin = configuredOrigin?.trim() || new URL(request.url).origin;
  const parsedOrigin = new URL(origin);
  if (parsedOrigin.protocol !== "https:" && parsedOrigin.hostname !== "localhost") {
    throw new Error("APP_URL must use HTTPS outside localhost.");
  }
  return parsedOrigin.origin;
}

function readSelectionId(value: unknown) {
  const selectedId = Number(value);
  return Number.isInteger(selectedId) && selectedId > 0 ? selectedId : null;
}

/** Reserves server-calculated referral/credit discounts, e.g. $43.94 gross becomes $38.94, before hosted checkout. */
export async function POST(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const payload = (await request.json().catch(() => null)) as CheckoutSessionSelectionPayload | null;

  const userId = Number(session.user.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let reservation: ReferralReservation | null = null;
  let stripeCreateAttempted = false;
  let createdSessionId: string | null = null;
  try {
    const stripe = getStripeServerClient();
    await assertStripeCheckoutSessionRateLimit(userId);
    const checkoutPayload = (await buildAuthoritativeCheckoutOrderPayload({
      userId,
      shippingAddressId: readSelectionId(payload?.shippingAddressId),
      billingAddressId: readSelectionId(payload?.billingAddressId),
    })) as CheckoutSessionRequestPayload;
    const code = typeof payload?.referralCode === "string" ? payload.referralCode : (await cookies()).get(REFERRAL_COOKIE)?.value || "";
    await releasePreviousReferralCheckout(userId, stripe);
    reservation = await reserveReferral(userId, normalizeReferralCode(code), payload?.useReferralCredit === true, Math.round(checkoutPayload.subtotalUsd * 100));
    if (reservation) {
      checkoutPayload.referralReservationId = reservation.id;
      checkoutPayload.referralDiscountCents = reservation.discountCents;
      checkoutPayload.referralCreditCents = reservation.creditCents;
      checkoutPayload.totalUsd = Math.round((checkoutPayload.totalUsd * 100 - reservation.totalDiscountCents)) / 100;
    }
    const origin = getAppOrigin(request);
    const customerEmail = shouldShareCustomerEmailWithStripe() ? session.user.email ?? undefined : undefined;
    const lineItems = checkoutPayload.items.map((item) => {
      const checkoutItem = item as CheckoutSessionRequestItem;
      const descriptor = [checkoutItem.color, checkoutItem.size].filter(Boolean).join(" / ");
      return {
        quantity: Number(checkoutItem.quantity),
        price_data: {
          currency: "usd",
          unit_amount: Math.round(Number(checkoutItem.unitPriceUsd) * 100),
          product_data: {
            name: checkoutItem.name?.trim() || `Item ${checkoutItem.cartItemId}`,
            ...(descriptor ? { description: descriptor } : {}),
          },
        },
      };
    });

    if (Number(checkoutPayload.shippingUsd) > 0) {
      lineItems.push({
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: Math.round(Number(checkoutPayload.shippingUsd) * 100),
          product_data: {
            name: "Shipping",
          },
        },
      });
    }

    const coupon = reservation ? await stripe.coupons.create({
      amount_off: reservation.totalDiscountCents, currency: "usd", duration: "once",
      name: "OutlierFit referral / store credit", max_redemptions: 1,
    }, { idempotencyKey: `referral-coupon:${reservation.id}` }) : null;
    stripeCreateAttempted = true;
    const checkoutSession = await stripe.checkout.sessions.create({
      mode: "payment",
      ...(coupon ? { discounts: [{ coupon: coupon.id }] } : { allow_promotion_codes: true }),
      client_reference_id: String(userId),
      customer_email: customerEmail,
      success_url: `${origin}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/cart?checkout=1`,
      line_items: lineItems,
      metadata: {
        userId: String(userId),
      },
      ...(reservation ? { expires_at: Math.floor(Date.now() / 1000) + 35 * 60 } : {}),
    }, reservation ? { idempotencyKey: `referral-session:${reservation.id}` } : undefined);
    createdSessionId = checkoutSession.id;
    if (reservation) await attachReferralSession(reservation.id, checkoutSession.id);

    if (typeof checkoutSession.payment_intent === "string" && checkoutSession.payment_intent) {
      await stripe.paymentIntents.update(checkoutSession.payment_intent, {
        metadata: {
          userId: String(userId),
          checkout_session_id: checkoutSession.id,
        },
      });
    }

    await saveStripeCheckoutSession(userId, checkoutSession.id, checkoutPayload);

    return NextResponse.json({
      sessionId: checkoutSession.id,
      url: checkoutSession.url,
    });
  } catch (error) {
    // Unknown Stripe timeouts retain the hold: releasing a possibly paid session would permit credit double-spending.
    if (reservation) {
      try {
        if (!stripeCreateAttempted) await releaseReferralReservation(reservation.id);
        else if (createdSessionId) {
          const stripe = getStripeServerClient();
          const failed = await stripe.checkout.sessions.retrieve(createdSessionId);
          if (failed.status === "open") await stripe.checkout.sessions.expire(createdSessionId);
          if (failed.status === "open" || failed.status === "expired") await releaseReferralReservation(reservation.id);
        }
      } catch (cleanupError) { console.error("referral checkout hold retained for reconciliation:", cleanupError); }
    }
    console.error("stripe checkout session create error:", error);
    const message = error instanceof Error ? error.message : "Unable to start Stripe checkout.";
    const status =
      message.includes("Too many Stripe checkout attempts") ? 429 :
      message.includes("cart is empty") ||
      message.includes("referral") || message.includes("Referral") || message.includes("first paid order") ||
      message.includes("Select shipping") ||
      message.includes("billing addresses") ? 400 :
      message.includes("do not belong") ? 403 :
      500;
    return NextResponse.json({ error: message }, { status });
  }
}
