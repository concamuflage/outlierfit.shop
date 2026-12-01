export const PRODUCT_REVIEW_COMMENT_LIMIT = 2000;
export const PRODUCT_REVIEWS_PER_PAGE = 10;

export type ProductReview = {
  id: number;
  rating: number;
  comment: string;
  createdAt: string;
  adminReply: string | null;
};

export type ProductReviewsPage = {
  reviews: ProductReview[];
  count: number;
  averageRating: number | null;
  canReview: boolean;
  hasReviewed: boolean;
  canReply: boolean;
};
