import { cookies } from "next/headers";
import { referralUser, validReferralMutation } from "@/lib/server/referralAuth";
import { getReferralProfile, quoteReferral } from "@/lib/server/referrals";
import { REFERRAL_COOKIE } from "@/lib/referrals";

/** Returns the current user's referral details and admin links, e.g. balanceCents: 500 means $5. */
export async function GET(request: Request) {
  const user = await referralUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const origin = process.env.APP_URL || new URL(request.url).origin;
  const raw = Number(new URL(request.url).searchParams.get("page") || 1);
  const page = Number.isSafeInteger(raw) && raw > 0 && raw <= 100000 ? raw : 1;
  return Response.json({ ...await getReferralProfile(user.id, new URL(origin).origin, page), isAdmin: user.isAdmin,
    canManageOrders: user.canManageOrders,
    capturedCode: (await cookies()).get(REFERRAL_COOKIE)?.value || "" }, { headers: { "Cache-Control": "no-store" } });
}

/** Quotes a code and available credit without a Stripe call; prices come from the authenticated saved cart. */
export async function POST(request: Request) {
  const user = await referralUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!validReferralMutation(request)) return Response.json({ error: "Invalid request origin or content type." }, { status: 403 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body.referralCode !== "string" || typeof body.useCredit !== "boolean") return Response.json({ error: "Provide a referral code and credit selection." }, { status: 400 });
  try {
    // The quote never accepts a subtotal from the browser, including a forged negative/discounted price.
    const { default: pool } = await import("@/backend/database/pool");
    const result = await pool.query(`SELECT COALESCE(sum(ci.quantity*pv.price_usd*100),0)::integer AS cents
      FROM carts c JOIN cart_items ci ON ci.cart_id=c.id JOIN product_variants pv ON pv.id=ci.variant_id WHERE c.user_id=$1`, [user.id]);
    return Response.json(await quoteReferral(user.id, body.referralCode, body.useCredit, Number(result.rows[0].cents)));
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Unable to quote referral." }, { status: 400 }); }
}
