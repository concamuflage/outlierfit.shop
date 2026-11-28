import { NextResponse } from "next/server";
import { normalizeReferralCode, validReferralCode, REFERRAL_COOKIE } from "@/lib/referrals";
import pool from "@/backend/database/pool";

/** Captures a valid link for 30 days, e.g. /r/OF0123456789ABCDEF0123, then opens the catalog for normal signup. */
export async function GET(request: Request, context: { params: Promise<{ code: string }> }) {
  const code = normalizeReferralCode((await context.params).code);
  if (!validReferralCode(code)) return new Response("Referral link not found.", { status: 404 });
  const owner = await pool.query("SELECT c.user_id FROM referral_codes c JOIN users u ON u.id=c.user_id WHERE c.code=$1 AND u.email_verified=true", [code]);
  if (!owner.rows.length) return new Response("Referral link not found.", { status: 404 });
  const response = NextResponse.redirect(new URL("/products", request.url));
  response.headers.set("Cache-Control", "no-store");
  response.cookies.set(REFERRAL_COOKIE, code, { httpOnly: true, sameSite: "lax", secure: new URL(request.url).protocol === "https:", maxAge: 30 * 86400, path: "/" });
  return response;
}
