import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { PRODUCT_REVIEW_COMMENT_LIMIT } from "@/lib/product-reviews";
import { canReplyToProductReviews, createProductReview, getProductReviews, replyToProductReview } from "@/lib/server/productReviews";

type ReviewRouteContext = { params: Promise<{ productId: string }> };
const privateResponse = { "Cache-Control": "private, no-store" };

/** Parses a positive PostgreSQL integer ID, e.g. "13" succeeds and "1.3" fails. */
function parseId(value: string | undefined) {
  if (!value || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return id > 0 && id <= 2_147_483_647 ? id : null;
}

/** Reads the verified buyer ID from the session, e.g. session user "60" maps to database user 60. */
async function reviewViewerId() {
  const session = await getServerSession(authOptions);
  return parseId(session?.user?.id);
}

/** Lists public reviews and replies with private purchase and admin permissions for the current viewer. */
export async function GET(request: Request, { params }: ReviewRouteContext) {
  const productId = parseId((await params).productId);
  const page = parseId(new URL(request.url).searchParams.get("page") ?? "1");
  if (!productId || !page) {
    return Response.json({ error: "Invalid product or review page." }, { status: 400 });
  }

  try {
    const userId = await reviewViewerId();
    const reviews = await getProductReviews(productId, userId, page);
    if (!reviews) return Response.json({ error: "Product not found." }, { status: 404 });
    const canReply = await canReplyToProductReviews(userId);
    return Response.json({ ...reviews, canReply }, { headers: privateResponse });
  } catch (error) {
    console.error("get product reviews error:", error);
    return Response.json({ error: "Unable to load reviews." }, { status: 500 });
  }
}

/** Accepts JSON review mutations from the shop, e.g. the public staging origin can differ from the upstream URL. */
function validReviewMutation(request: Request) {
  // Behind the staging proxy, APP_URL can be https://staging.outlierfit.shop while request.url uses an internal port.
  const origin = request.headers.get("origin");
  const appUrl = process.env.APP_URL;
  const configuredOrigin = appUrl && URL.canParse(appUrl) ? new URL(appUrl).origin : null;
  const mediaType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  return request.headers.get("sec-fetch-site") !== "cross-site"
    && (!origin || origin === configuredOrigin || origin === new URL(request.url).origin)
    && mediaType === "application/json";
}

/** Normalizes plain text for both writes, e.g. "  Fits well.  " becomes "Fits well.". */
function parseReviewText(value: unknown) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text && text.length <= PRODUCT_REVIEW_COMMENT_LIMIT && !text.includes("\0") ? text : null;
}

/** Creates a verified-purchase review, e.g. { rating: 5, comment: "Fits well." } returns 201. */
export async function POST(request: Request, { params }: ReviewRouteContext) {
  const productId = parseId((await params).productId);
  if (!productId) return Response.json({ error: "Invalid product." }, { status: 400 });
  if (!validReviewMutation(request)) {
    return Response.json({ error: "Invalid review request." }, { status: 403 });
  }

  try {
    const userId = await reviewViewerId();
    if (!userId) return Response.json({ error: "Sign in to write a review." }, { status: 401 });

    const input = await request.json().catch(() => null);
    const rating = input?.rating;
    const comment = parseReviewText(input?.comment);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return Response.json({ error: "Choose a rating from 1 to 5 stars." }, { status: 400 });
    }
    if (!comment) {
      return Response.json(
        { error: `Enter a review of 1 to ${PRODUCT_REVIEW_COMMENT_LIMIT} characters.` },
        { status: 400 }
      );
    }

    const outcome = await createProductReview(productId, userId, rating, comment);
    if (outcome === "duplicate") {
      return Response.json({ error: "You already reviewed this product." }, { status: 409 });
    }
    if (outcome === "ineligible") {
      return Response.json({ error: "Only customers who purchased this item can leave a review." }, { status: 403 });
    }
    return Response.json({ created: true }, { status: 201 });
  } catch (error) {
    console.error("create product review error:", error);
    return Response.json({ error: "Unable to post your review." }, { status: 500 });
  }
}

/** Publishes an admin reply, e.g. { reviewId: 7, reply: "Thanks for the feedback." } returns the saved reply. */
export async function PATCH(request: Request, { params }: ReviewRouteContext) {
  const productId = parseId((await params).productId);
  if (!productId) return Response.json({ error: "Invalid product." }, { status: 400 });
  if (!validReviewMutation(request)) {
    return Response.json({ error: "Invalid review request." }, { status: 403 });
  }

  try {
    const userId = await reviewViewerId();
    if (!userId) return Response.json({ error: "Sign in to reply to a review." }, { status: 401 });
    if (!await canReplyToProductReviews(userId)) return Response.json({ error: "Forbidden." }, { status: 403 });

    const input = await request.json().catch(() => null);
    const reviewId = typeof input?.reviewId === "number" ? parseId(String(input.reviewId)) : null;
    if (!reviewId) return Response.json({ error: "Invalid review." }, { status: 400 });
    const reply = parseReviewText(input?.reply);
    if (!reply) {
      return Response.json(
        { error: `Enter a reply of 1 to ${PRODUCT_REVIEW_COMMENT_LIMIT} characters.` },
        { status: 400 }
      );
    }

    const outcome = await replyToProductReview(productId, reviewId, reply);
    if (outcome === "missing") return Response.json({ error: "Review not found." }, { status: 404 });
    if (outcome === "duplicate") return Response.json({ error: "This review already has a store reply." }, { status: 409 });
    return Response.json({ reply }, { headers: privateResponse });
  } catch (error) {
    console.error("reply to product review error:", error);
    return Response.json({ error: "Unable to post the reply." }, { status: 500 });
  }
}
