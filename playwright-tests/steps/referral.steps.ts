import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { request as apiRequest, type Page } from "@playwright/test";
import { Given, When, Then } from "../support/bdd";
import { authenticate, expect } from "../support/fixtures";
import type { Product } from "../support/sandbox";
import { StorePage } from "../pages/StorePage";
import { assertPdf } from "../support/orderAssertions";
import { requiredEnvValue } from "../support/testEnv";

// Invoice reads can recover from one connection reset. Checkout and payment submissions have separate limits.
const invoiceReadOptions = { timeout: 30_000, maxRetries: 1 };

/** Creates two verified fixtures without signup mail. Buyer B has a Gmail alias for Stripe invoice delivery. */
Given("users A and B are verified disposable customers", async ({ sandbox, state }) => {
  state.referrer = await sandbox.account();
  state.account = await sandbox.account({ mail: true });
  expect(state.account.id).not.toBe(state.referrer.id);
  state.email = state.account.email;
  state.password = state.account.password;
});

/** Seeds referrer A for the credit-spending test and leaves B's browser signed out. */
Given("user A is a verified disposable customer", async ({ sandbox, state }) => {
  state.referrer = await sandbox.account({ mail: true });
});

/** Reads A's code and matching share link from A's independent, authenticated API session. */
When(/^I retrieve user A's referral (?:code|link) through the API$/, async ({ request, state, baseURL }) => {
  await authenticate(request, state.referrer!);
  const response = await request.get("/api/referrals");
  expect(response.status()).toBe(200);
  const referral = await response.json();
  expect(referral.code).toMatch(/^OF[A-F0-9]{20}$/);
  expect(referral.link).toBe(`${baseURL}/r/${referral.code}`);
  state.referralCode = referral.code;
  state.referralLink = referral.link;
});

/** Captures A's real referral cookie while signed out, then seeds B without sending verification mail. */
When("user B follows the referral link as a guest", async ({ page, sandbox, state }) => {
  await page.goto(state.referralLink!);
  await expect(page).toHaveURL(/\/products$/);
  state.account = await sandbox.account({ mail: true });
  expect(state.account.id).not.toBe(state.referrer!.id);
  state.email = state.account.email;
  state.password = state.account.password;
});

/** Authenticates B with page.request so the browser opens /products with B's real NextAuth session cookies. */
When("I sign in as user B through the API", async ({ page, state }) => {
  await authenticate(page.request, state.account!);
  await page.goto("/products");
  await expect(page.getByTestId("products-filter-all")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
});

/** Waits for the server cart to contain exactly one owned item before the browser requests a referral quote. */
async function waitForSavedReferralCart(page: Page, product: Product) {
  await expect(async () => {
    const cart = await page.request.get("/api/cart");
    expect(cart.status()).toBe(200);
    expect((await cart.json()).items).toEqual([expect.objectContaining({ id: product.cartItemId, qty: 1 })]);
  }).toPass({ timeout: 15000 });
}

/** Waits before opening the cart, since a captured code quotes automatically on first render. */
When("I wait for the test item to be saved in the cart", async ({ page, state }) => {
  await waitForSavedReferralCart(page, state.product!);
});

/** Checks the existing checkout field already contains A's code without typing or clicking Apply. */
Then("user A's referral code should be filled in automatically", async ({ page, state }) => {
  await expect(page.getByRole("textbox", { name: "Referral code", exact: true })).toHaveValue(state.referralCode!);
});

/** Applies A's code through checkout and reports rejected quotes, e.g. a 403 includes the API's origin error. */
When("I apply user A's referral code at checkout", async ({ page, state }) => {
  await waitForSavedReferralCart(page, state.product!);
  const input = page.getByRole("textbox", { name: "Referral code", exact: true });
  await expect(input).toBeEnabled();
  await input.fill(state.referralCode!);
  const quoteResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/referrals"
    && response.request().method() === "POST" && response.request().postDataJSON().referralCode === state.referralCode);
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  const quote = await quoteResponse;
  expect(quote.status(), await quote.text()).toBe(200);
  expect(await quote.json()).toMatchObject({ subtotalCents: 3499, discountCents: 500, creditCents: 0, totalDiscountCents: 500 });
});

