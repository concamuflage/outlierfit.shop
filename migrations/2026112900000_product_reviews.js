/** Creates product reviews, e.g. a buyer can save one 5-star review for product 13 across all sizes and orders. */
exports.up = pgm => {
  pgm.sql(`
    CREATE TABLE product_reviews (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      product_id integer NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
      comment text NOT NULL CHECK (comment ~ '[^[:space:]]' AND char_length(comment) <= 2000),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (product_id, user_id)
    );
    CREATE INDEX product_reviews_product_latest_idx ON product_reviews(product_id, id DESC);
    CREATE INDEX product_reviews_user_idx ON product_reviews(user_id);
    CREATE INDEX orders_paid_user_review_idx ON orders(user_id) WHERE payment_status = 'paid';
  `);
};

// Preserve published reviews when rolling back the application.
exports.down = false;
