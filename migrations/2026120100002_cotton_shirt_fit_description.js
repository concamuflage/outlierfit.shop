/** Moves the new fit guidance to shirt SKU 9653 and restores Z8038's previous description. */
exports.up = pgm => {
  // Restore the T-shirt only when it has the misplaced copy; e.g. unrelated catalog edits stay intact.
  pgm.sql(`
    WITH guidance AS (
      SELECT
        $tshirt$- M: Recommended for men 5'3"–5'5" tall with an average build.
- L: Recommended for men 5'5"–5'7" tall with an average build.

If you know your body measurements, we recommend comparing them with the garment measurements to ensure the best fit.$tshirt$::text AS tshirt,
        $shirt$- M: Recommended for Asian men 5'3"–5'5" tall with an average build (110–132 lb or 50–60 kg).
- L: Recommended for Asian men 5'5"–5'7" tall with an average build (132–154 lb or 60–70 kg).

If you know your body measurements, we recommend comparing them with the garment measurements to ensure the best fit.$shirt$::text AS shirt
    )
    UPDATE products AS p
    SET description = CASE
      WHEN EXISTS (
        SELECT 1 FROM product_variants
        WHERE product_variants.product_id = p.id AND product_variants.sku = '9653'
      ) THEN guidance.shirt
      ELSE guidance.tshirt
    END
    FROM guidance
    WHERE EXISTS (
      SELECT 1 FROM product_variants
      WHERE product_variants.product_id = p.id AND product_variants.sku = '9653'
    ) OR (
      p.description = guidance.shirt
      AND EXISTS (
        SELECT 1 FROM product_variants
        WHERE product_variants.product_id = p.id AND product_variants.sku = 'Z8038'
      )
    );
  `);
};

// Keep the corrected product descriptions when rolling back application code.
exports.down = false;
