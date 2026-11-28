"use client";

import { formatUsd } from "@/lib/formatters";
import { DOMESTIC_SHIPPING_FEE_USD } from "@/lib/domestic-shipping";

type OrderSummaryProps = {
  subtotal: number;
  testIdPrefix?: string;
  legacySubtotalTestId?: string;
  title?: string;
  discountCents?: number;
  creditCents?: number;
};

/** Shows quoted merchandise benefits without discounting shipping; $49.90 - $5 + $8.95 = $53.85. */
export default function OrderSummary({
  subtotal, testIdPrefix, legacySubtotalTestId, title = "Order summary",
  discountCents = 0, creditCents = 0,
}: OrderSummaryProps) {
  return (
    <>
      <h2 className="text-base font-semibold">{title}</h2>
      <div className="mt-4 flex items-center justify-between text-sm">
        <span className="text-zinc-600">Subtotal</span>
        <span data-testid={testIdPrefix ? `${testIdPrefix}-summary-subtotal` : undefined} className="font-semibold text-zinc-900">
          {legacySubtotalTestId ? <span data-testid={legacySubtotalTestId}>{formatUsd(subtotal, 2)}</span> : formatUsd(subtotal, 2)}
        </span>
      </div>
      <div className="mt-5 flex items-center justify-between text-sm">
        <span className="text-zinc-600">US shipping (flat rate)</span>
        <span data-testid={testIdPrefix ? `${testIdPrefix}-summary-shipping` : undefined} className="font-semibold text-zinc-900">
          {formatUsd(DOMESTIC_SHIPPING_FEE_USD, 2)}
        </span>
      </div>
      {discountCents > 0 ? (
        <div className="mt-2 flex items-center justify-between text-sm">
          <span className="text-zinc-600">Referral discount</span>
          <span className="font-semibold text-zinc-900">-{formatUsd(discountCents / 100, 2)}</span>
        </div>
      ) : null}
      {creditCents > 0 ? (
        <div className="mt-2 flex items-center justify-between text-sm">
          <span className="text-zinc-600">Store credit</span>
          <span className="font-semibold text-zinc-900">-{formatUsd(creditCents / 100, 2)}</span>
        </div>
      ) : null}
      <div className="mt-2 flex items-center justify-between text-sm">
        <span className="text-zinc-600">Order total</span>
        <span data-testid={testIdPrefix ? `${testIdPrefix}-summary-order-total` : undefined} className="font-semibold text-zinc-900">
          {formatUsd(Math.max(0, subtotal - (discountCents + creditCents) / 100) + DOMESTIC_SHIPPING_FEE_USD, 2)}
        </span>
      </div>
    </>
  );
}
