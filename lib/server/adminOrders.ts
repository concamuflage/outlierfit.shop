import pool from "@/backend/database/pool";
import { sendShipmentEmail } from "@/lib/server/invoiceEmail";

type AdminOrder = {
  id: string;
  invoiceNumber: string | null;
  email: string | null;
  createdAt: Date;
  total: string;
  currency: string;
  paymentStatus: string;
  shipmentStatus: string;
  shippingCarrier: string | null;
  trackingNumber: string | null;
  shipmentEmailSentAt: Date | null;
};

const ORDERS_PER_PAGE = 40;

/** Lists every payment and shipment status, e.g. page 2 shows orders 41–80 by descending ID. */
export async function listAdminOrders(page: number): Promise<{ orders: AdminOrder[]; hasMore: boolean }> {
  const result = await pool.query<AdminOrder>(`
    SELECT o.id::text, o.invoice_number AS "invoiceNumber", u.email, o.created_at AS "createdAt",
      o.total_usd::text AS total, o.currency_code AS currency, o.payment_status AS "paymentStatus",
      o.shipment_status AS "shipmentStatus", o.shipping_carrier AS "shippingCarrier",
      o.tracking_number AS "trackingNumber", o.shipment_email_sent_at AS "shipmentEmailSentAt"
    FROM orders o
    LEFT JOIN users u ON u.id = o.user_id AND u.deleted_at IS NULL
    ORDER BY o.id DESC
    LIMIT $1 OFFSET $2
  `, [ORDERS_PER_PAGE + 1, (page - 1) * ORDERS_PER_PAGE]);
  return { orders: result.rows.slice(0, ORDERS_PER_PAGE), hasMore: result.rows.length > ORDERS_PER_PAGE };
}

/** Moves a paid order from unshipped to shipped once, e.g. order 42 with UPS tracking. */
export async function markOrderShipped(orderId: string, shippingCarrier: string, trackingNumber: string) {
  const result = await pool.query(`
    UPDATE orders
    SET shipping_carrier = $2, tracking_number = $3, shipment_status = 'shipped',
      shipped_at = now(), updated_at = now()
    WHERE id = $1 AND payment_status = 'paid' AND shipment_status = 'unshipped'
  `, [orderId, shippingCarrier, trackingNumber]);
  return result.rowCount === 1;
}

/** Sends a pending notice to the current customer and records provider acceptance before a retry can send again. */
export async function notifyOrderShipment(orderId: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Lock through the bounded email request so two admins cannot send the same notice concurrently.
    const result = await client.query<{
      email: string | null;
      shippingCarrier: string;
      trackingNumber: string;
      shippedAt: Date;
      emailSent: boolean;
    }>(`
      SELECT u.email, o.shipping_carrier AS "shippingCarrier", o.tracking_number AS "trackingNumber",
        o.shipped_at AS "shippedAt",
        o.shipment_email_sent_at IS NOT NULL AS "emailSent"
      FROM orders o
      LEFT JOIN users u ON u.id = o.user_id AND u.deleted_at IS NULL
      WHERE o.id = $1 AND o.shipment_status = 'shipped' AND o.payment_status = 'paid'
        AND o.shipped_at IS NOT NULL AND o.shipping_carrier IS NOT NULL AND o.tracking_number IS NOT NULL
      FOR UPDATE OF o
    `, [orderId]);
    const shipment = result.rows[0];
    if (shipment?.email && !shipment.emailSent) {
      await sendShipmentEmail({
        id: orderId,
        email: shipment.email,
        shippingCarrier: shipment.shippingCarrier,
        trackingNumber: shipment.trackingNumber,
        shippedAt: shipment.shippedAt,
      });
      await client.query("UPDATE orders SET shipment_email_sent_at = now() WHERE id = $1", [orderId]);
    }
    await client.query("COMMIT");
    return Boolean(shipment?.emailSent || shipment?.email);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
