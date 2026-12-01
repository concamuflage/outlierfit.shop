import { notFound, redirect } from "next/navigation";
import { referralUser } from "@/lib/server/referralAuth";

/** Opens the first dashboard available to the account, e.g. /admin/orders for order admins. */
export default async function AdminPage() {
  const user = await referralUser();
  if (user?.canManageOrders) redirect("/admin/orders");
  if (user?.isAdmin) redirect("/admin/referrals");
  notFound();
}
