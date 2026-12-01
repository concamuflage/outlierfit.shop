"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useSession } from "next-auth/react";
import { useAuthModal } from "@/components/auth/AuthModalContext";
import {
  PRODUCT_REVIEW_COMMENT_LIMIT,
  PRODUCT_REVIEWS_PER_PAGE,
  type ProductReviewsPage,
} from "@/lib/product-reviews";

const stars = [1, 2, 3, 4, 5];

/** Lets an eligible buyer publish a review, e.g. four stars and "True to size." */
function ReviewForm({ endpoint, onPublished }: { endpoint: string; onPublished: () => void }) {
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  /** Sends the selected rating and comment and preserves the draft if submission fails. */
  async function submitReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!rating || !comment.trim() || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const result = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rating, comment }),
      });
      if (!result.ok) {
        const response = await result.json().catch(() => null);
        setError(response?.error ?? "Unable to post your review. Try again.");
        return;
      }
      onPublished();
    } catch {
      setError("Unable to post your review. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className="rounded-2xl border border-zinc-200 bg-zinc-50 p-4 sm:p-5" onSubmit={submitReview}>
      <h3 className="font-semibold">Write a review</h3>
      <fieldset className="mt-3" disabled={submitting}>
        <legend className="text-sm font-medium">Rating</legend>
        <div className="mt-1 flex gap-1">
          {stars.map((star) => (
            <label key={star} className="relative cursor-pointer">
              <input
                className="peer sr-only"
                type="radio"
                name="rating"
                value={star}
                checked={rating === star}
                onChange={() => setRating(star)}
                required
              />
              <span className="sr-only">{star} {star === 1 ? "star" : "stars"}</span>
              <span
                aria-hidden="true"
                className={`block rounded px-2 py-1 text-2xl peer-focus-visible:outline-2 peer-focus-visible:outline-zinc-900 ${star <= rating ? "text-amber-600" : "text-zinc-500"}`}
              >
                {star <= rating ? "★" : "☆"}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="mt-3 block text-sm font-medium">
        Your review
        <textarea
          className="mt-1 block w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 font-normal"
          rows={4}
          required
          maxLength={PRODUCT_REVIEW_COMMENT_LIMIT}
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          disabled={submitting}
        />
      </label>
      <p className="mt-1 text-xs text-zinc-600">Your rating and comment will be public.</p>
      {error ? <p className="mt-3 text-sm text-red-700" role="alert">{error}</p> : null}
      <button
        className="mt-4 rounded-full bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
        type="submit"
        disabled={submitting || !rating || !comment.trim()}
      >
        {submitting ? "Posting…" : "Post review"}
      </button>
    </form>
  );
}

/** Lets an admin publish a public reply to one review, e.g. "Thanks for the feedback." */
function ReviewReplyForm({ endpoint, reviewId, onSaved }: {
  endpoint: string;
  reviewId: number;
  onSaved: (reply: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  /** Posts the draft and keeps it available if the request fails. */
  async function submitReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reply.trim() || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const result = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reviewId, reply }),
      });
      const response = await result.json().catch(() => null);
      if (!result.ok || typeof response?.reply !== "string") {
        setError(response?.error ?? "Unable to post the reply. Try again.");
        return;
      }
      onSaved(response.reply);
    } catch {
      setError("Unable to post the reply. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const formId = `review-reply-${reviewId}`;
  return (
    <div className="mt-3">
      <button
        type="button"
        aria-controls={formId}
        aria-expanded={open}
        className="text-sm font-medium underline underline-offset-2 disabled:opacity-50"
        disabled={submitting}
        onClick={() => setOpen(!open)}
      >
        {open ? "Cancel reply" : "Reply as store"}
      </button>
      <form id={formId} hidden={!open} className="mt-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4" onSubmit={submitReply}>
        <label className="block text-sm font-medium">
          Public store reply
          <textarea
            className="mt-1 block w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 font-normal"
            rows={3}
            required
            maxLength={PRODUCT_REVIEW_COMMENT_LIMIT}
            value={reply}
            onChange={(event) => setReply(event.target.value)}
            disabled={submitting}
          />
        </label>
        {error ? <p className="mt-2 text-sm text-red-700" role="alert">{error}</p> : null}
        <button
          type="submit"
          className="mt-3 rounded-full bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50"
          disabled={submitting || !reply.trim()}
        >
          {submitting ? "Posting…" : "Post reply"}
        </button>
      </form>
    </div>
  );
}

/** Shows purchase-gated review submission and replaces the form with confirmation after a successful post. */
export default function ProductReviews({ productId }: { productId: number }) {
  const { data: session, status } = useSession();
  const { openLoginModal } = useAuthModal();
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [reviewRequested, setReviewRequested] = useState(false);
  const [publishedViewer, setPublishedViewer] = useState<string>();
  const [response, setResponse] = useState<{ key: string; data: ProductReviewsPage | null }>();
  const endpoint = `/api/products/${productId}/reviews`;
  const viewer = session?.user?.id ?? status;
  const requestKey = `${endpoint}:${page}:${viewer}:${refresh}`;
  const published = publishedViewer === viewer;

  useEffect(() => {
    if (status === "loading") return;
    const controller = new AbortController();

    /** Loads this page for the current session without using an older request's result. */
    async function loadReviews() {
      let data: ProductReviewsPage | null = null;
      try {
        const result = await fetch(`${endpoint}?page=${page}`, { signal: controller.signal });
        if (result.ok) data = await result.json();
      } catch {
        // A canceled request should never replace the reviews for a different page or session.
      }
      if (!controller.signal.aborted) setResponse({ key: requestKey, data });
    }

    void loadReviews();
    return () => controller.abort();
  }, [endpoint, page, requestKey, status]);

  useEffect(() => {
    // The order-history link can arrive before the client has loaded the product and its anchor.
    if (window.location.hash === "#reviews") document.getElementById("reviews")?.scrollIntoView();
  }, []);

  /** Closes the form and loads page 1 so the posted review appears with the updated count. */
  function showPublishedReview() {
    setReviewRequested(false);
    setPublishedViewer(viewer);
    setPage(1);
    setRefresh((current) => current + 1);
  }

  /** Updates the matching review in place, e.g. posting on page 2 keeps the admin on page 2. */
  function showPublishedReply(reviewId: number, reply: string) {
    setResponse((current) => {
      if (current?.key !== requestKey || !current.data) return current;
      return {
        ...current,
        data: {
          ...current.data,
          reviews: current.data.reviews.map((review) => review.id === reviewId ? { ...review, adminReply: reply } : review),
        },
      };
    });
  }

  const loaded = response?.key === requestKey;
  const data = loaded ? response.data : null;
  // A successful post is enough to close review entry for this viewer, even when the refresh omits ownership.
  const hasReviewed = published || data?.hasReviewed;

  return (
    <section id="reviews" aria-labelledby="reviews-heading" className="mt-10 scroll-mt-24 rounded-2xl border border-zinc-200 bg-white p-5 sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="reviews-heading" className="text-2xl font-semibold tracking-tight">Customer reviews</h2>
        {data && !hasReviewed ? (
          <button
            type="button"
            aria-controls="review-action"
            aria-expanded={reviewRequested}
            onClick={() => setReviewRequested(!reviewRequested)}
            className="rounded-full border border-zinc-300 px-4 py-2 text-sm font-medium hover:border-zinc-600 hover:bg-zinc-50"
          >
            Leave a review
          </button>
        ) : null}
      </div>
      {published ? <p className="mt-2 text-sm text-green-800" role="status">Your review was posted.</p> : null}
      {!loaded ? <p className="mt-3 text-sm text-zinc-600" role="status">Loading reviews…</p> : null}
      {loaded && !data ? (
        <div className="mt-3 text-sm text-zinc-700">
          <p role="alert">Unable to load reviews.</p>
          <button type="button" className="mt-2 underline" onClick={() => setRefresh(refresh + 1)}>Try again</button>
        </div>
      ) : null}
      {data ? (
        <>
          <p className="mt-2 text-sm text-zinc-700">
            {data.averageRating === null ? "No reviews yet." : (
              <><span className="font-semibold">{data.averageRating.toFixed(1)} out of 5</span> · {data.count} {data.count === 1 ? "review" : "reviews"}</>
            )}
          </p>
          <div id="review-action">
            {hasReviewed && !published ? <p className="mt-5 text-sm text-zinc-600">You’ve reviewed this product.</p> : null}
            {!hasReviewed && reviewRequested ? (
              <div className="mt-5">
                {data.canReview ? (
                  <ReviewForm endpoint={endpoint} onPublished={showPublishedReview} />
                ) : (
                  <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm text-zinc-700">
                    <p role="status">Only customers who purchased this item can leave a review.</p>
                    {status === "unauthenticated" ? (
                      <button type="button" onClick={openLoginModal} className="mt-2 font-medium text-zinc-900 underline underline-offset-2">
                        Sign in to check your purchase
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            ) : null}
          </div>
          {data.reviews.length > 0 ? (
            <ul className="mt-6 divide-y divide-zinc-200 border-t border-zinc-200">
              {data.reviews.map((review) => (
                <li key={review.id} className="py-4">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="tracking-wider text-amber-700">
                      <span aria-hidden="true">{"★".repeat(review.rating)}{"☆".repeat(5 - review.rating)}</span>
                      <span className="sr-only">{review.rating} out of 5 stars</span>
                    </span>
                    <span className="text-xs font-medium text-zinc-700">Verified purchase</span>
                    <time dateTime={review.createdAt} className="text-xs text-zinc-600">
                      {new Date(review.createdAt).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" })}
                    </time>
                  </div>
                  {/* Render both messages as React text so "<b>Fits well</b>" displays literally. */}
                  <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-sm text-zinc-800">{review.comment}</p>
                  {review.adminReply ? (
                    <div className="mt-3 rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm">
                      <p className="font-semibold">Store reply</p>
                      <p className="mt-1 whitespace-pre-wrap wrap-anywhere text-zinc-800">{review.adminReply}</p>
                    </div>
                  ) : data.canReply ? (
                    <ReviewReplyForm
                      endpoint={endpoint}
                      reviewId={review.id}
                      onSaved={(reply) => showPublishedReply(review.id, reply)}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {page > 1 || data.count > PRODUCT_REVIEWS_PER_PAGE ? (
            <nav aria-label="Review pages" className="mt-2 flex gap-4 text-sm">
              <button type="button" className="underline disabled:opacity-40" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
              <button type="button" className="underline disabled:opacity-40" disabled={data.count <= page * PRODUCT_REVIEWS_PER_PAGE} onClick={() => setPage(page + 1)}>Next</button>
            </nav>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