/** Checks all UI money values independently, e.g. 3499 + 895 - 500 = 3894 cents. */
Then("the referral checkout total should be $38.94 including the $5.00 discount", async ({ page, state }) => {
  expect(state.subtotal).toBe(3499);
  const store = new StorePage(page);
  await expect.poll(() => store.money("cart-summary-order-total")).toBe(3894);
  expect(await store.money("cart-summary-subtotal")).toBe(3499);
  expect(await store.money("cart-summary-shipping")).toBe(895);
  await expect(page.getByText("Referral discount", { exact: true }).first().locator("..")).toHaveText(/Referral discount\s*-\$5\.00/);
});

/** Before card submission, checks the signed-in buyer and 4394 minus 500 cents on either real test Session. */
Then(/^Stripe should charge \$38\.94 after the \$5\.00 (?:referral discount|store credit)$/, async ({ state }) => {
  expect(state.checkout!.livemode).toBe(false);
  expect(state.checkout!.client_reference_id).toBe(String(state.account!.id));
  expect(state.checkout!.currency).toBe("usd");
  expect(state.checkout!.amount_subtotal).toBe(4394);
  expect(state.checkout!.total_details?.amount_discount).toBe(500);
  expect(state.checkout!.amount_total).toBe(3894);
});

/** Checks that fulfillment consumed B's hold, e.g. an older server can record payment but leave the hold reserved. */
Then("the paid order should be linked to the consumed referral", async ({ sandbox, state, baseURL }) => {
  const result = await sandbox.db.query(
    "SELECT state, order_id::text AS order_id FROM referral_checkouts WHERE stripe_session_id = $1 AND user_id = $2",
    [state.checkout!.id, state.account!.id],
  );
  expect(result.rows, `The paid order exists but its referral was not consumed. For local runs, check that Stripe CLI forwards only to ${baseURL}/api/stripe/webhook, not another server sharing the database.`)
    .toEqual([{ state: "consumed", order_id: String(state.order!.id) }]);
});

/** Opens Referrals after profile data loads, including after a full reload resets the selection. */
async function openReferrals(page: Page) {
  await page.getByRole("button", { name: /^Referrals\b/ }).click({ timeout: 30_000 });
  return page.getByRole("region", { name: "Referrals", exact: true });
}

/** Clears B's browser session and cart storage before opening A's profile with an API-authenticated session. */
When("I switch to user A through API login and open Referrals", async ({ page, state }) => {
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.goto("about:blank");
  await page.context().clearCookies();
  state.account = state.referrer!;
  state.email = state.account.email;
  state.password = state.account.password;
  state.product = undefined;
  state.subtotal = 0;
  await authenticate(page.request, state.account);
  await page.goto("/profile");
  await openReferrals(page);
});

/** Reads the visible balance, e.g. $0.00 before delivery and $5.00 after the return window. */
Then(/^user A should see (\$\d+\.\d{2}) in available store credit$/, async ({ page }, amount: string) => {
  const section = page.getByRole("region", { name: "Referrals", exact: true });
  const balance = section.getByText("Store credit", { exact: true }).locator("..").locator("dd");
  await expect(balance).toHaveText(amount);
});

/** Uses the admin's ADMIN_PASSWORD to record delivery for B's Stripe test order 31 days ago. */
When("the admin records a qualifying delivery for user B's order through the API", async ({ sandbox, state, baseURL }) => {
  const orderId = state.order!.id;
  const checkout = state.checkout!;
  const buyerId = Number(checkout.client_reference_id);
  const referrerId = state.referrer!.id;
  expect(checkout.livemode).toBe(false);
  expect(checkout.id).toMatch(/^cs_test_/);
  expect(sandbox.users.has(buyerId)).toBe(true);
  expect(buyerId).not.toBe(referrerId);
  const email = requiredEnvValue("TEST_REFERRAL_ADMIN_EMAIL").trim().toLowerCase();
  const admins = await sandbox.db.query("SELECT id FROM users WHERE email=$1 AND email_verified=true AND deleted_at IS NULL", [email]);
  expect(admins.rowCount, "Use an existing verified local test admin.").toBe(1);
  expect(sandbox.users.has(admins.rows[0].id)).toBe(false);
  const admin = await apiRequest.newContext({ baseURL });
  try {
    await authenticate(admin, { id: admins.rows[0].id, email, password: requiredEnvValue("ADMIN_PASSWORD") });
    expect((await admin.get("/api/admin/referrals")).status(), "The test admin must be in DEV_ADMIN_EMAILS.").toBe(200);
    // Delivery cannot precede payment. Keep eligibility and delivery changes inside the real admin API.
    const { rows } = await sandbox.db.query(`UPDATE orders o SET paid_at=now()-interval '32 days'
      FROM referral_rewards r
      WHERE o.id=$1 AND o.user_id=$2 AND o.payment_provider='stripe' AND o.payment_reference=$3
        AND o.payment_status='paid' AND o.delivered_at IS NULL
        AND r.order_id=o.id AND r.referee_id=$2 AND r.referrer_id=$4
      RETURNING o.paid_at+interval '1 day' AS "deliveredAt"`, [orderId, buyerId, checkout.id, referrerId]);
    expect(rows).toHaveLength(1);
    const delivery = await admin.post("/api/admin/referrals", {
      data: { orderId, action: "delivered", deliveredAt: rows[0].deliveredAt.toISOString(), note: "Playwright store-credit fixture" },
    });
    expect(delivery.status(), await delivery.text()).toBe(200);
  } finally {
    await admin.dispose();
  }
});

