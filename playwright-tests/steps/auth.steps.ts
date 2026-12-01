import type { Page } from "@playwright/test";
import { Given, When, Then, Before } from "../support/bdd";
import { expect } from "../support/fixtures";
import { envValue, requiredEnvValue } from "../support/testEnv";
import { signup, login, verify, followMail, assertSender } from "../support/authFlows";
import { findMail } from "../support/gmailVerificationClient";
import { SignupPage } from "../pages/SignupPage";

/** Applies scenario opt-ins, e.g. referral credit requires the local admin's ADMIN_PASSWORD. */
Before(async ({ $tags, $testInfo, baseURL }) => {
  $testInfo.skip($tags.includes("@mail") && envValue("RUN_MAIL_TESTS") !== "1", "Requires RUN_MAIL_TESTS=1.");
  $testInfo.skip($tags.includes("@payment") && envValue("RUN_PAYMENT_TESTS") !== "1", "Requires RUN_PAYMENT_TESTS=1.");
  if ($tags.includes("@ReferralLinkCredit")) {
    $testInfo.skip(envValue("RUN_REFERRAL_CREDIT_TESTS") !== "1" || new URL(baseURL!).hostname === "staging.outlierfit.shop", "Requires a local dev app and RUN_REFERRAL_CREDIT_TESTS=1.");
    requiredEnvValue("TEST_REFERRAL_ADMIN_EMAIL");
    requiredEnvValue("ADMIN_PASSWORD");
    $testInfo.setTimeout(600000);
    return;
  }
  $testInfo.skip($tags.includes("@dev-only") && (envValue("RUN_MOCK_PAYMENT_TESTS") !== "1" || new URL(baseURL!).hostname === "staging.outlierfit.shop"), "Requires a local dev app and RUN_MOCK_PAYMENT_TESTS=1.");
  $testInfo.skip($tags.includes("@ProductReviews") && process.env.RUN_REVIEW_SIGNUP_TESTS !== "1", "Start a disposable local app with Resend disabled and set RUN_REVIEW_SIGNUP_TESTS=1.");
  if ($tags.includes("@ReferralCheckout")) $testInfo.setTimeout(420000);
  else if ($tags.includes("@payment")) $testInfo.setTimeout(300000);
  else if ($tags.includes("@mail")) $testInfo.setTimeout(240000);
});

/** Opens a public route directly, e.g. /products for the authentication modal scenario. */
Given("I open the {word} page", async ({ page }, name: string) => {
  expect(["signup", "login", "products"]).toContain(name);
  await page.goto(`/${name}`);
});

/** Registers through the UI after recording ownership, so failed signup tests still clean their account. */
When("I sign up with a unique email and password {string}", async ({ page, sandbox, state }, value: string) => {
  state.email = sandbox.email(true); state.password = value; state.registeredAt = Date.now();
  await signup(page, state.email, value);
});

/** Confirms signup asks for email verification before polling the mailbox. */
Then("signup should ask me to verify my email", async ({ page }) => {
  await expect(page.locator("#signup-success")).toHaveText("Check your email to verify your account before signing in.");
});

/** Tries the real signup form with an existing verified fixture, which should be rejected without a resend. */
When("I try to sign up with an existing verified email", async ({ page, sandbox }) => {
  const account = await sandbox.account();
  await signup(page, account.email, account.password);
});

/** Exercises each invalid-password outline row without issuing an outbound signup request. */
When("I sign up using invalid password {string}", async ({ page, sandbox }, value: string) => { await signup(page, sandbox.email(), value); });

/** Checks the existing-account response, e.g. a verified duplicate is asked to sign in. */
Then("signup should say that the account already exists", async ({ page }) => {
  await expect(page.locator("#signup-error")).toHaveText("An account with this email already exists. Please sign in.");
});

/** Checks the password requirements shown by all five outline examples. */
Then("signup should show the password requirements", async ({ page }) => { await expect(page.locator("#signup-error")).toContainText(/12|uppercase|lowercase|digit/i); });

/** Submits the existing standalone login form, including deliberate wrong-password attempts. */
When("I log in with the generated email and password {string}", async ({ page, state }, value: string) => { await login(page, state.email, value); });

/** Asserts verification and password failures without accepting a successful redirect. */
Then("login should fail because of {string}", async ({ page }, reason: string) => {
  await expect(page.locator("#login-error")).toContainText(reason === "verification" ? /verify your email/i : /Invalid credentials/i);
});

