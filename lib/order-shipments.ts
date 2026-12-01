export const SHIPPING_CARRIER_LIMIT = 80;
export const TRACKING_NUMBER_LIMIT = 100;

export type ShipmentDetails = {
  shippingCarrier: string | null;
  trackingNumber: string | null;
  shippedAt: string | null;
};
