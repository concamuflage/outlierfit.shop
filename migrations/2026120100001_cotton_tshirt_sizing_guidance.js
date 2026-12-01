/** Adds Z8038 fit guidance, e.g. size M is recommended for men 5'3"–5'5" with an average build. */
exports.up = pgm => {
  // Preserve existing descriptions and avoid duplicating the guidance when applied again.
  pgm.sql(`
    UPDATE products AS p
    SET description = COALESCE(NULLIF(BTRIM(p.description), '') || E'\n\n', '') || sizing.text
    FROM (
      SELECT $guidance$- M: Recommended for men 5'3"–5'5" tall with an average build.
- L: Recommended for men 5'5"–5'7" tall with an average build.

If you know your body measurements, we recommend comparing them with the garment measurements to ensure the best fit.$guidance$::text AS text
    ) AS sizing
    WHERE EXISTS (
      SELECT 1 FROM product_variants
      WHERE product_variants.product_id = p.id
        AND product_variants.sku = 'Z8038'
    )
      AND STRPOS(COALESCE(p.description, ''), sizing.text) = 0;
  `);
};

// Retain customer sizing guidance when rolling back application code.
exports.down = false;