/** Reloads A's profile so the UI must fetch the updated credit independently. */
When("user A reloads their profile and opens Referrals", async ({ page }) => {
  await page.reload();
  await openReferrals(page);
});

/** Applies $5.00 through the credit checkbox without entering any referral code on A's order. */
When("user A applies the $5.00 store credit at checkout", async ({ page, state }) => {
  await waitForSavedReferralCart(page, state.product!);
  const code = page.getByRole("textbox", { name: "Referral code", exact: true });
  await expect(code).toHaveValue("");
  const credit = page.getByRole("checkbox", { name: "Use store credit ($5.00 available)", exact: true });
  await expect(credit).toBeEnabled();
  await expect(credit).not.toBeChecked();
  await credit.check();
});

/** Checks the cart arithmetic and the actual $5 credit line before opening Stripe Checkout. */
Then("the store-credit checkout total should be $38.94", async ({ page, state }) => {
  expect(state.subtotal).toBe(3499);
  const store = new StorePage(page);
  await expect.poll(() => store.money("cart-summary-order-total")).toBe(3894);
  expect(await store.money("cart-summary-subtotal")).toBe(3499);
  expect(await store.money("cart-summary-shipping")).toBe(895);
  const summary = page.getByRole("heading", { name: "Order summary", exact: true }).locator("..");
  const appliedCredit = summary.getByText("Store credit", { exact: true }).locator("..").filter({ hasText: "-$5.00" });
  await expect(appliedCredit).toBeVisible();
  await expect(summary.getByText("Referral discount", { exact: true }).locator("..").filter({ hasText: "-$5.00" })).toHaveCount(0);
});

/** Keeps local PDFs outside Playwright's output folder, e.g. referral-invoice-order-111-<uuid>.pdf. */
async function saveLocalInvoice(baseURL: string | undefined, orderId: number, pdf: Buffer) {
  if (process.env.CI || !baseURL || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname)) return;

  const directory = resolve(__dirname, "../../.local/playwright-invoices");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const filename = resolve(directory, `referral-invoice-order-${Number(orderId)}-${randomUUID()}.pdf`);
  await writeFile(filename, pdf, { flag: "wx", mode: 0o600 });
  console.log(`Saved referral invoice: ${filename}`);
}

