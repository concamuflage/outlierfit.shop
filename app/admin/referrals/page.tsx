import { notFound } from "next/navigation";
import Link from "next/link";
import { referralUser } from "@/lib/server/referralAuth";
import AdminReferralPanel from "@/components/referrals/AdminReferralPanel";

/** Serves referral administration and links to all orders when the admin can manage shipments. */
export default async function ReferralAdminPage() {
  const user = await referralUser();
  if (!user?.isAdmin) notFound();
  return (
    <main className="mx-auto max-w-6xl px-4 py-10">
      {user.canManageOrders ? <Link href="/admin/orders" className="mb-4 inline-block text-sm font-medium underline underline-offset-4">Manage orders</Link> : null}
      <AdminReferralPanel />
    </main>
  );
}
