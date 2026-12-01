import { getServerEnv } from "@/backend/env";

// Base URL used as fallback when no valid environment URL is provided in production
const PRODUCTION_APP_BASE_URL = "https://outlierfit.shop";
// Store email that will also receive a copy of the invoice email
const STORE_EMAIL = "unodostreszlm@gmail.com";

// Normalizes a base URL by trimming whitespace and removing trailing slashes
function normalizeAppBaseUrl(value: string | undefined) {
  return typeof value === "string" && value.trim() ? value.trim().replace(/\/+$/, "") : "";
}

// Checks whether a given URL points to a localhost environment
function isLocalhostUrl(value: string) {
  try {
    const parsed = new URL(value);
    return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "::1";
  } catch {
    return false;
  }
}

/** Uses explicit APP_URL for order emails, e.g. http://localhost:3000 in local tests. */
function getOrderEmailAppBaseUrl() {
  const explicitAppUrl = normalizeAppBaseUrl(getServerEnv("APP_URL"));
  if (explicitAppUrl) return explicitAppUrl;

  const fallbackUrls = [
    normalizeAppBaseUrl(process.env.NEXTAUTH_URL),
    normalizeAppBaseUrl(process.env.CLIENT_ORIGIN),
  ].filter(Boolean);

  if (process.env.NODE_ENV === "production") {
    return fallbackUrls.find((url) => !isLocalhostUrl(url)) || PRODUCTION_APP_BASE_URL;
  }

  return fallbackUrls[0] || "http://localhost:3000";
}

// Builds the full URL for downloading an invoice PDF for a given order
/** Builds the invoice PDF URL, e.g. /api/profile/orders/42/invoice/pdf at the app origin. */
export function buildInvoicePdfLink(orderId: number) {
  return `${getOrderEmailAppBaseUrl()}/api/profile/orders/${encodeURIComponent(String(orderId))}/invoice/pdf`;
}

/** Carries a provider rejection status, e.g. HTTP 403, separately from its potentially sensitive response body. */
class ResendEmailError extends Error {
  /** Preserves the response for existing invoice diagnostics. */
  constructor(readonly status: number, payload: string) {
    super(`Resend request failed with status ${status}. ${payload}`.trim());
  }
}

/** Represents a shipment email failure that can safely be shown to the order admin. */
export class ShipmentEmailError extends Error {}

/** Sends a Resend message, optionally deduplicating retries by order ID and shipment time. */
async function sendResendEmail({
  apiKey,
  from,
  to,
  subject,
  html,
  text,
  idempotencyKey,
}: {
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  html?: string;
  text: string;
  idempotencyKey?: string;
}) {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      from,
      to: [to],
      subject,
      html,
      text,
    }),
  });

  if (!response.ok) {
    const payload = await response.text().catch(() => "");
    throw new ResendEmailError(response.status, payload);
  }
}

/** Thanks the customer and shares their shipment details, e.g. UPS 1Z999AA10123456784 for order 42. */
export async function sendShipmentEmail(order: {
  id: string;
  email: string;
  shippingCarrier: string;
  trackingNumber: string;
  shippedAt: Date;
}) {
  const apiKey = getServerEnv("RESEND_API_KEY");
  const from = getServerEnv("RESEND_FROM_EMAIL");
  if (!apiKey || !from) throw new ShipmentEmailError("Shipping email requires RESEND_API_KEY and RESEND_FROM_EMAIL on the app server.");

  const idempotencyKey = `shipment/${order.id}/${order.shippedAt.toISOString()}`;
  try {
    await sendResendEmail({
      apiKey,
      from,
      to: order.email,
      subject: `Your OutlierFit order #${order.id} has shipped`,
      text: "Hi there,\n\n"
        + `Thank you for shopping with OutlierFit! We're happy to let you know that your order #${order.id} has shipped.\n\n`
        + `Shipping company: ${order.shippingCarrier}\nTracking number: ${order.trackingNumber}\n\n`
        + `You can view your order details at the link below.\n${getOrderEmailAppBaseUrl()}/profile/orders\n\n`
        + "We hope you enjoy your order!\n\nBest,\nThe OutlierFit team\n",
      idempotencyKey,
    });
  } catch (error) {
    throw new ShipmentEmailError(error instanceof ResendEmailError
      ? `Resend rejected the shipping email (HTTP ${error.status}).`
      : "The app server could not reach Resend.");
  }
}

/** Sends customer/store invoices using root env settings, e.g. RESEND_FROM_EMAIL from .env.local. */
export async function sendInvoiceLinkEmail({
  to,
  orderId,
  invoiceNumber,
  paidAt,
}: {
  to: string;
  orderId: number;
  invoiceNumber: string;
  paidAt: string;
}) {
  // Read required configuration from environment variables
  const apiKey = getServerEnv("RESEND_API_KEY");
  const from = getServerEnv("RESEND_FROM_EMAIL");

  if (!apiKey || !from) {
    throw new Error("Missing Resend configuration. Set RESEND_API_KEY and RESEND_FROM_EMAIL.");
  }

  // Generate invoice download link
  const invoiceLink = buildInvoicePdfLink(orderId);
  const customerEmail = to.trim();
  // Format payment date for display in email
  const paidDate = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(paidAt));

  await sendResendEmail({
    apiKey,
    from,
    to: customerEmail,
    subject: `Your OutlierFit invoice ${invoiceNumber}`,
    html: `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #18181b;">
          <p>Hi there,</p>
          <p>Thank you for your OutlierFit order. Your payment was received on ${paidDate}.</p>
          <p>Your invoice ${invoiceNumber} is ready to download.</p>
          <p>
            <a
              href="${invoiceLink}"
              style="display:inline-block;padding:12px 20px;background:#18181b;color:#ffffff;text-decoration:none;border-radius:9999px;"
            >
              Download invoice
            </a>
          </p>
          <p>If the button does not work, please copy and paste the following link into your browser:</p>
          <p><a href="${invoiceLink}">${invoiceLink}</a></p>
          <p>Thank you for shopping with OutlierFit.</p>
        </div>
      `,
    text:
      `Hi there,\n\n` +
      `Thank you for your OutlierFit order. Your payment was received on ${paidDate}.\n\n` +
      `Your invoice ${invoiceNumber} is ready to download:\n\n` +
      `${invoiceLink}\n\n` +
      `Thank you for shopping with OutlierFit.\n`,
  });

  await sendResendEmail({
    apiKey,
    from,
    to: STORE_EMAIL,
    subject: `Paid order invoice ${invoiceNumber}`,
    html: `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #18181b;">
          <p>Hi OutlierFit team,</p>
          <p>A customer payment was completed and invoice ${invoiceNumber} is available.</p>
          <p><strong>Customer email:</strong> ${customerEmail}</p>
          <p><strong>Order ID:</strong> ${orderId}</p>
          <p><strong>Paid at:</strong> ${paidDate}</p>
          <p>
            <a
              href="${invoiceLink}"
              style="display:inline-block;padding:12px 20px;background:#18181b;color:#ffffff;text-decoration:none;border-radius:9999px;"
            >
              Open invoice
            </a>
          </p>
          <p>Invoice link:</p>
          <p><a href="${invoiceLink}">${invoiceLink}</a></p>
        </div>
      `,
    text:
      `Hi OutlierFit team,\n\n` +
      `A customer payment was completed and invoice ${invoiceNumber} is available.\n\n` +
      `Customer email: ${customerEmail}\n` +
      `Order ID: ${orderId}\n` +
      `Paid at: ${paidDate}\n\n` +
      `Invoice link:\n\n` +
      `${invoiceLink}\n`,
  });
}
