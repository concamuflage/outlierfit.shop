import type { APIRequestContext } from "@playwright/test";
import { Given, When, Then } from "../support/bdd";
import { authenticate, expect } from "../support/fixtures";
import { password, type Account, type Sandbox } from "../support/sandbox";
import { findMail } from "../support/gmailVerificationClient";
import { assertSender } from "../support/authFlows";
import { StorePage } from "../pages/StorePage";
import { assertPdf } from "../support/orderAssertions";

/** Registers via the real API and verifies the delivered token via API; no fixture inserts or UI auth are used. */
async function registerUser(request: APIRequestContext, sandbox: Sandbox, label: string, baseURL: string): Promise<Account> {
  const email = sandbox.email(true);
  const sentAt = Date.now();
  const signup = await request.post("/api/store/auth/signup", { data: { email, password, firstName: "Referral", lastName: label } });
  expect(signup.status(), `API signup for user ${label} must succeed.`).toBe(201);
  const created = await signup.json();
  expect(created.email).toBe(email);
  expect(Number.isSafeInteger(Number(created.id)) && Number(created.id) > 0).toBe(true);
  const account = { id: Number(created.id), email, password };
  sandbox.users.add(account.id);

  const mail = await findMail(email, "verification", sentAt);
  assertSender(mail);
  const link = new URL(mail.link);
  expect(link.origin).toBe(baseURL);
  expect(link.pathname).toBe("/verify-email");
  expect(link.searchParams.get("email")).toBe(email);
  const token = link.searchParams.get("token");
  expect(token).toBeTruthy();
  const verified = await request.get("/api/store/auth/verify-email", { params: { email, token: token! } });
  expect(verified.status()).toBe(200);
  expect((await verified.json()).message).toBe("Email verified successfully. You can now sign in.");
  return account;
}

/** Creates exactly two API-registered owned accounts; the existing sandbox removes both after pass or failure. */
Given("users A and B are registered and verified through the API", async ({ request, sandbox, state, baseURL }) => {
  state.referrer = await registerUser(request, sandbox, "A", baseURL!);
  state.account = await registerUser(request, sandbox, "B", baseURL!);
  expect(state.account.id).not.toBe(state.referrer.id);
  state.email = state.account.email;
  state.password = state.account.password;
});

/** Reads A's actual generated code using A's independent API cookie jar, never by querying referral_codes directly. */
When("I retrieve user A's referral code through the API", async ({ request, state, baseURL }) => {
  await authenticate(request, state.referrer!);
  const response = await request.get("/api/referrals");
  expect(response.status()).toBe(200);
  const referral = await response.json();
  expect(referral.code).toMatch(/^OF[A-F0-9]{20}$/);
  expect(referral.link).toBe(`${baseURL}/r/${referral.code}`);
  state.referralCode = referral.code;
});

/** Authenticates B with page.request so the browser opens /products with B's real NextAuth session cookies. */
When("I sign in as user B through the API", async ({ page, state }) => {
  await authenticate(page.request, state.account!);
  await page.goto("/products");
  await expect(page.getByTestId("products-filter-all")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
});

/** Waits for B's saved cart, then applies A's code through the actual checkout control and checks its API quote. */
When("I apply user A's referral code at checkout", async ({ page, state }) => {
  await expect(async () => {
    const cart = await page.request.get("/api/cart");
    expect(cart.status()).toBe(200);
    expect((await cart.json()).items).toEqual([expect.objectContaining({ id: state.product!.cartItemId, qty: 1 })]);
  }).toPass({ timeout: 15000 });
  const input = page.getByRole("textbox", { name: "Referral code", exact: true });
  await expect(input).toBeEnabled();
  await input.fill(state.referralCode!);
  const quoteResponse = page.waitForResponse(response => new URL(response.url()).pathname === "/api/referrals"
    && response.request().method() === "POST" && response.request().postDataJSON().referralCode === state.referralCode);
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  const quote = await quoteResponse;
  expect(quote.status()).toBe(200);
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

/** Confirms the real test Session agrees with the UI before any card submission; the buyer is B, never A. */
Then("Stripe should charge $38.94 after the $5.00 referral discount", async ({ state }) => {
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

/** Checks paid Stripe cents, B's owned invoice JSON and the actual downloadable PDF, not a synthetic invoice payload. */
Then("user B's invoice should show user A's referral code, a $5.00 discount, and a $38.94 total", async ({ page, request, state, sandbox }) => {
  const checkout = await state.stripe!.checkout.sessions.retrieve(state.checkout!.id, { expand: ["payment_intent"] });
  expect(checkout.livemode).toBe(false);
  expect(checkout.payment_status).toBe("paid");
  expect(checkout.amount_total).toBe(3894);
  expect(checkout.total_details?.amount_discount).toBe(500);
  expect(typeof checkout.payment_intent).toBe("object");
  if (!checkout.payment_intent || typeof checkout.payment_intent === "string") throw new Error("Paid test session must have an expanded PaymentIntent.");
  expect(checkout.payment_intent.amount_received).toBe(3894);
  const response = await page.request.get(`/api/profile/orders/${state.order!.id}/invoice`);
  expect(response.status()).toBe(200);
  const invoice = await response.json();
  expect(invoice).toMatchObject({ invoiceNumber: state.order!.invoiceNumber, customerEmail: state.account!.email,
    referralCode: state.referralCode, subtotalUsd: 34.99, shippingUsd: 8.95, discountAmountUsd: 5,
    discountCurrency: "usd", totalUsd: 38.94 });
  expect(invoice.items).toEqual([expect.objectContaining({ name: state.product!.name, quantity: 1, unitPriceUsd: 34.99 })]);
  expect(Math.round((invoice.subtotalUsd + invoice.shippingUsd - invoice.discountAmountUsd) * 100)).toBe(3894);
  const pdf = await page.request.get(state.invoiceLink!);
  await assertPdf(pdf);
  // Our renderer emits uncompressed PDF text commands. Check drawn text rather than merely matching a metadata field.
  const content = (await pdf.body()).toString("latin1");
  for (const drawn of ["Referral code", state.referralCode!, "Discount", "-$5.00", "$38.94"]) expect(content).toContain(`(${drawn}) Tj`);
  expect(content).toMatch(/\(Total\) Tj[\s\S]*?\(\$38\.94\) Tj/);
  // The independent request fixture is still A's session; it must not read B's private invoice.
  const forbidden = await request.get(`/api/profile/orders/${state.order!.id}/invoice`);
  expect(forbidden.status()).toBe(404);
  expect((await sandbox.db.query("SELECT qty FROM inventory WHERE variant_id=$1", [state.product!.variantId])).rows[0].qty).toBe(19);
});
