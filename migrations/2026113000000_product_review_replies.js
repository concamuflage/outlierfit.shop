/** Adds a public reply to reviews, e.g. an existing review starts with admin_reply set to NULL. */
exports.up = pgm => {
  pgm.sql(`
    ALTER TABLE product_reviews ADD COLUMN admin_reply text
      CHECK (admin_reply ~ '[^[:space:]]' AND char_length(admin_reply) <= 2000);
  `);
};

// Keep published replies when rolling back the application.
exports.down = false;
