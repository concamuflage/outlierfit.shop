import { randomBytes, randomUUID } from "node:crypto";
import type Stripe from "stripe";
import pool from "@/backend/database/pool";
import { normalizeReferralCode, validReferralCode, referralAmounts, type ReferralBonusStatus } from "@/lib/referrals";

type ReferralQueryClient = { query: typeof pool.query };

// Eligibility is deliberately based on actual delivery, not payment or shipment creation.
const bonusStatusSql = `CASE
  WHEN o.payment_status <> 'paid' OR o.referral_disqualified OR o.shipment_status IN ('returned on the way', 'return received') THEN 'cancelled'
  WHEN o.delivered_at IS NULL THEN 'awaiting_delivery'
  WHEN o.delivered_at + interval '30 days' > now() THEN 'pending'
  ELSE 'available' END`;

export type ReferralReservation = {
  id: string; discountCents: number; creditCents: number; totalDiscountCents: number;
};

/** Checks the referral admin allowlist, e.g. ADMIN_EMAILS=admin@example.com grants referral access on staging. */
export function isReferralAdmin(email: string | null | undefined) {
  const local = process.env.NODE_ENV === "development" || process.env.APP_ENV === "development";
  // Staging and production run the same build. Select the staging list by the server's configured origin.
  const staging = process.env.APP_URL?.replace(/\/$/, "") === "https://staging.outlierfit.shop";
  const allowlist = staging ? process.env.ADMIN_EMAILS : local ? process.env.DEV_ADMIN_EMAILS : undefined;
  return Boolean(email && allowlist?.split(",").some(entry => entry.trim().toLowerCase() === email.toLowerCase()));
}

/** Locks a user's financial operations, e.g. parallel checkouts cannot spend the same $5 credit twice. */
export async function lockReferralUser(client: ReferralQueryClient, userId: number) {
  await client.query("SELECT pg_advisory_xact_lock(71028, $1::integer)", [userId]);
}

/** Computes earned less spent and held credit; refunded purchases restore their redeemed credit, not their referral reward. */
export async function referralBalance(userId: number, db: ReferralQueryClient = pool) {
  const result = await db.query(`
    SELECT
      COALESCE((SELECT sum(r.amount_cents) FROM referral_rewards r JOIN orders o ON o.id=r.order_id
        WHERE r.referrer_id=$1 AND (${bonusStatusSql})='available'),0)::integer AS earned,
      COALESCE((SELECT sum(c.credit_cents) FROM referral_checkouts c JOIN orders o ON o.id=c.order_id
        WHERE c.user_id=$1 AND c.state='consumed' AND o.payment_status <> 'refunded'),0)::integer AS spent,
      COALESCE((SELECT sum(credit_cents) FROM referral_checkouts WHERE user_id=$1 AND state='reserved'),0)::integer AS held
  `, [userId]);
  const row = result.rows[0];
  return { balanceCents: Math.max(0, Number(row.earned) - Number(row.spent) - Number(row.held)), reservedCents: Number(row.held),
    recoverableCents: Math.max(0, Number(row.earned) - Number(row.spent)) };
}

/** Lists bonuses with time-derived status. Admin filters such as email "@example.com" and status "pending" apply before pagination. */
export async function listReferralBonuses(
  userId: number | null,
  page = 1,
  filters: { referrer?: string; status?: ReferralBonusStatus } = {},
) {
  const admin = userId == null;
  const params = [userId, (page - 1) * 50, ...(admin ? [filters.referrer || null, filters.status ?? null] : [])];
  const result = await pool.query(`SELECT r.id, r.order_id AS "orderId", r.amount_cents AS "amountCents",
    (${bonusStatusSql}) AS status, o.delivered_at AS "deliveredAt",
    o.delivered_at + interval '30 days' AS "availableAt", r.created_at AS "createdAt",
    o.shipment_status AS "shipmentStatus", o.payment_status AS "paymentStatus"
    ${admin ? ', owner.email AS "referrerEmail", buyer.email AS "refereeEmail"' : ''}
    FROM referral_rewards r JOIN orders o ON o.id=r.order_id
    ${admin ? 'LEFT JOIN users owner ON owner.id=r.referrer_id LEFT JOIN users buyer ON buyer.id=r.referee_id' : ''}
    WHERE ($1::integer IS NULL OR r.referrer_id=$1)
    ${admin ? `AND ($3::text IS NULL OR strpos(lower(owner.email), lower($3::text)) > 0)
      AND ($4::text IS NULL OR (${bonusStatusSql})=$4)` : ''}
    ORDER BY r.created_at DESC, r.id DESC LIMIT 51 OFFSET $2`, params);
  return { bonuses: result.rows.slice(0, 50), page, hasMore: result.rows.length > 50 };
}

