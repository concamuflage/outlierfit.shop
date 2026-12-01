import pool from "@/backend/database/pool";
import { PRODUCT_REVIEWS_PER_PAGE, type ProductReviewsPage } from "@/lib/product-reviews";
import { isStoreAdmin } from "@/lib/server/storeAdmin";

/** Authorizes an active, verified account, e.g. ADMIN_EMAILS=admin@example.com enables review replies. */
export async function canReplyToProductReviews(userId: number | null) {
  if (userId === null) return false;
  const result = await pool.query<{ email: string }>(
    "SELECT email FROM users WHERE id = $1 AND email_verified AND deleted_at IS NULL",
    [userId]
  );
  const email = result.rows[0]?.email;
  return Boolean(email && isStoreAdmin(email));
}

// Use the same paid-order check for displaying the form and accepting a review.
// Joining through the purchased variant lets, for example, any paid size of product 13 qualify.
const eligiblePurchase = `EXISTS (
  SELECT 1
  FROM orders o
  JOIN orders_variants item ON item.order_id = o.id
  JOIN product_variants variant ON variant.id = item.variant_id
  JOIN users buyer ON buyer.id = o.user_id
  WHERE o.user_id = $2 AND o.payment_status = 'paid' AND item.quantity > 0
    AND variant.product_id = $1 AND buyer.email_verified AND buyer.deleted_at IS NULL
)`;

/** Returns newest reviews with public staff replies. Page 2 starts after the first 10 reviews. */
export async function getProductReviews(
  productId: number,
  userId: number | null,
  page: number
): Promise<Omit<ProductReviewsPage, "canReply"> | null> {
  const result = await pool.query<Omit<ProductReviewsPage, "canReply">>(`
    WITH visible_reviews AS NOT MATERIALIZED (
      SELECT review.id, review.rating, review.comment, review.created_at AS "createdAt",
        review.admin_reply AS "adminReply"
      FROM product_reviews review
      JOIN users buyer ON buyer.id = review.user_id AND buyer.deleted_at IS NULL
      WHERE review.product_id = $1
    )
    SELECT
      COALESCE((
        SELECT json_agg(page_review ORDER BY page_review.id DESC)
        FROM (
          SELECT * FROM visible_reviews ORDER BY id DESC LIMIT ${PRODUCT_REVIEWS_PER_PAGE} OFFSET $3
        ) page_review
      ), '[]'::json) AS reviews,
      (SELECT count(*)::integer FROM visible_reviews) AS count,
      (SELECT avg(rating)::float8 FROM visible_reviews) AS "averageRating",
      ${eligiblePurchase} AS "canReview",
      EXISTS (SELECT 1 FROM product_reviews WHERE product_id = $1 AND user_id = $2) AS "hasReviewed"
    FROM products
    WHERE id = $1
  `, [productId, userId, (page - 1) * PRODUCT_REVIEWS_PER_PAGE]);

  return result.rows[0] ?? null;
}

/** Publishes one reply for a visible review, binding text such as "We're glad it fits." as a SQL parameter. */
export async function replyToProductReview(productId: number, reviewId: number, reply: string) {
  const result = await pool.query<{ found: boolean; saved: boolean }>(`
    WITH visible_review AS (
      SELECT review.id FROM product_reviews review
      JOIN users buyer ON buyer.id = review.user_id AND buyer.deleted_at IS NULL
      WHERE review.id = $2 AND review.product_id = $1
    ), replied AS (
      UPDATE product_reviews
      SET admin_reply = $3
      WHERE id IN (SELECT id FROM visible_review) AND admin_reply IS NULL
      RETURNING id
    )
    SELECT EXISTS (SELECT 1 FROM visible_review) AS found, EXISTS (SELECT 1 FROM replied) AS saved
  `, [productId, reviewId, reply]);

  const { found, saved } = result.rows[0];
  if (saved) return "saved";
  return found ? "duplicate" : "missing";
}

/** Publishes an eligible review once, binding the comment separately from SQL, e.g. "It's true to size." */
export async function createProductReview(productId: number, userId: number, rating: number, comment: string) {
  const result = await pool.query<{ eligible: boolean; created: boolean }>(`
    WITH purchase AS (
      SELECT ${eligiblePurchase} AS eligible
    ),
    inserted AS (
      INSERT INTO product_reviews (product_id, user_id, rating, comment)
      SELECT $1, $2, $3, $4 FROM purchase WHERE eligible
      ON CONFLICT (product_id, user_id) DO NOTHING
      RETURNING id
    )
    SELECT eligible, EXISTS (SELECT 1 FROM inserted) AS created FROM purchase
  `, [productId, userId, rating, comment]);

  const { eligible, created } = result.rows[0];
  if (created) return "created";
  return eligible ? "duplicate" : "ineligible";
}
