import { createHash } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { defineBddConfig } from "playwright-bdd";
import { assertSafeTarget } from "./support/testEnv";

const baseURL = assertSafeTarget(process.env.PLAYWRIGHT_BASE_URL || "http://localhost:3000");
const stagingTarget = new URL(baseURL).hostname === "staging.outlierfit.shop";
// Discover both suites, e.g. features/ui/cart.feature and features/api/cart-api.feature.
const testDir = defineBddConfig({ features: ["features/ui/**/*.feature", "features/api/**/*.feature"], steps: ["steps/*.ts", "support/bdd.ts"] });
const stagingRegression = process.env.PLAYWRIGHT_STAGING_REGRESSION === "1";
const productReviewTag = /(?:^|\s)@ProductReviews(?:\s|$)/;
const orderShippingTag = /(?:^|\s)@OrderShipping(?:\s|$)/;

/** Stores live recordings outside the Next.js watch tree, e.g. under the local OS temp directory. */
function localOutputDir() {
  const workspace = createHash("sha256").update(__dirname).digest("hex").slice(0, 16);
  const directory = join(tmpdir(), `outlierfit-playwright-${workspace}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  const uid = process.getuid?.();
  if (!info.isDirectory() || (uid !== undefined && (info.uid !== uid || (info.mode & 0o077) !== 0))) {
    throw new Error("Playwright's local artifact directory must be private and owned by the current user.");
  }
  // Playwright clears its output directory at launch; leave the private parent in place.
  return join(directory, "test-results");
}

export default defineConfig({
  testDir,
  outputDir: stagingTarget ? undefined : localOutputDir(),
  timeout: 90_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  // Never automatically repeat a payment or a delivered-email scenario.
  retries: 0,
  workers: stagingRegression ? 3 : 1,
  reporter: [
    ["list"],
    // Run before HTML so the video player opens the slowed copy at its normal playback setting.
    ...(!stagingTarget && !stagingRegression ? [["./support/slowVideoReporter.ts"] as const] : []),
    ["html", { outputFolder: "playwright-report", open: "never" }],
    ["junit", { outputFile: "test-results/junit.xml" }],
  ],
  use: {
    baseURL,
    // Avoid packaging failure traces in local runs while keeping screenshots and video.
    trace: stagingTarget ? "retain-on-failure" : "off",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    headless: true,
    channel: "chrome",
    actionTimeout: 15000,
    navigationTimeout: 30000,
  },
  // Staging UI scenarios run concurrently; shared email/payment services keep a separate single-worker lane.
  projects: stagingRegression ? [
    {
      name: "chromium-ui",
      testMatch: "**/features/ui/**/*.feature.spec.js",
      grep: /@regression/,
      grepInvert: /@mail|@payment|@dev-only/,
      fullyParallel: true,
      workers: 3,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "chromium-external",
      testMatch: "**/features/ui/**/*.feature.spec.js",
      grep: /(?=.*@regression)(?=.*(?:@mail|@payment))/,
      grepInvert: /@dev-only/,
      workers: 1,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "api",
      testMatch: "**/features/api/**/*.feature.spec.js",
      grep: /@regression/,
      grepInvert: /@dev-only/,
      workers: 1,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "support",
      testDir: "./tests",
      testMatch: ["support-contract.spec.ts", "modal-login-cart.spec.ts"],
      grep: /@regression/,
      grepInvert: /@dev-only/,
      workers: 1,
      use: { ...devices["Desktop Chrome"] },
    },
  ] : [
    {
      name: "chromium",
      grepInvert: [productReviewTag, orderShippingTag],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      // Run review scenarios once with video attached on success too, e.g. product-reviews.feature.
      name: "chromium-reviews",
      grep: productReviewTag,
      use: { ...devices["Desktop Chrome"], video: "on" },
    },
    {
      // Keep the full shipping flow from order-shipping.feature in the report even when it passes.
      name: "chromium-shipping",
      grep: orderShippingTag,
      use: { ...devices["Desktop Chrome"], video: "on" },
    },
    {
      // Small native tests cover the framework guards and the existing desktop/mobile router-cache regression.
      name: "support",
      testDir: "./tests",
      testMatch: ["support-contract.spec.ts", "modal-login-cart.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
