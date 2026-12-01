import { createHash } from "node:crypto";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import pool from "@/backend/database/pool";
import { openAIAdsConfig } from "@/lib/openai-ads-config";

const headers = { "Cache-Control": "private, no-store" };

/** Returns owned paid receipts; explicit localhost testing permits cs_test_ payments and dev_order_174 IDs. */
export async function GET(request: Request) {
  const session = await getServerSession(authOptions);
  const userId = Number(session?.user?.id);
  if (!Number.isSafeInteger(userId) || userId <= 0) return Response.json({ error: "Unauthorized" }, { status: 401, headers });
  const rawId = new URL(request.url).searchParams.get("orderId") ?? "";
  const orderId = Number(rawId);
  if (!/^[1-9]\d*$/.test(rawId) || !Number.isSafeInteger(orderId)) {
    return Response.json({ error: "Invalid order id." }, { status: 400, headers });
  }
  try {
    const { rows } = await pool.query(`
      SELECT o.id, o.payment_status, o.payment_provider, o.payment_reference,
        p.amount, p.currency, u.email
      FROM orders o
      JOIN users u ON u.id = o.user_id
      LEFT JOIN LATERAL (
        SELECT amount, currency FROM payments
        WHERE order_id = o.id AND status = 'paid'
          AND stripe_checkout_session_id = o.payment_reference
        ORDER BY paid_at DESC NULLS LAST, created_at DESC LIMIT 1
      ) p ON TRUE
      WHERE o.id = $1 AND o.user_id = $2
      LIMIT 1`, [orderId, userId]);
    const order = rows[0];
    if (!order) return Response.json({ error: "Order not found." }, { status: 404, headers });
    const testMode = openAIAdsConfig(new URL(request.url).origin, process.env.NODE_ENV,
      process.env.NEXT_PUBLIC_OPENAI_ADS_TEST_PIXEL_ID)?.testMode === true;
    // Development accepts only test payments; production accepts only live payments. Mock orders stay excluded.
    const sessionPrefix = testMode ? "cs_test_" : "cs_live_";
    if (order.payment_provider !== "stripe" || !String(order.payment_reference).startsWith(sessionPrefix)) {
      return new Response(null, { status: 204, headers });
    }
    if (order.payment_status !== "paid" || order.amount == null) {
      return Response.json({ status: "pending" }, { status: 202, headers });
    }
    const amount = Number(order.amount);
    const currency = String(order.currency).toUpperCase();
    const email = String(order.email ?? "").trim().toLowerCase();
    if (!Number.isSafeInteger(amount) || amount < 0 || !/^[A-Z]{3}$/.test(currency) || !email) {
      return new Response(null, { status: 204, headers });
    }
    return Response.json({
      eventId: `${testMode ? "dev_" : ""}order_${orderId}`, amount, currency,
      emailSha256: createHash("sha256").update(email, "utf8").digest("hex"),
    }, { headers });
  } catch {
    return Response.json({ error: "Unable to load purchase measurement." }, { status: 503, headers });
  }
}