/** Gives each verified ordinary user one permanent code; no affiliate role or separate signup exists. */
export async function getReferralProfile(userId: number, origin: string, page = 1) {
  await pool.query("INSERT INTO referral_codes(user_id,code) VALUES($1,$2) ON CONFLICT(user_id) DO NOTHING", [userId, `OF${randomBytes(10).toString("hex").toUpperCase()}`]);
  const code = (await pool.query("SELECT code FROM referral_codes WHERE user_id=$1", [userId])).rows[0].code as string;
  return { code, link: `${origin}/r/${code}`, ...await referralBalance(userId), ...await listReferralBonuses(userId, page) };
}

/** Resolves first-paid-order eligibility from server data, rejecting self-referrals even if browser input is tampered. */
async function referralOwner(db: ReferralQueryClient, userId: number, rawCode: string) {
  const code = normalizeReferralCode(rawCode);
  if (!code) return null;
  if (!validReferralCode(code)) throw new Error("Invalid referral code.");
  const result = await db.query(`SELECT c.user_id FROM referral_codes c JOIN users u ON u.id=c.user_id
    WHERE c.code=$1 AND u.email_verified=true`, [code]);
  const owner = Number(result.rows[0]?.user_id);
  if (!owner) throw new Error("Invalid referral code.");
  if (owner === userId) throw new Error("You cannot use your own referral code.");
  const orders = await db.query("SELECT id FROM orders WHERE user_id=$1 AND paid_at IS NOT NULL LIMIT 1", [userId]);
  if (orders.rows.length) throw new Error("Referral discounts are available on your first paid order only.");
  return owner;
}

/** Quotes benefits without reserving money, e.g. a $34.99 shirt plus shipping becomes $38.94 with a referral. */
export async function quoteReferral(userId: number, rawCode: string, useCredit: boolean, subtotalCents: number) {
  const owner = await referralOwner(pool, userId, rawCode);
  const balance = await referralBalance(userId);
  // An abandoned owned Checkout is expired before the next reservation; preview the credit that will be released.
  return { subtotalCents, ...referralAmounts(subtotalCents, owner != null, balance.recoverableCents, useCredit), ...balance };
}

/** Expires prior owned benefit sessions before releasing holds; a paid session can never silently lose its reservation. */
export async function releasePreviousReferralCheckout(userId: number, stripe: Stripe) {
  const previous = await pool.query("SELECT id,stripe_session_id FROM referral_checkouts WHERE user_id=$1 AND state='reserved'", [userId]);
  for (const row of previous.rows) {
    if (!row.stripe_session_id) throw new Error("A referral checkout is being prepared. Please try again shortly.");
    const session = await stripe.checkout.sessions.retrieve(row.stripe_session_id);
    if (session.status === "complete") throw new Error("Your previous payment is still being confirmed. Please check your orders.");
    if (session.status === "open") await stripe.checkout.sessions.expire(session.id);
    if (session.status !== "open" && session.status !== "expired") throw new Error("Unable to release the previous checkout safely.");
    await pool.query("UPDATE referral_checkouts SET state='released' WHERE id=$1 AND state='reserved'", [row.id]);
  }
}

/** Reserves first-order discount and store credit under a user lock; the server calculates all cents. */
export async function reserveReferral(userId: number, rawCode: string, useCredit: boolean, subtotalCents: number): Promise<ReferralReservation | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockReferralUser(client, userId);
    const existing = await client.query("SELECT id FROM referral_checkouts WHERE user_id=$1 AND state='reserved'", [userId]);
    if (existing.rows.length) throw new Error("A referral checkout is already in progress. Please try again shortly.");
    const owner = await referralOwner(client, userId, rawCode);
    const balance = await referralBalance(userId, client);
    const amounts = referralAmounts(subtotalCents, owner != null, balance.balanceCents, useCredit);
    if (!amounts.totalDiscountCents) { await client.query("COMMIT"); return null; }
    const id = randomUUID();
    await client.query(`INSERT INTO referral_checkouts(id,user_id,referrer_id,code,discount_cents,credit_cents)
      VALUES($1,$2,$3,$4,$5,$6)`, [id, userId, owner, owner == null ? null : normalizeReferralCode(rawCode), amounts.discountCents, amounts.creditCents]);
    await client.query("COMMIT");
    return { id, ...amounts };
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}

/** Attaches the real cs_test_/cs_live_ ID after Stripe creates it; no browser-supplied IDs are trusted. */
export async function attachReferralSession(reservationId: string, sessionId: string) {
  await pool.query("UPDATE referral_checkouts SET stripe_session_id=$2 WHERE id=$1 AND state='reserved'", [reservationId, sessionId]);
}

/** Releases only an unconsumed hold after creation fails or Stripe confirms expiration. */
export async function releaseReferralReservation(id: string) {
  await pool.query("UPDATE referral_checkouts SET state='released' WHERE id=$1 AND state='reserved'", [id]);
}

