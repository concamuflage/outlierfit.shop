/** Adds fulfillment details, e.g. order 42 can record UPS tracking and when its notification was sent. */
exports.up = pgm => {
  pgm.sql(`
    ALTER TABLE orders
      ADD COLUMN shipping_carrier varchar(80),
      ADD COLUMN tracking_number varchar(100),
      ADD COLUMN shipped_at timestamptz,
      ADD COLUMN shipment_email_sent_at timestamptz;
  `);
};

// Keep fulfillment records when rolling back the application.
exports.down = false;
