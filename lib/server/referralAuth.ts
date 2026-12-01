import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import pool from "@/backend/database/pool";
import { isReferralAdmin } from "@/lib/server/referrals";
import { isStoreAdmin } from "@/lib/server/storeAdmin";
import { getServerEnv } from "@/backend/env";

/** Resolves verified admin permissions, e.g. ADMIN_EMAILS=shipping@example.com grants fulfillment access. */
export async function referralUser() {
  const session = await getServerSession(authOptions);
  const id = Number(session?.user?.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const result = await pool.query("SELECT id,email,deleted_at FROM users WHERE id=$1 AND email_verified=true", [id]);
  const user = result.rows[0];
  if (!user) return null;

  const email = String(user.email);
  const isAdmin = isReferralAdmin(email);
  const canManageOrders = !user.deleted_at && isStoreAdmin(email);
  return { id, email, isAdmin, canManageOrders };
}

/** Accepts shop JSON behind a proxy, e.g. staging.outlierfit.shop can reach an internal localhost:3002 URL. */
export function validReferralMutation(request: Request) {
  const origin = request.headers.get("origin");
  // APP_URL is server configuration; forwarded headers cannot add a trusted browser origin.
  const appUrl = getServerEnv("APP_URL");
  const configuredOrigin = appUrl && URL.canParse(appUrl) ? new URL(appUrl).origin : null;
  return request.headers.get("sec-fetch-site") !== "cross-site"
    && (!origin || origin === configuredOrigin || origin === new URL(request.url).origin)
    && Boolean(request.headers.get("content-type")?.includes("application/json"));
}