/** Releases a signed expiration/terminal asynchronous failure's hold; duplicate events cannot change consumed credit. */
export async function releaseExpiredReferralSession(sessionId: string) {
  await pool.query("UPDATE referral_checkouts SET state='released' WHERE stripe_session_id=$1 AND state='reserved'", [sessionId]);
}

/** Applies previously recorded refunds after payment linking, covering refund-before-checkout webhook ordering. */
export async function syncReferralRefunds(paymentIntentId: string) {
  await pool.query(`UPDATE orders o SET referral_disqualified=true,
    payment_status=CASE WHEN r.fully_refunded THEN 'refunded' ELSE o.payment_status END, updated_at=now()
    FROM payments p JOIN referral_payment_reversals r ON r.stripe_payment_intent_id=p.stripe_payment_intent_id
    WHERE p.order_id=o.id AND p.stripe_payment_intent_id=$1`, [paymentIntentId]);
}

/** Records any successful partial/full refund once; a $1 partial refund already disqualifies its $5 referral reward. */
export async function recordReferralRefund(paymentIntentId: string, fullyRefunded: boolean) {
  await pool.query(`INSERT INTO referral_payment_reversals(stripe_payment_intent_id,fully_refunded) VALUES($1,$2)
    ON CONFLICT(stripe_payment_intent_id) DO UPDATE SET fully_refunded=referral_payment_reversals.fully_refunded OR EXCLUDED.fully_refunded,updated_at=now()`, [paymentIntentId, fullyRefunded]);
  await syncReferralRefunds(paymentIntentId);
}

/** Consumes an owned hold and creates exactly one $5 reward within the paid-order transaction. */
export async function consumeReferral(client: ReferralQueryClient, userId: number, sessionId: string, orderId: number, reservationId?: string) {
  if (!reservationId) return;
  await lockReferralUser(client, userId);
  const result = await client.query("SELECT * FROM referral_checkouts WHERE id=$1 AND user_id=$2 AND stripe_session_id=$3 FOR UPDATE", [reservationId, userId, sessionId]);
  const hold = result.rows[0];
  if (!hold || hold.state !== "reserved") throw new Error("Referral credit reservation is unavailable. Paid order requires review.");
  if (hold.discount_cents > 0) {
    const first = await client.query("SELECT id FROM orders WHERE user_id=$1 AND paid_at IS NOT NULL AND id<>$2 LIMIT 1", [userId, orderId]);
    if (first.rows.length) throw new Error("Referral is no longer eligible. Paid order requires review.");
    await client.query("INSERT INTO referral_rewards(order_id,referrer_id,referee_id) VALUES($1,$2,$3)", [orderId, hold.referrer_id, userId]);
  }
  await client.query("UPDATE referral_checkouts SET state='consumed',order_id=$2 WHERE id=$1", [reservationId, orderId]);
}

/** Records audited delivery/return changes; delivery must be between payment time and now, never the order date by default. */
export async function updateReferralOrder(adminId: number, orderId: number, action: string, deliveredAt: unknown, note: string) {
  if (!Number.isSafeInteger(orderId) || orderId <= 0 || !note.trim() || note.length > 500) throw new Error("An order and a reason of 1-500 characters are required.");
  const states: Record<string, string> = { delivered: "received by customer", return_started: "returned on the way", return_received: "return received", return_cancelled: "received by customer" };
  if (!Object.hasOwn(states, action)) throw new Error("Unsupported referral order action.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(`SELECT o.* FROM orders o JOIN referral_rewards r ON r.order_id=o.id WHERE o.id=$1 FOR UPDATE OF o`, [orderId]);
    const order = result.rows[0];
    if (!order) throw new Error("Referred order not found.");
    if (order.payment_status !== "paid") throw new Error("Only paid orders can be updated here.");
    if (action === "delivered" && order.shipment_status.startsWith("return")) throw new Error("Resolve the return before recording delivery.");
    if (action === "return_cancelled" && order.shipment_status !== "returned on the way") throw new Error("Only an open return can be cancelled.");
    const delivery = action === "delivered" ? new Date(String(deliveredAt)) : null;
    if (delivery && (!Number.isFinite(delivery.getTime()) || delivery > new Date() || delivery < new Date(order.paid_at))) throw new Error("Delivery must be between payment time and now.");
    await client.query("UPDATE orders SET shipment_status=$2,delivered_at=COALESCE($3,delivered_at),updated_at=now() WHERE id=$1", [orderId, states[action], delivery]);
    await client.query("INSERT INTO referral_admin_events(order_id,admin_user_id,action,note) VALUES($1,$2,$3,$4)", [orderId, adminId, action, note.trim()]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
