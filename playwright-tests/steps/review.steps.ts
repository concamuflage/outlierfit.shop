import type { Page } from "@playwright/test";
import { Given, When, Then, type ScenarioState } from "../support/bdd";
import { authenticate, expect } from "../support/fixtures";
import { password } from "../support/sandbox";
import { requiredEnvValue } from "../support/testEnv";

/** Finds the account registered for this scenario, e.g. A and B have separate IDs and sessions. */
function reviewCustomer(state: ScenarioState, label: string) {
  const account = state.reviewCustomers?.get(label);
  if (!account) throw new Error(`Review customer ${label} has not been created.`);
  return account;
}

/** Opens a fresh browser session for the requested customer and checks its exact account ID. */
async function signInReviewer(page: Page, state: ScenarioState, label: string) {
  await page.context().clearCookies();
  await authenticate(page.request, reviewCustomer(state, label));
}

/** Scopes assertions to the public Customer reviews section on the product page. */
function reviews(page: Page) {
  return page.getByRole("region", { name: "Customer reviews", exact: true });
}

/** Finds the review card by its exact comment, e.g. "Great fit and fabric." */
function reviewCard(page: Page, comment: string) {
  return reviews(page).getByRole("listitem").filter({ has: page.getByText(comment, { exact: true }) });
}

/** Reloads the product after a purchase or session change so review eligibility is fetched again. */
async function openReviewProduct(page: Page, productId: number) {
  const productPath = `/products/${productId}`;
  if (new URL(page.url()).pathname === productPath) {
    await page.reload();
  } else {
    await page.goto(`${productPath}#reviews`);
  }
}

/** Creates a private product and verifies the review API is ready before starting customer flows. */
Given("a private product is available for review", async ({ request, sandbox, state }) => {
  state.product = await sandbox.product();
  const response = await request.get(`/api/products/${state.product.id}/reviews`);
  expect(response.status(), "Review API must be ready. Check the app's database migrations and server log.").toBe(200);
});

/** Registers a fresh account over HTTP and verifies only that owned account in PostgreSQL. */
Given("review customer {word} is created through the signup API", async ({ request, sandbox, state }, label: string) => {
  const email = sandbox.email();
  const response = await request.post("/api/store/auth/signup", { data: { email, password } });
  expect(response.status()).toBe(201);
  const registered = await response.json();
  expect(registered.email).toBe(email);
  const id = Number(registered.id);
  expect(Number.isSafeInteger(id) && id > 0).toBe(true);

  const account = { id, email, password };
  sandbox.users.add(id);
  await sandbox.markEmailVerified(account);
  state.reviewCustomers ??= new Map();
  state.reviewCustomers.set(label, account);
});

/** Signs in through real NextAuth credentials before opening the product page. */
When("I sign in as review customer {word}", async ({ page, state }, label: string) => {
  await signInReviewer(page, state, label);
});

/** Opens the product review control as the signed-in customer. */
When("I try to leave a review for the product", async ({ page, state }) => {
  await openReviewProduct(page, state.product!.id);
  await reviews(page).getByRole("button", { name: "Leave a review", exact: true }).click();
});

/** Confirms the UI blocks review entry and the API independently rejects a valid-looking review with 403. */
Then("customer {word} cannot review the unpurchased product", async ({ page, state }, label: string) => {
  const session = await page.request.get("/api/auth/session");
  expect((await session.json()).user?.id).toBe(String(reviewCustomer(state, label).id));
  const section = reviews(page);
  await expect(section.getByText("Only customers who purchased this item can leave a review.", { exact: true })).toBeVisible();
  await expect(section.getByRole("textbox", { name: "Your review" })).toHaveCount(0);
  const response = await page.request.post(`/api/products/${state.product!.id}/reviews`, {
    data: { rating: 5, comment: "This customer has not purchased the product." },
  });
  expect(response.status()).toBe(403);
  await expect(section.getByText("No reviews yet.", { exact: true })).toBeVisible();
});

/** Purchases one unit through local mock checkout and confirms the customer's order is paid. */
When("review customer {word} buys the product", async ({ page, sandbox, state }, label: string) => {
  await signInReviewer(page, state, label);
  const account = reviewCustomer(state, label);
  const product = state.product!;
  const shipping = await sandbox.address(account, "shipping", "Review Test Shipping");
  const billing = await sandbox.address(account, "billing", "Review Test Billing");
  const response = await page.request.post("/api/orders/mock-payment", { data: {
    subtotalUsd: product.price, shippingUsd: 8.95, totalUsd: product.price + 8.95, shippingMethod: "USPS",
    shippingAddressId: shipping, billingAddressId: billing,
    items: [{ cartItemId: product.cartItemId, quantity: 1, unitPriceUsd: product.price }],
  } });
  expect(response.status()).toBe(200);
  const { orderId } = await response.json();
  expect(Number.isSafeInteger(Number(orderId)) && Number(orderId) > 0).toBe(true);
  const orders = await page.request.get("/api/profile/orders");
  expect(orders.status()).toBe(200);
  expect(await orders.json()).toContainEqual(expect.objectContaining({
    id: Number(orderId), paymentStatus: "paid",
    items: [expect.objectContaining({ productId: product.id, quantity: 1 })],
  }));
});

