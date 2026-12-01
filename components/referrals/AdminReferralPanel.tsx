"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { REFERRAL_BONUS_STATUS_LABELS, type ReferralBonusStatus } from "@/lib/referrals";

type Bonus = {
  id: number;
  orderId: number;
  referrerEmail: string;
  refereeEmail: string;
  amountCents: number;
  status: ReferralBonusStatus;
  deliveredAt: string | null;
  availableAt: string | null;
  createdAt: string;
  shipmentStatus: string;
  paymentStatus: string;
};
type BonusPage = { bonuses: Bonus[]; page: number; hasMore: boolean };
type Action = "delivered" | "return_started" | "return_received" | "return_cancelled";
type Filters = { referrer: string; status: ReferralBonusStatus | "" };

const actionLabels: Record<Action, string> = {
  delivered: "Mark delivered",
  return_started: "Start return",
  return_received: "Mark return received",
  return_cancelled: "Cancel return",
};
const emptyFilters: Filters = { referrer: "", status: "" };
const buttonClass = "rounded-md border border-zinc-300 px-3 py-2 text-sm font-medium text-zinc-800 hover:bg-zinc-100 disabled:opacity-50";
const inputClass = "mt-2 w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900";

/** Formats integer cents as USD; e.g. 500 displays as "$5.00". */
function money(cents: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

/** Formats a local date and time; e.g. a null availableAt displays "Not set". */
function dateLabel(value: string | null): string {
  if (!value) return "Not set";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not set" : date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

/** Produces a local datetime-local value; e.g. 09:30 local stays 09:30 instead of shifting to UTC. */
function localNow(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/**
 * Provides paginated referral administration inside a separately protected server page.
 * For example, filtering by "@example.com" and "Pending" returns only matching bonuses across all pages.
 * For example, order 42 can send {orderId: 42, action: "return_started", note: "Customer requested return"}.
 * Authorization and allowed state transitions remain the API's responsibility.
 */
export default function AdminReferralPanel() {
  const [page, setPage] = useState(1);
  const [draftFilters, setDraftFilters] = useState<Filters>(emptyFilters);
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [data, setData] = useState<BonusPage | null>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Bonus | null>(null);
  const [action, setAction] = useState<Action>("delivered");
  const [deliveredAt, setDeliveredAt] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const mutation = useRef<AbortController | null>(null);
  const formHeading = useRef<HTMLHeadingElement | null>(null);

  // Page and filter changes abort the previous GET so stale results cannot replace the current ones.
  useEffect(() => {
    const controller = new AbortController();
    /** Fetches one filtered page, e.g. GET /api/admin/referrals?page=2&status=pending. */
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ page: String(page) });
        if (filters.referrer) params.set("referrer", filters.referrer);
        if (filters.status) params.set("status", filters.status);
        const response = await fetch(`/api/admin/referrals?${params}`, { cache: "no-store", signal: controller.signal });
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
  }, [page, revision, filters]);

  // Aborting a POST stops client work on unmount, but does not imply the server rolled it back.
  useEffect(() => () => mutation.current?.abort(), []);

  // Move keyboard focus to the form after selecting an order, including from the scrollable table.
  useEffect(() => {
    if (selected) formHeading.current?.focus();
  }, [selected]);

  /** Clears any stale order selection and reloads this page after a manual refresh or retry. */
  function refresh() {
    setSelected(null);
    setActionError(null);
    setLoading(true);
    setRevision((value) => value + 1);
  }

  /** Restarts at page one with the new criteria; clearing them restores all bonuses. */
  function changeFilters(next: Filters) {
    const normalized = { ...next, referrer: next.referrer.trim() };
    setDraftFilters(normalized);
    setFilters(normalized);
    setPage(1);
    setMessage("");
    refresh();
  }

  /** Applies the draft criteria when submitting the filter form, including by pressing Enter. */
  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    changeFilters(draftFilters);
  }

  /** Opens a clean action form for a row; e.g. selecting order 42 clears order 41's note. */
  function selectOrder(bonus: Bonus) {
    setSelected(bonus);
    setAction("delivered");
    setDeliveredAt(localNow());
    setNote("");
    setActionError(null);
    setMessage("");
  }

  /** Navigates without retaining a row from another page, e.g. page 1 to page 2. */
  function changePage(nextPage: number) {
    setSelected(null);
    setActionError(null);
    setMessage("");
    setLoading(true);
    setPage(nextPage);
  }

  /** Validates the note/date and posts a fixed action; local delivery times are sent as ISO UTC. */
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || mutation.current) return;
    setActionError(null);
    setMessage("");
    const reason = note.trim();
    if (!reason || note.length > 500) {
      setActionError("Enter a reason of 1 to 500 characters.");
      return;
    }
    let deliveryIso: string | undefined;
    if (action === "delivered") {
      const delivery = new Date(deliveredAt);
      if (!deliveredAt || Number.isNaN(delivery.getTime()) || delivery.getTime() > Date.now()) {
        setActionError("Enter a delivery date and time that is not in the future.");
        return;
      }
      deliveryIso = delivery.toISOString();
      if (!window.confirm(`Mark order #${selected.orderId} delivered at ${dateLabel(deliveryIso)}?`)) return;
    }

    const controller = new AbortController();
    mutation.current = controller;
    setSaving(true);
    try {
      const response = await fetch("/api/admin/referrals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        // Only delivery actions include deliveredAt; e.g. return_started must not resubmit an old date.
        body: JSON.stringify({ orderId: selected.orderId, action, note: reason, ...(deliveryIso ? { deliveredAt: deliveryIso } : {}) }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(typeof payload?.error === "string" ? payload.error : "Unable to update referral.");
      }
      if (!controller.signal.aborted) {
        setMessage(`Order #${selected.orderId} updated: ${actionLabels[action]}.`);
        refresh();
      }
    } catch (cause) {
      if (!controller.signal.aborted) setActionError(cause instanceof Error ? cause.message : "Unable to update referral. Refresh to verify the order before retrying.");
    } finally {
      if (!controller.signal.aborted) {
        mutation.current = null;
        setSaving(false);
      }
    }
  }

  const currentData = data?.page === page ? data : null;
  const hasFilters = Boolean(filters.referrer || filters.status);

  return (
    <section aria-labelledby="admin-referrals-heading" className="min-w-0 w-full bg-white text-zinc-900">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-4">
        <h1 id="admin-referrals-heading" className="text-2xl font-semibold">Referral administration</h1>
        <button type="button" className={buttonClass} disabled={loading || saving} onClick={refresh}>Refresh</button>
      </header>
      <form onSubmit={applyFilters} aria-label="Filter referral bonuses" className="border-b border-zinc-200 py-4">
        <fieldset disabled={saving} className="flex min-w-0 flex-wrap items-end gap-3">
          <label className="min-w-0 flex-1 basis-56 text-sm font-medium">Referrer email
            <input type="search" value={draftFilters.referrer} maxLength={254}
              onChange={(event) => setDraftFilters({ ...draftFilters, referrer: event.target.value })} className={inputClass} />
          </label>
          <label className="min-w-0 flex-1 basis-44 text-sm font-medium">Bonus status
            <select value={draftFilters.status} onChange={(event) => setDraftFilters({ ...draftFilters, status: event.target.value as Filters["status"] })} className={inputClass}>
              <option value="">All statuses</option>
              {Object.entries(REFERRAL_BONUS_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <div className="flex gap-2">
            <button type="submit" className={buttonClass} disabled={loading}>Apply filters</button>
            <button type="button" className={buttonClass} disabled={loading || !(hasFilters || draftFilters.referrer || draftFilters.status)} onClick={() => changeFilters(emptyFilters)}>Clear</button>
          </div>
        </fieldset>
      </form>
      <p role="status" className="mt-3 min-h-5 text-sm text-emerald-700">{message}</p>
      {loading ? <p role="status" className="py-5 text-sm text-zinc-600">Loading referrals...</p> : null}
      {error ? <div role="alert" className="flex flex-wrap items-center gap-3 py-4 text-sm text-red-700"><span>{error}</span><button type="button" className={buttonClass} disabled={loading || saving} onClick={refresh}>Retry</button></div> : null}
      {!loading && !error && currentData ? (
        <>
          {currentData.bonuses.length === 0 ? <p className="py-6 text-sm text-zinc-600">{hasFilters && page === 1 ? "No referral bonuses match these filters." : "No referral bonuses on this page."}</p> : (
            <div role="region" aria-label="Referral administration records" tabIndex={0} className="w-full overflow-x-auto">
              <table className="w-full min-w-[1250px] text-left text-sm">
                <thead className="border-y border-zinc-200 bg-zinc-50 text-xs text-zinc-600"><tr>
                  <th scope="col" className="p-3">Order</th><th scope="col" className="p-3">Referrer</th><th scope="col" className="p-3">Referred customer</th><th scope="col" className="p-3">Credit</th><th scope="col" className="p-3">Bonus status</th><th scope="col" className="p-3">Shipment</th><th scope="col" className="p-3">Payment</th><th scope="col" className="p-3">Created</th><th scope="col" className="p-3">Delivered</th><th scope="col" className="p-3">Available</th><th scope="col" className="p-3">Action</th>
                </tr></thead>
                <tbody>{currentData.bonuses.map((bonus) => (
                  <tr key={bonus.id} className={`border-b border-zinc-200 align-top ${selected?.id === bonus.id ? "bg-zinc-50" : ""}`}>
                    <td className="p-3">#{bonus.orderId}</td><td className="max-w-52 break-all p-3">{bonus.referrerEmail}</td><td className="max-w-52 break-all p-3">{bonus.refereeEmail}</td><td className="whitespace-nowrap p-3">{money(bonus.amountCents)}</td>
                    <td className="p-3">{REFERRAL_BONUS_STATUS_LABELS[bonus.status]}</td><td className="p-3 break-words">{bonus.shipmentStatus}</td><td className="p-3 break-words">{bonus.paymentStatus}</td><td className="p-3">{dateLabel(bonus.createdAt)}</td><td className="p-3">{dateLabel(bonus.deliveredAt)}</td><td className="p-3">{dateLabel(bonus.availableAt)}</td>
                    <td className="p-3"><button type="button" className={buttonClass} disabled={saving} aria-label={`Update order ${bonus.orderId}`} onClick={() => selectOrder(bonus)}>Update</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <nav aria-label="Referral pages" className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-200 pt-4">
            <span className="text-sm text-zinc-600">Page {currentData.page}</span>
            <div className="flex gap-2">
              <button type="button" className={buttonClass} disabled={page <= 1 || saving} onClick={() => changePage(page - 1)}>Previous</button>
              <button type="button" className={buttonClass} disabled={!currentData.hasMore || saving} onClick={() => changePage(page + 1)}>Next</button>
            </div>
          </nav>
        </>
      ) : null}
      {selected ? (
        <form onSubmit={submit} aria-labelledby="referral-action-heading" className="mt-6 border-t border-zinc-200 pt-5">
          <h2 ref={formHeading} tabIndex={-1} id="referral-action-heading" className="text-base font-semibold">Update order #{selected.orderId}</h2>
          <fieldset disabled={saving || loading} className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2">
            <label className="text-sm font-medium">Action
              <select value={action} onChange={(event) => setAction(event.target.value as Action)} className={inputClass}>
                {(Object.keys(actionLabels) as Action[]).map((value) => <option key={value} value={value}>{actionLabels[value]}</option>)}
              </select>
            </label>
            {action === "delivered" ? <label className="min-w-0 text-sm font-medium">Delivery date and time (local)
              <input type="datetime-local" required max={localNow()} value={deliveredAt} onChange={(event) => setDeliveredAt(event.target.value)} className={`${inputClass} min-w-0 max-w-full`} />
            </label> : null}
            <label className="text-sm font-medium sm:col-span-2">Reason (required)
              <textarea required maxLength={500} rows={3} value={note} onChange={(event) => setNote(event.target.value)} className={inputClass} />
              <span className="mt-1 block text-xs font-normal text-zinc-500">{note.length}/500</span>
            </label>
            <div className="flex flex-wrap gap-3 sm:col-span-2">
              <button type="submit" className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50">{saving ? "Saving..." : actionLabels[action]}</button>
              <button type="button" className={buttonClass} onClick={() => setSelected(null)}>Cancel</button>
            </div>
          </fieldset>
          {actionError ? <p role="alert" className="mt-3 text-sm text-red-700">{actionError}</p> : null}
        </form>
      ) : null}
    </section>
  );
}
