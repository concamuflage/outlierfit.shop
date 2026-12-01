"use client";

import Link from "next/link";
import { useEffect, useId, useState, type KeyboardEvent, type MouseEvent } from "react";

type ReferralBonus = {
  id: number;
  orderId: number;
  amountCents: number;
  status: "awaiting_delivery" | "pending" | "available" | "cancelled";
  deliveredAt: string | null;
  availableAt: string | null;
  createdAt: string;
};

type ReferralData = {
  code: string;
  link: string;
  balanceCents: number;
  reservedCents: number;
  isAdmin: boolean;
  canManageOrders: boolean;
  bonuses: ReferralBonus[];
  page: number;
  hasMore: boolean;
};

const statusLabels: Record<ReferralBonus["status"], string> = {
  awaiting_delivery: "Awaiting delivery",
  pending: "Pending",
  available: "Earned",
  cancelled: "Cancelled",
};
const buttonClass = "rounded-md border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-100 disabled:opacity-50";

/** Formats API cents as USD; for example, 500 becomes "$5.00". */
function money(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

/** Formats an API timestamp in local time; a null delivery date displays "Not set". */
function dateLabel(value: string | null): string {
  if (!value) return "Not set";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not set" : date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

/** Explains a held checkout balance on hover, focus or tap; e.g. $5 cannot fund two unfinished payments. */
function ReservedCreditLabel() {
  const [open, setOpen] = useState(false);
  const tooltipId = useId();

  /** Opens the same explanation for a pointer hover, keyboard focus or touch tap. */
  function showHelp() { setOpen(true); }

  /** Dismisses help when focus leaves the question-mark button. */
  function hideHelp() { setOpen(false); }

  /** Keeps keyboard-opened help visible after the pointer leaves the label. */
  function hideUnlessFocused(event: MouseEvent<HTMLSpanElement>) {
    if (!event.currentTarget.contains(document.activeElement)) hideHelp();
  }

  /** Lets Escape dismiss the tooltip without moving focus away from its question mark. */
  function handleKeyDown(event: KeyboardEvent<HTMLSpanElement>) {
    if (event.key === "Escape") {
      hideHelp();
      event.stopPropagation();
    }
  }

  return (
    <span className="relative inline-flex max-w-full items-center gap-2" onMouseEnter={showHelp}
      onMouseLeave={hideUnlessFocused} onBlur={hideHelp} onKeyDown={handleKeyDown}>
      <span>Credit held in checkout</span>
      <button type="button" aria-label="About credit held in checkout" aria-describedby={tooltipId}
        onFocus={showHelp} onClick={showHelp}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-zinc-400 text-sm font-semibold text-zinc-600 hover:border-zinc-700 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-700">
        <span aria-hidden="true">?</span>
      </button>
      <span id={tooltipId} role="tooltip" hidden={!open}
        className="absolute left-0 top-full z-30 w-[min(18rem,calc(100vw-4rem))] pt-2">
        <span className="block rounded-md border border-zinc-200 bg-white p-3 text-xs font-normal leading-5 text-zinc-700 shadow-lg">
          Store credit temporarily held for an unfinished checkout so it cannot be spent twice.
          It is deducted after successful payment, or released when that checkout expires or is replaced.
          Returning to the cart alone does not release the hold.
        </span>
      </span>
    </span>
  );
}

/**
 * Shows paginated account referrals; e.g. page 2 loads /api/referrals?page=2.
 * An available 500-cent bonus is shown as $5.00 earned, even if spent; balances show remaining credit.
 * Held credit has question-mark help, e.g. hovering explains why $5 is temporarily unavailable.
 */
export default function ReferralPanel() {
  const [data, setData] = useState<ReferralData | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [copyMessage, setCopyMessage] = useState("");

  // Refreshes and page changes replace the previous request; leaving the tab aborts it as well.
  useEffect(() => {
    const controller = new AbortController();
    /** Loads account balances and one bonus page, e.g. GET /api/referrals?page=2. */
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const response = await fetch(`/api/referrals?page=${page}`, { cache: "no-store", signal: controller.signal });
        const payload = await response.json();
        if (!response.ok) throw new Error(typeof payload?.error === "string" ? payload.error : "Unable to load referrals.");
        if (!controller.signal.aborted) setData(payload);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Unable to load referrals.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [page, revision]);

  /** Changes bonus pages without displaying stale rows; e.g. Next moves page 1 to page 2. */
  function changePage(nextPage: number) {
    setLoading(true);
    setPage(nextPage);
  }

  /** Copies the exact API value; e.g. the code "ABC123" is copied without its label. */
  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopyMessage(`${label} copied.`);
    } catch {
      setCopyMessage(`Unable to copy ${label.toLowerCase()}.`);
    }
  }

  return (
    <section aria-labelledby="referrals-heading" aria-busy={loading} className="min-w-0 bg-white p-5 text-zinc-900 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="referrals-heading" className="text-2xl font-semibold">Referrals</h2>
        <button type="button" className={buttonClass} disabled={loading} onClick={() => setRevision((value) => value + 1)}>Refresh</button>
      </header>
      <p className="mt-3 text-sm leading-6 text-zinc-600">
        Give friends $5 off their first order. Earn $5 in store credit, available 30 days after delivery.
      </p>
      {loading ? <p role="status" className="mt-6 text-sm text-zinc-600">Loading referrals...</p> : null}
      {error ? (
        <div role="alert" className="mt-5 flex flex-wrap items-center gap-3 text-sm text-red-700">
          <span>{error}</span>
          <button type="button" className={buttonClass} disabled={loading} onClick={() => setRevision((value) => value + 1)}>Retry</button>
        </div>
      ) : null}
      {data && data.page === page && !loading && !error ? (
        <>
          <dl className="mt-6 grid gap-5 border-y border-zinc-200 py-5 sm:grid-cols-2">
            <div><dt className="text-sm text-zinc-600">Store credit</dt><dd className="mt-1 text-xl font-semibold">{money(data.balanceCents)}</dd></div>
            <div><dt className="text-sm text-zinc-600"><ReservedCreditLabel /></dt><dd className="mt-1 text-xl font-semibold">{money(data.reservedCents)}</dd></div>
          </dl>
          <div className="mt-5 grid gap-4">
            <div>
              <p className="text-sm font-medium">Referral code</p>
              <div className="mt-2 flex min-w-0 items-center gap-3">
                <code className="min-w-0 flex-1 break-all text-base">{data.code}</code>
                <button type="button" className={buttonClass} onClick={() => void copy(data.code, "Code")}>Copy code</button>
              </div>
            </div>
            <div>
              <p className="text-sm font-medium">Referral link</p>
              <div className="mt-2 flex min-w-0 flex-wrap items-center gap-3">
                <span className="min-w-0 flex-1 basis-48 break-all text-sm text-zinc-600">{data.link}</span>
                <button type="button" className={buttonClass} onClick={() => void copy(data.link, "Link")}>Copy link</button>
              </div>
            </div>
          </div>
          <p role="status" className="mt-2 min-h-5 text-sm text-zinc-600">{copyMessage}</p>
          {data.isAdmin || data.canManageOrders ? (
            <div className="mt-3 flex flex-wrap gap-4 text-sm font-medium underline-offset-4">
              {data.isAdmin ? <Link href="/admin/referrals" className="underline">Manage referrals</Link> : null}
              {data.canManageOrders ? <Link href="/admin/orders" className="underline">Manage orders</Link> : null}
            </div>
          ) : null}
          <h3 className="mt-7 text-base font-semibold">Referral bonuses</h3>
          {data.bonuses.length === 0 ? <p className="mt-3 text-sm text-zinc-600">{page === 1 ? "No referral bonuses yet." : "No referral bonuses on this page."}</p> : (
            <div role="region" aria-label="Referral bonuses" tabIndex={0} className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[700px] text-left text-sm">
                <thead className="border-y border-zinc-200 bg-zinc-50 text-xs text-zinc-600"><tr>
                  <th scope="col" className="p-3">Order</th><th scope="col" className="p-3">Credit</th><th scope="col" className="p-3">Status</th><th scope="col" className="p-3">Created</th><th scope="col" className="p-3">Delivered</th><th scope="col" className="p-3">Available</th>
                </tr></thead>
                <tbody>{data.bonuses.map((bonus) => (
                  <tr key={bonus.id} className="border-b border-zinc-200 align-top">
                    <td className="p-3">#{bonus.orderId}</td><td className="whitespace-nowrap p-3">{money(bonus.amountCents)}</td>
                    <td className="p-3">{statusLabels[bonus.status]}</td><td className="p-3">{dateLabel(bonus.createdAt)}</td>
                    <td className="p-3">{dateLabel(bonus.deliveredAt)}</td><td className="p-3">{dateLabel(bonus.availableAt)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <nav aria-label="Referral bonus pages" className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-200 pt-4">
            <span className="text-sm text-zinc-600">Page {data.page}</span>
            <div className="flex gap-2">
              <button type="button" className={buttonClass} disabled={loading || page <= 1} onClick={() => changePage(page - 1)}>Previous</button>
              <button type="button" className={buttonClass} disabled={loading || !data.hasMore} onClick={() => changePage(page + 1)}>Next</button>
            </div>
          </nav>
        </>
      ) : null}
    </section>
  );
}
