/** Renames SKU Z8038's product from "Cotton Short Sleeve T-Shirt" to "Cotton T-shirt". */
exports.up = pgm => {
  pgm.sql(`
    UPDATE products
    SET name = 'Cotton T-shirt'
    WHERE name = 'Cotton Short Sleeve T-Shirt'
      AND EXISTS (
        SELECT 1 FROM product_variants
        WHERE product_variants.product_id = products.id
          AND product_variants.sku = 'Z8038'
      );
  `);
};

// Keep the requested catalog name when rolling back application code.
exports.down = false;