/** Checks that a successful credentials response leads to /products and a signed-in header. */
Then("I should be authenticated on the products page", async ({ page }) => {
  await expect(page).toHaveURL(/\/products$/, { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("products-filter-all")).toBeVisible();
});

/** Verifies delivered mail, excluding a recorded superseded link after resend; no token is read from the database. */
When("I verify the generated email through the delivered message", async ({ page, state }) => {
  const superseded = state.verification ? [state.verification.link] : [];
  state.verification = await verify(page, state.email, state.registeredAt, superseded);
});

/** Records the unopened original link, confirms resend succeeds, then permits only a different delivered verification link. */
When("I request a new verification email", async ({ page, state }) => {
  // Timestamp filtering alone is insufficient: both deliveries can fall inside Gmail's two-second tolerance.
  state.verification = await findMail(state.email, "verification", state.registeredAt);
  assertSender(state.verification);
  state.registeredAt = Date.now();
  const response = page.waitForResponse(result => new URL(result.url()).pathname === "/api/store/auth/resend-verification" && result.request().method() === "POST");
  const [, resent] = await Promise.all([new SignupPage(page).resendVerificationEmail(), response]);
  expect(resent.status()).toBe(200);
  await expect(page.locator("#signup-success")).toHaveText("Verification email sent.");
});

/** Seeds a Gmail recipient for reset or invoice delivery without sending a signup verification message. */
Given(/^I have a disposable Gmail account that is (verified|unverified)$/, async ({ sandbox, state }, status: string) => {
  state.account = await sandbox.account({ mail: true, verified: status === "verified" });
  state.email = state.account.email;
  state.password = state.account.password;
});

/** Waits for the session request from the new document, e.g. /login cannot satisfy the wait for /forgot-password. */
function waitForAuthSession(page: Page, path: string) {
  return page.waitForResponse(response => {
    const referrer = response.request().headers().referer;
    return new URL(response.url()).pathname === "/api/auth/session"
      && response.status() === 200 && Boolean(referrer && new URL(referrer).pathname === path);
  });
}

/** Observes the real reset POST so a native form reload cannot pass as a submission. */
function waitForResetPost(page: Page, action: "request-password-reset" | "reset-password") {
  return page.waitForResponse(response =>
    response.request().method() === "POST" && new URL(response.url()).pathname === `/api/store/auth/${action}`
  );
}

/** Opens the linked reset page and waits for the client before requesting email for the generated account. */
When("I request a password reset for the generated email", async ({ page, state }) => {
  await page.goto("/login");
  const link = page.getByRole("link", { name: "Forgot password?" });
  await expect(link).toHaveAttribute("href", "/forgot-password");
  // Open a new document so the session request is a reliable readiness signal for this page.
  await Promise.all([waitForAuthSession(page, "/forgot-password"), page.goto("/forgot-password")]);
  await expect(page.getByRole("heading", { name: "Reset password", exact: true })).toBeVisible();
  await page.locator("#forgot-password-email").fill(state.email);
  state.resetAt = Date.now();
  const [response] = await Promise.all([
    waitForResetPost(page, "request-password-reset"),
    page.getByRole("button", { name: "Send reset link" }).click(),
  ]);
  expect(response.status()).toBe(200);
  await expect(page.getByText(/If that account exists, a password reset email has been sent/i)).toBeVisible();
});

/** Polls for the actual reset email and opens only a link belonging to the app under test. */
When("I open the delivered password reset link", async ({ page, state }) => {
  state.reset = await findMail(state.email, "reset", state.resetAt);
  assertSender(state.reset);
  await Promise.all([waitForAuthSession(page, "/reset-password"), followMail(page, state.reset.link, "/reset-password")]);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
});

/** Fills both password fields and verifies the reset completion link before a new login. */
When("I reset and confirm the password as {string}", async ({ page }, value: string) => {
  await page.locator("#reset-password").fill(value);
  await page.locator("#reset-password-confirm").fill(value);
  const [response] = await Promise.all([
    waitForResetPost(page, "reset-password"),
    page.getByRole("button", { name: "Reset password", exact: true }).click(),
  ]);
  expect(response.status()).toBe(200);
  await expect(page.getByRole("link", { name: "Go to sign in" })).toBeVisible();
});

/** Checks the reset endpoint promoted the unverified fixture, e.g. user 42 now has email_verified=true. */
Then("the reset should have verified the account", async ({ sandbox, state }) => {
  const account = state.account!;
  const result = await sandbox.db.query("SELECT email_verified FROM users WHERE id = $1 AND email = $2", [account.id, account.email]);
  expect(result.rows).toEqual([{ email_verified: true }]);
});

/** Opens the guest modal and checks that the header click actually displays "Welcome back." */
When("I open the login modal", async ({ page }) => {
  const heading = page.getByRole("heading", { name: "Welcome back", exact: true });
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  await expect(async () => {
    // A click on the server-rendered header can arrive before React attaches the button handler.
    if (!await heading.isVisible()) await signIn.click({ timeout: 2000 });
    await expect(heading).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
});

/** Checks modal heading visibility without assuming missing dialog roles in the current app. */
Then("the {word} modal should be visible", async ({ page }, kind: string) => {
  await expect(page.getByRole("heading", { name: kind === "login" ? "Welcome back" : "Create your account" })).toBeVisible();
});

/** Switches modes while leaving the auth overlay open. */
When("I switch to the signup modal", async ({ page }) => { await page.getByRole("button", { name: "Create an account", exact: true }).click(); });

/** Closes the overlay using its existing accessible Close button. */
When("I close the auth modal", async ({ page }) => { await page.getByRole("button", { name: "Close", exact: true }).click(); });

/** Asserts neither modal remains visible after closing. */
Then("the auth modal should be closed", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeHidden();
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeHidden();
});
