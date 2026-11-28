import { notFound } from "next/navigation";
import { referralUser } from "@/lib/server/referralAuth";
import AdminReferralPanel from "@/components/referrals/AdminReferralPanel";

/** Serves /admin/referrals only to a verified allowlisted local admin; other accounts receive a 404. */
export default async function ReferralAdminPage() {
  const user = await referralUser();
  if (!user?.isAdmin) notFound();
  return <main className="mx-auto max-w-6xl px-4 py-10"><AdminReferralPanel /></main>;
}
