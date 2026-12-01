"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { SHIPPING_CARRIER_LIMIT, TRACKING_NUMBER_LIMIT } from "@/lib/order-shipments";

const buttonClass = "rounded-lg bg-zinc-900 px-3 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50";
const inputClass = "mt-1 block w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm";
const shippingCarriers = ["USPS", "UPS", "FedEx", "DHL Express", "Amazon Logistics", "OnTrac", "GLS"];

/** Marks an order shipped with a selected carrier, e.g. UPS, or a custom carrier chosen under Other. */
export default function OrderShipmentForm({ orderId, canShip, canRetry }: {
  orderId: string;
  canShip: boolean;
  canRetry: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [carrierChoice, setCarrierChoice] = useState("");

  /** Sends the carrier name, e.g. choosing Other and entering "Spee-Dee" submits "Spee-Dee". */
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const fields = new FormData(event.currentTarget);
    const body = canShip ? {
      action: "ship",
      shippingCarrier: carrierChoice === "other" ? fields.get("customShippingCarrier") : carrierChoice,
      trackingNumber: fields.get("trackingNumber"),
    } : { action: "retry-email" };
    setPending(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/orders/${orderId}/shipment`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) setError(result?.error ?? "Unable to update shipment.");
      else if (!result?.emailSent) setError(`Shipment saved. ${result?.emailError ?? "Shipping email is still pending."}`);
    } catch {
      setError("Unable to confirm the update. Check the order status before retrying.");
    } finally {
      router.refresh();
      setPending(false);
    }
  }

  return (
    <div>
      {canShip ? (
        <details>
          <summary className="cursor-pointer font-medium text-zinc-900">Enter tracking</summary>
          <form onSubmit={submit} aria-label={`Shipment for order ${orderId}`} className="mt-2 min-w-48 space-y-3">
            <label className="block font-medium">
              Shipping company
              <select
                className={inputClass}
                value={carrierChoice}
                onChange={(event) => setCarrierChoice(event.target.value)}
                required
                disabled={pending}
              >
                <option value="" disabled>Select a shipping company</option>
                {shippingCarriers.map(carrier => <option key={carrier} value={carrier}>{carrier}</option>)}
                <option value="other">Other</option>
              </select>
            </label>
            {carrierChoice === "other" ? (
              <label className="block font-medium">
                Carrier name
                <input name="customShippingCarrier" className={inputClass} maxLength={SHIPPING_CARRIER_LIMIT} required disabled={pending} />
              </label>
            ) : null}
            <label className="block font-medium">
              Tracking number
              <input name="trackingNumber" className={inputClass} maxLength={TRACKING_NUMBER_LIMIT} required disabled={pending} />
            </label>
            <button className={buttonClass} type="submit" disabled={pending}>{pending ? "Saving…" : "Mark shipped and email"}</button>
          </form>
        </details>
      ) : canRetry ? (
        <form onSubmit={submit}>
          <button className={buttonClass} type="submit" disabled={pending}>{pending ? "Sending…" : "Retry shipping email"}</button>
        </form>
      ) : null}
      {error ? <p role="alert" className="mt-2 text-sm text-red-700">{error}</p> : null}
    </div>
  );
}
