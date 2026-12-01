export const REFERRAL_DISCOUNT_CENTS = 500;
export const REFERRAL_RETURN_DAYS = 30;
export const REFERRAL_COOKIE = "outlierfit_referral";

export const REFERRAL_BONUS_STATUS_LABELS = {
  awaiting_delivery: "Awaiting delivery",
  pending: "Pending",
  available: "Available",
  cancelled: "Cancelled",
} as const;

export type ReferralBonusStatus = keyof typeof REFERRAL_BONUS_STATUS_LABELS;

/** Accepts a bonus status such as "pending", not a shipment or payment status such as "paid". */
export function isReferralBonusStatus(value: string): value is ReferralBonusStatus {
  return Object.hasOwn(REFERRAL_BONUS_STATUS_LABELS, value);
}

/** Normalizes the ordinary-user code, e.g. " of0123456789abcdef0123 " becomes "OF0123456789ABCDEF0123". */
export function normalizeReferralCode(value: unknown) {
  return typeof value === "string" ? value.trim().toUpperCase() : "";
}

/** Accepts only generated referral codes, e.g. OF followed by 20 hexadecimal characters. */
export function validReferralCode(value: string) {
  return /^OF[A-F0-9]{20}$/.test(value);
}

/** Calculates integer-cent benefits without discounting shipping, e.g. $24.99 - $5 - $5 = $14.99. */
export function referralAmounts(subtotalCents: number, referred: boolean, balanceCents: number, useCredit: boolean) {
  const discountCents = referred ? REFERRAL_DISCOUNT_CENTS : 0;
  if (!Number.isSafeInteger(subtotalCents) || subtotalCents < discountCents) throw new Error("Items must total at least $5 to use a referral.");
  if (!Number.isSafeInteger(balanceCents)) throw new Error("Invalid store credit balance.");
  const creditCents = useCredit ? Math.min(Math.max(0, balanceCents), subtotalCents - discountCents) : 0;
  return { discountCents, creditCents, totalDiscountCents: discountCents + creditCents };
}
