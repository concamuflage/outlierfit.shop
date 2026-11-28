import { referralUser, validReferralMutation } from "@/lib/server/referralAuth";
import { listReferralBonuses, updateReferralOrder } from "@/lib/server/referrals";

/** Lists paginated bonuses only for a verified development admin, e.g. ?page=2 returns the next 50. */
export async function GET(request: Request) {
  const user = await referralUser();
  if (!user?.isAdmin) return Response.json({ error: "Forbidden" }, { status: 403 });
  const raw = Number(new URL(request.url).searchParams.get("page") || 1);
  const page = Number.isSafeInteger(raw) && raw > 0 && raw <= 100000 ? raw : 1;
  return Response.json(await listReferralBonuses(null, page), { headers: { "Cache-Control": "no-store" } });
}

/** Audits admin delivery/return actions; this endpoint does not send cash or issue Stripe refunds. */
export async function POST(request: Request) {
  const user = await referralUser();
  if (!user?.isAdmin) return Response.json({ error: "Forbidden" }, { status: 403 });
  if (!validReferralMutation(request)) return Response.json({ error: "Invalid request origin or content type." }, { status: 403 });
  const body = await request.json().catch(() => null);
  try {
    await updateReferralOrder(user.id, Number(body?.orderId), String(body?.action || ""), body?.deliveredAt, typeof body?.note === "string" ? body.note : "");
    return Response.json({ saved: true });
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Unable to update order." }, { status: 400 }); }
}