/** Posts through the keyboard-accessible rating form and checks that the refreshed review replaces the entry controls. */
When("review customer {word} posts a {int}-star review {string}", async ({ page, state }, label: string, rating: number, comment: string) => {
  await signInReviewer(page, state, label);
  await openReviewProduct(page, state.product!.id);
  const section = reviews(page);
  await section.getByRole("button", { name: "Leave a review", exact: true }).click();
  const star = section.getByRole("radio", { name: `${rating} ${rating === 1 ? "star" : "stars"}`, exact: true });
  await star.focus();
  await star.press("Space");
  await expect(star).toBeChecked();
  await section.getByRole("textbox", { name: "Your review" }).fill(comment);
  const [response] = await Promise.all([
    page.waitForResponse(result => result.request().method() === "POST"
      && new URL(result.url()).pathname === `/api/products/${state.product!.id}/reviews`),
    section.getByRole("button", { name: "Post review", exact: true }).click(),
  ]);
  expect(response.status()).toBe(201);
  await expect(section.getByText("Your review was posted.", { exact: true })).toBeVisible();
  await expect(section.getByText(comment, { exact: true })).toBeVisible();
  await expect(section.getByRole("button", { name: "Leave a review", exact: true })).toBeHidden();
  await expect(section.getByText("Only customers who purchased this item can leave a review.", { exact: true })).toBeHidden();
});

/** Reloads as a guest and checks the rounded mean and count, e.g. 5, 4, and 2 display 3.7 out of 5. */
Then("the public review section shows an average of {string} from {int} reviews", async ({ page, state }, average: string, count: number) => {
  await page.context().clearCookies();
  await openReviewProduct(page, state.product!.id);
  const section = reviews(page);
  const rating = section.getByText(`${average} out of 5`, { exact: true });
  await expect(rating).toBeVisible();
  await expect(rating.locator("..")).toHaveText(`${average} out of 5 · ${count} reviews`);
  await expect(section.getByRole("listitem")).toHaveCount(count);
});

/** Checks a comment and its own rating within the same review card, including the verified purchase label. */
Then("the review {string} is displayed with {int} stars", async ({ page }, comment: string, rating: number) => {
  const card = reviewCard(page, comment);
  await expect(card).toBeVisible();
  await expect(card.getByText(`${rating} out of 5 stars`, { exact: true })).toBeVisible();
  await expect(card.getByText("Verified purchase", { exact: true })).toBeVisible();
});

/** Signs in with the local test admin's ADMIN_PASSWORD and replies to the scenario's review. */
When("the review admin replies {string} to {string}", async ({ page, sandbox, state }, reply: string, comment: string) => {
  const email = requiredEnvValue("TEST_REFERRAL_ADMIN_EMAIL").trim().toLowerCase();
  const admins = await sandbox.db.query(
    "SELECT id FROM users WHERE email = $1 AND email_verified AND deleted_at IS NULL",
    [email],
  );
  expect(admins.rowCount, "Use an existing verified local test admin.").toBe(1);
  await page.context().clearCookies();
  await authenticate(page.request, { id: admins.rows[0].id, email, password: requiredEnvValue("ADMIN_PASSWORD") });

  const productId = state.product!.id;
  const endpoint = `/api/products/${productId}/reviews`;
  const eligibility = await page.request.get(endpoint);
  expect(eligibility.status()).toBe(200);
  expect((await eligibility.json()).canReply, "The test admin must be allowed to reply to reviews.").toBe(true);

  await openReviewProduct(page, productId);
  const card = reviewCard(page, comment);
  await card.getByRole("button", { name: "Reply as store", exact: true }).click();
  await card.getByRole("textbox", { name: "Public store reply", exact: true }).fill(reply);
  const [response] = await Promise.all([
    page.waitForResponse(result => result.request().method() === "PATCH" && new URL(result.url()).pathname === endpoint),
    card.getByRole("button", { name: "Post reply", exact: true }).click(),
  ]);
  expect(response.status()).toBe(200);
  await expect(card.getByText(reply, { exact: true })).toBeVisible();
});

/** Reloads without the admin session and verifies the persisted reply is public and attached to the right review. */
Then("a guest can see the store reply {string} under {string}", async ({ page, state }, reply: string, comment: string) => {
  await page.context().clearCookies();
  await openReviewProduct(page, state.product!.id);
  const card = reviewCard(page, comment);
  await expect(card.getByText("Store reply", { exact: true })).toBeVisible();
  await expect(card.getByText(reply, { exact: true })).toBeVisible();
});