/** Checks B's $38.94 payment and both invoice formats, allowing a slow invoice read to complete. */
Then("user B's invoice should show user A's referral code, a $5.00 discount, and a $38.94 total", async ({ page, request, state, sandbox, baseURL }) => {
  const checkout = await state.stripe!.checkout.sessions.retrieve(state.checkout!.id, { expand: ["payment_intent"] });
  expect(checkout.livemode).toBe(false);
  expect(checkout.payment_status).toBe("paid");
  expect(checkout.amount_total).toBe(3894);
  expect(checkout.total_details?.amount_discount).toBe(500);
  expect(typeof checkout.payment_intent).toBe("object");
  if (!checkout.payment_intent || typeof checkout.payment_intent === "string") throw new Error("Paid test session must have an expanded PaymentIntent.");
  expect(checkout.payment_intent.amount_received).toBe(3894);
  const pdf = await page.request.get(state.invoiceLink!, invoiceReadOptions);
  await assertPdf(pdf);
  const pdfBytes = await pdf.body();
  // Keep the exact download even if a subsequent invoice assertion fails.
  await saveLocalInvoice(baseURL, state.order!.id, pdfBytes);
  const response = await page.request.get(`/api/profile/orders/${state.order!.id}/invoice`, invoiceReadOptions);
  expect(response.status()).toBe(200);
  const invoice = await response.json();
  expect(invoice).toMatchObject({ invoiceNumber: state.order!.invoiceNumber, customerEmail: state.account!.email,
    referralCode: state.referralCode, subtotalUsd: 34.99, shippingUsd: 8.95, discountAmountUsd: 5,
    discountCurrency: "usd", totalUsd: 38.94 });
  expect(invoice.items).toEqual([expect.objectContaining({ name: state.product!.name, quantity: 1, unitPriceUsd: 34.99 })]);
  expect(Math.round((invoice.subtotalUsd + invoice.shippingUsd - invoice.discountAmountUsd) * 100)).toBe(3894);
  // Our renderer emits uncompressed PDF text commands. Check drawn text rather than merely matching a metadata field.
  const content = pdfBytes.toString("latin1");
  for (const drawn of ["Referral code", state.referralCode!, "Discount", "-$5.00", "$38.94"]) expect(content).toContain(`(${drawn}) Tj`);
  expect(content).toMatch(/\(Total\) Tj[\s\S]*?\(\$38\.94\) Tj/);
  // The independent request fixture is still A's session; it must not read B's private invoice.
  const forbidden = await request.get(`/api/profile/orders/${state.order!.id}/invoice`, invoiceReadOptions);
  expect(forbidden.status()).toBe(404);
  expect((await sandbox.db.query("SELECT qty FROM inventory WHERE variant_id=$1", [state.product!.variantId])).rows[0].qty).toBe(19);
});

/** Reads both invoice formats and checks A spent $5.00 in store credit, leaving a $38.94 total. */
Then("user A's invoice should reflect the $5.00 store credit and a $38.94 total", async ({ page, state, sandbox, baseURL }) => {
  const user = state.referrer!;
  const order = state.order!;
  const checkout = await state.stripe!.checkout.sessions.retrieve(state.checkout!.id, { expand: ["payment_intent"] });
  expect(checkout).toMatchObject({
    livemode: false, payment_status: "paid", client_reference_id: String(user.id),
    amount_total: 3894, payment_intent: { amount_received: 3894 },
  });
  const { rows } = await sandbox.db.query(`SELECT state, code, discount_cents, credit_cents
    FROM referral_checkouts WHERE order_id=$1 AND user_id=$2 AND stripe_session_id=$3`, [order.id, user.id, checkout.id]);
  expect(rows).toEqual([{ state: "consumed", code: null, discount_cents: 0, credit_cents: 500 }]);
  const pdf = await page.request.get(state.invoiceLink!, invoiceReadOptions);
  await assertPdf(pdf);
  const pdfBytes = await pdf.body();
  await saveLocalInvoice(baseURL, order.id, pdfBytes);
  const response = await page.request.get(`/api/profile/orders/${order.id}/invoice`, invoiceReadOptions);
  expect(response.status()).toBe(200);
  expect(await response.json()).toMatchObject({
    invoiceNumber: order.invoiceNumber, customerEmail: user.email, referralCode: null,
    subtotalUsd: 34.99, shippingUsd: 8.95, discountAmountUsd: 5, discountCurrency: "usd", totalUsd: 38.94,
    items: [{ name: state.product!.name, quantity: 1, unitPriceUsd: 34.99 }],
  });
  // The current PDF labels all deductions "Discount"; the consumed checkout above distinguishes true store credit.
  const content = pdfBytes.toString("latin1");
  expect(content).toMatch(/\(Discount\) Tj[\s\S]*?\(-\$5\.00\) Tj/);
  expect(content).toMatch(/\(Total\) Tj[\s\S]*?\(\$38\.94\) Tj/);
  expect(content).not.toContain("(Referral code) Tj");
  const balance = await page.request.get("/api/referrals");
  expect(balance.status()).toBe(200);
  expect(await balance.json()).toMatchObject({ balanceCents: 0, reservedCents: 0 });
});
