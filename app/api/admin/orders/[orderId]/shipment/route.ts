import { getServerEnv } from "@/backend/env";
import { SHIPPING_CARRIER_LIMIT, TRACKING_NUMBER_LIMIT } from "@/lib/order-shipments";
import { markOrderShipped, notifyOrderShipment } from "@/lib/server/adminOrders";
import { ShipmentEmailError } from "@/lib/server/invoiceEmail";
import { referralUser } from "@/lib/server/referralAuth";

type ShipmentContext = { params: Promise<{ orderId: string }> };

/** Accepts a shop-origin JSON mutation, including requests forwarded by the shop's reverse proxy. */
function validShipmentRequest(request: Request) {
  const origin = request.headers.get("origin");
  const appUrl = getServerEnv("APP_URL");
  const configuredOrigin = appUrl && URL.canParse(appUrl) ? new URL(appUrl).origin : null;
  const mediaType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  return request.headers.get("sec-fetch-site") !== "cross-site"
    && (!origin || origin === configuredOrigin || origin === new URL(request.url).origin)
    && mediaType === "application/json";
}

/** Accepts a bounded, single-line value, e.g. "  UPS  " becomes "UPS". */
function shipmentText(value: unknown, limit: number) {
  const text = typeof value === "string" ? value.trim() : "";
  return text && text.length <= limit && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(text) ? text : null;
}

/** Saves fulfillment and attempts the notice, or retries the notice for a shipment already saved. */
export async function PATCH(request: Request, { params }: ShipmentContext) {
  if (!validShipmentRequest(request)) return Response.json({ error: "Invalid shipment request." }, { status: 403 });
  const { orderId } = await params;
  if (!/^[1-9][0-9]{0,18}$/.test(orderId) || BigInt(orderId) > BigInt("9223372036854775807")) {
    return Response.json({ error: "Invalid order." }, { status: 400 });
  }

  try {
    if (!(await referralUser())?.canManageOrders) {
      return Response.json({ error: "Forbidden." }, { status: 403 });
    }
    const input = await request.json().catch(() => null);
    if (input?.action === "ship") {
      const carrier = shipmentText(input.shippingCarrier, SHIPPING_CARRIER_LIMIT);
      const tracking = shipmentText(input.trackingNumber, TRACKING_NUMBER_LIMIT);
      if (!carrier || !tracking) {
        return Response.json({ error: "Enter a valid shipping company and tracking number." }, { status: 400 });
      }
      if (!await markOrderShipped(orderId, carrier, tracking)) {
        return Response.json({ error: "Only paid, unshipped orders can be marked shipped." }, { status: 409 });
      }
    } else if (input?.action !== "retry-email") {
      return Response.json({ error: "Invalid shipment action." }, { status: 400 });
    }

    // Shipment details have already committed, even when email is temporarily unavailable.
    const headers = { "Cache-Control": "private, no-store" };
    try {
      const emailSent = await notifyOrderShipment(orderId);
      return Response.json({ emailSent }, { headers });
    } catch (error) {
      const emailError = error instanceof ShipmentEmailError ? error.message : "Unable to record the shipping email.";
      if (!(error instanceof ShipmentEmailError)) console.error("shipment notification error:", error);
      console.error("shipment email for order %s: %s", orderId, emailError);
      return Response.json({ emailSent: false, emailError }, { headers });
    }
  } catch (error) {
    console.error("update order shipment error:", error);
    return Response.json({ error: "Unable to update the shipment." }, { status: 500 });
  }
}
