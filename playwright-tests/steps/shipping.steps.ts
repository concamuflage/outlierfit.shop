import type { Page } from "@playwright/test";
import { assertSender } from "../support/authFlows";
import { Given, Then, When, type ScenarioState } from "../support/bdd";
import { authenticate, expect } from "../support/fixtures";
import { findMail } from "../support/gmailVerificationClient";
import { requiredEnvValue } from "../support/testEnv";

/** Finds the dashboard row for the scenario's order, e.g. #42. */
function orderRow(page: Page, state: ScenarioState) {
  return page.getByRole("row").filter({ has: page.getByText(`#${state.order!.id}`, { exact: true }) });
}

/** Seeds a verified buyer with a unique Gmail alias and creates a real unshipped order via mock checkout. */
Given("a new customer places an order through the API", async ({ page, sandbox, state }) => {
  const buyer = await sandbox.account({ mail: true });
  const product = await sandbox.product();
  const shippingAddressId = await sandbox.address(buyer, "shipping", "Shipping Test Customer");
  const billingAddressId = await sandbox.address(buyer, "billing", "Shipping Test Customer");
  await authenticate(page.request, buyer);
  const response = await page.request.post("/api/orders/mock-payment", {
    data: {
      subtotalUsd: product.price,
      shippingUsd: 8.95,
      totalUsd: product.price + 8.95,
      shippingMethod: "USPS",
      shippingAddressId,
      billingAddressId,
      items: [{ cartItemId: product.cartItemId, quantity: 1, unitPriceUsd: product.price }],
    },
  });
  expect(response.status()).toBe(200);
  const { orderId, invoiceNumber } = await response.json();
  expect(Number.isSafeInteger(orderId) && orderId > 0).toBe(true);
  expect(invoiceNumber).toEqual(expect.any(String));
  state.account = buyer;
  state.order = { id: orderId, invoiceNumber };
});

/** Signs in with the local test admin's ADMIN_PASSWORD and opens the Orders dashboard. */
When("the shipping admin opens the Orders dashboard", async ({ page, sandbox }) => {
  const email = requiredEnvValue("TEST_REFERRAL_ADMIN_EMAIL").trim().toLowerCase();
  const admin = await sandbox.db.query(
    "SELECT id FROM users WHERE email = $1 AND email_verified AND deleted_at IS NULL",
    [email],
  );
  expect(admin.rowCount, "Use an existing verified local test admin.").toBe(1);
  await page.context().clearCookies();
  await authenticate(page.request, { id: admin.rows[0].id, email, password: requiredEnvValue("ADMIN_PASSWORD") });
  await page.goto("/admin/orders");
  await expect(page.getByRole("heading", { name: "Orders", exact: true })).toBeVisible();
});

/** Checks the exact order and buyer before editing, including the initial paid and unshipped statuses. */
Then("the admin sees the customer's paid, unshipped order", async ({ page, state }) => {
  const row = orderRow(page, state);
  await expect(row.getByText(state.account!.email, { exact: true })).toBeVisible();
  await expect(row.getByRole("cell", { name: "paid", exact: true })).toBeVisible();
  await expect(row.getByRole("cell", { name: "unshipped", exact: true })).toBeVisible();
});

/** Selects the carrier, e.g. UPS, and checks that the shipment saved and the provider accepted the notice. */
When("the admin marks that order shipped with {string} tracking {string}", async ({ page, state }, carrier: string, trackingNumber: string) => {
  const row = orderRow(page, state);
  const endpoint = `/api/admin/orders/${state.order!.id}/shipment`;
  await row.getByText("Enter tracking", { exact: true }).click();
  await row.getByRole("combobox", { name: "Shipping company" }).selectOption(carrier);
  await row.getByRole("textbox", { name: "Tracking number" }).fill(trackingNumber);
  state.shipment = { carrier, trackingNumber, requestedAt: Date.now() };
  const [response] = await Promise.all([
    page.waitForResponse(result => result.request().method() === "PATCH" && new URL(result.url()).pathname === endpoint),
    row.getByRole("button", { name: "Mark shipped and email" }).click(),
  ]);
  const result = await response.json();
  expect(response.status(), result.error ?? "Expected the shipment update to succeed.").toBe(200);
  await expect(row.getByRole("cell", { name: "shipped", exact: true })).toBeVisible();
  await expect(row.getByText(`${carrier} · ${trackingNumber}`, { exact: true })).toBeVisible();
  expect(result.emailSent, result.emailError ?? "Shipment saved, but the app did not send the shipping email.").toBe(true);
});

/** Clears the admin session before signing in with the original buyer's API credentials. */
When("the shipping customer signs in through the API", async ({ page, state }) => {
  await page.context().clearCookies();
  await authenticate(page.request, state.account!);
});

/** Confirms the buyer's order history shows the persisted shipment and tracking details. */
Then("the customer sees the shipped order and its tracking information", async ({ page, state }) => {
  await page.goto("/profile/orders");
  await expect(page.getByText(state.order!.invoiceNumber, { exact: true })).toBeVisible();
  await expect(page.getByText("Shipment: shipped", { exact: true })).toBeVisible();
  await expect(page.getByText(state.shipment!.carrier, { exact: true })).toBeVisible();
  await expect(page.getByText(state.shipment!.trackingNumber, { exact: true })).toBeVisible();
});

/** Reads the actual Gmail delivery for the unique buyer alias and checks the order, sender, and tracking details. */
Then("the customer's shipment email contains the same tracking information", async ({ page, state }) => {
  const { carrier, trackingNumber, requestedAt } = state.shipment!;
  const mail = await findMail(state.account!.email, "shipment", requestedAt);
  assertSender(mail);
  expect(mail.subject).toBe(`Your OutlierFit order #${state.order!.id} has shipped`);
  expect(mail.body).toContain(`Shipping company: ${carrier}`);
  expect(mail.body).toContain(`Tracking number: ${trackingNumber}`);
  expect(mail.link).toBe(new URL("/profile/orders", page.url()).href);
});
