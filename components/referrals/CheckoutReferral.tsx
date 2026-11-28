"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatUsd } from "@/lib/formatters";

export type ReferralSelection = {
  referralCode: string;
  useCredit: boolean;
  discountCents: number;
  creditCents: number;
  ready: boolean;
  subtotal: number;
};

type ReferralQuote = {
  discountCents: number;
  creditCents: number;
  totalDiscountCents: number;
  balanceCents: number;
  reservedCents: number;
};

type ReferralState = {
  draft: string;
  code: string;
  useCredit: boolean;
  quote: ReferralQuote | null;
  quotedSubtotal: number | null;
  balanceCents: number;
  reservedCents: number;
  initialized: boolean;
  loading: boolean;
  error: string | null;
};

/** Quotes saved-cart benefits, e.g. 500 discount cents and 200 credit cents display as $5 and $2. */
export default function CheckoutReferral({
  subtotal,
  onChange,
  disabled = false,
}: {
  subtotal: number;
  onChange: (selection: ReferralSelection) => void;
  disabled?: boolean;
}) {
  const [initialSubtotal] = useState(subtotal);
  const [state, setState] = useState<ReferralState>({
    draft: "", code: "", useCredit: false, quote: null, quotedSubtotal: null,
    balanceCents: 0, reservedCents: 0, initialized: false, loading: false, error: null,
  });
  const requestId = useRef(0);

  /** Posts only selections, never prices; e.g. { referralCode: "FRIEND", useCredit: true }. */
  const requestQuote = useCallback(async (code: string, useCredit: boolean, quotedSubtotal: number) => {
    const id = ++requestId.current;
    setState((current) => ({ ...current, code, useCredit, quote: null, loading: true, error: null }));
    try {
      const response = await fetch("/api/referrals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ referralCode: code, useCredit }),
      });
      const payload = await response.json().catch(() => null);
      if (response.status !== 200) throw new Error(payload?.error || "Unable to quote referral benefits.");
      if (payload?.subtotalCents !== Math.round(quotedSubtotal * 100)) {
        throw new Error("Your saved cart is still updating. Refresh the quote in a moment.");
      }
      if (!payload || ![payload.discountCents, payload.creditCents, payload.totalDiscountCents,
        payload.balanceCents, payload.reservedCents].every(Number.isSafeInteger) ||
        payload.discountCents < 0 || payload.creditCents < 0 || payload.balanceCents < 0 ||
        payload.reservedCents < 0 || payload.totalDiscountCents !== payload.discountCents + payload.creditCents) {
        throw new Error("Unable to read referral quote.");
      }
      // A response for FRIEND must not restore its discount after the user edits or clears it.
      if (id !== requestId.current) return;
      setState((current) => ({
        ...current, quote: payload, quotedSubtotal, loading: false,
        balanceCents: payload.balanceCents, reservedCents: payload.reservedCents,
      }));
    } catch (error) {
      if (id !== requestId.current) return;
      setState((current) => ({ ...current, loading: false, quote: null,
        error: error instanceof Error ? error.message : "Unable to quote referral benefits." }));
    }
  }, []);

  /** Seeds the captured cookie once; e.g. capturedCode: "FRIEND" is validated before checkout. */
  useEffect(() => {
    let cancelled = false;
    // Capture the stable generation counter, not a DOM ref, for invalidating requests on unmount.
    const activeRequests = requestId;
    /** Loads balances without blocking an ordinary, no-referral cart when the service is unavailable. */
    async function loadReferral() {
      try {
        const response = await fetch("/api/referrals", { cache: "no-store" });
        const payload = await response.json().catch(() => null);
        if (response.status !== 200) throw new Error(payload?.error || "Unable to load store credit.");
        if (cancelled) return;
        const code = typeof payload?.capturedCode === "string" ? payload.capturedCode.trim() : "";
        setState((current) => ({ ...current, initialized: true, draft: code, code,
          balanceCents: Math.max(0, Number(payload?.balanceCents) || 0),
          reservedCents: Math.max(0, Number(payload?.reservedCents) || 0) }));
        if (code) await requestQuote(code, false, initialSubtotal);
      } catch (error) {
        if (cancelled) return;
        setState((current) => ({ ...current, initialized: true,
          error: error instanceof Error ? error.message : "Unable to load store credit." }));
      }
    }
    void loadReferral();
    return () => { cancelled = true; ++activeRequests.current; };
  }, [initialSubtotal, requestQuote]);

  /** Drops prior and in-flight quotes when totals change; $20 -> $40 -> $20 still requires a refresh. */
  useEffect(() => {
    ++requestId.current;
    setState((current) => ({ ...current, quote: null, quotedSubtotal: null, loading: false }));
  }, [subtotal]);

  const hasBenefits = Boolean(state.code || state.useCredit);
  const ready = state.initialized && !state.loading && state.draft.trim() === state.code &&
    (!hasBenefits || (state.quote !== null && state.quotedSubtotal === subtotal));
  const discountCents = ready ? state.quote?.discountCents ?? 0 : 0;
  const creditCents = ready ? state.quote?.creditCents ?? 0 : 0;

  /** Reports only fresh benefits; a subtotal change from $20 to $40 reports ready: false. */
  useEffect(() => {
    onChange({ referralCode: state.code, useCredit: state.useCredit,
      discountCents, creditCents, ready, subtotal });
  }, [onChange, state.code, state.useCredit, discountCents, creditCents, ready, subtotal]);

  /** Invalidates the old quote immediately; typing FRIEND2 never silently applies that code. */
  function editCode(value: string) {
    ++requestId.current;
    setState((current) => ({ ...current, draft: value, quote: null, loading: false, error: null }));
  }

  /** Applies the visible code explicitly, or refreshes a quote after quantities change. */
  function applyCode() {
    void requestQuote(state.draft.trim(), state.useCredit, subtotal);
  }

  /** Clears even a captured/self code; the parent sends referralCode: "" to override the cookie. */
  function clearCode() {
    ++requestId.current;
    setState((current) => ({ ...current, draft: "", code: "", quote: null, loading: false, error: null }));
    if (state.useCredit) void requestQuote("", true, subtotal);
  }

  /** Quotes selected store credit, including credit held by the user's previous checkout session. */
  function toggleCredit(useCredit: boolean) {
    ++requestId.current;
    setState((current) => ({ ...current, useCredit, quote: null, loading: false, error: null }));
    if (state.code || useCredit) void requestQuote(state.code, useCredit, subtotal);
  }

  return (
    <div className="mt-5 space-y-3 border-t border-zinc-200 pt-4 text-sm" aria-busy={state.loading}>
      <label htmlFor="checkout-referral-code" className="block font-medium text-zinc-900">Referral code</label>
      <div className="flex flex-wrap gap-2">
        <input id="checkout-referral-code" value={state.draft}
          onChange={(event) => editCode(event.target.value)} disabled={disabled || !state.initialized}
          aria-describedby={state.error ? "checkout-referral-error" : undefined}
          className="min-w-0 flex-1 rounded-md border border-zinc-300 px-3 py-2 disabled:opacity-50" />
        <button type="button" onClick={applyCode} disabled={disabled || !state.initialized || state.loading}
          className="rounded-md border border-zinc-300 px-3 py-2 disabled:opacity-50">
          {hasBenefits && state.draft.trim() === state.code ? "Refresh quote" : "Apply"}
        </button>
        <button type="button" onClick={clearCode} disabled={disabled || !state.initialized}
          className="px-2 py-2 text-zinc-600 underline disabled:opacity-50">Clear</button>
      </div>
      <label className="flex items-start gap-2 text-zinc-700">
        <input type="checkbox" checked={state.useCredit}
          onChange={(event) => toggleCredit(event.target.checked)}
          disabled={disabled || !state.initialized || (!state.useCredit && state.balanceCents + state.reservedCents <= 0)}
          className="mt-1" />
        <span>Use store credit ({formatUsd(state.balanceCents / 100, 2)} available
          {state.reservedCents > 0 ? `; ${formatUsd(state.reservedCents / 100, 2)} held in checkout` : ""})</span>
      </label>
      <dl className="space-y-1 text-zinc-600" aria-live="polite">
        <div className="flex justify-between gap-2"><dt>Referral discount</dt><dd>{formatUsd(discountCents / 100, 2)}</dd></div>
        <div className="flex justify-between gap-2"><dt>Store credit</dt><dd>{formatUsd(creditCents / 100, 2)}</dd></div>
      </dl>
      {state.loading ? <p role="status">Updating referral quote...</p> : null}
      {!ready && state.initialized && !state.loading && !state.error ? <p role="status">Apply or refresh your referral quote, or clear the code and turn off credit.</p> : null}
      {state.error ? <p id="checkout-referral-error" role="alert" className="text-red-700">{state.error}</p> : null}
    </div>
  );
}
