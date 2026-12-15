/** Registers modeled bucket photos for each white shirt size, e.g. Z8038 M and L share two views. */
exports.up = pgm => {
  // Serialize registry edits so reruns cannot add duplicate variant/image pairs.
  pgm.sql(`
    LOCK TABLE product_variant_images IN SHARE ROW EXCLUSIVE MODE;
    WITH photos(sku, image_link) AS (
      VALUES
        ('9653', '/api/product-images/9653/1.webp'),
        ('9653', '/api/product-images/9653/2.webp'),
        ('9653', '/api/product-images/9653/3.webp'),
        ('Z8038', '/api/product-images/Z8038/1.webp'),
        ('Z8038', '/api/product-images/Z8038/2.webp')
    )
    INSERT INTO product_variant_images (product_variant_id, image_link)
    SELECT variants.id, photos.image_link
    FROM product_variants AS variants
    JOIN colors ON colors.id = variants.color_id
    JOIN photos ON photos.sku = variants.sku
    WHERE colors.color = 'White'
      AND NOT EXISTS (
        SELECT 1 FROM product_variant_images AS existing
        WHERE existing.product_variant_id = variants.id
          AND existing.image_link = photos.image_link
      );
  `);
};

// Retain registered photos during application rollbacks so existing image URLs keep working.
exports.down = false;
