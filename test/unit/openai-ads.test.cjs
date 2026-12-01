/* eslint-disable @typescript-eslint/no-require-imports -- The unit runner discovers CommonJS tests. */
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { test } = require("node:test");
const ts = require("typescript");

/** Loads real tracking code with offline dependencies, e.g. no Pixel or Stripe request leaves the test. */
function load(relative, dependencies = {}) {
  const filename = path.resolve(__dirname, "../..", relative);
  const source = new Module(filename, module);
  source.filename = filename;
  source.paths = Module._nodeModulePaths(path.dirname(filename));
  /** Resolves auth/database doubles and the real shared Pixel configuration without network access. */
  source.require = id => Object.hasOwn(dependencies, id) ? dependencies[id]
    : id === "@/lib/openai-ads-config" ? load("lib/openai-ads-config.ts")
    : Module.prototype.require.call(source, id);
  source._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText, filename);
  return source.exports;
}

/** Provides a fake browser, e.g. appended SDK scripts are recorded rather than downloaded. */
function browser(t, origin = "https://outlierfit.shop") {
  const previous = { window: global.window, document: global.document };
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete global[name]; else global[name] = value;
    }
  });
  const stored = new Map();
  const scripts = [];
  global.window = {
    location: { origin },
    localStorage: {
      /** Reads only fake-browser deduplication markers. */
      getItem: key => stored.get(key) ?? null,
      /** Records markers for a simulated confirmation-page refresh. */
      setItem: (key, value) => { stored.set(key, value); },
    },
  };
  global.document = {
    /** Returns an inert script element with no network behavior. */
    createElement: () => ({}),
    head: {
      /** Captures the SDK URL without loading third-party code. */
      appendChild: script => { scripts.push(script); },
    },
  };
  return { stored, scripts };
}

/** Verifies exact normalization and identity clearing, e.g. Buyer@Example.com never enters a Pixel command. */
test("Pixel matching sends SHA-256 only and clears identity on logout", async t => {
  const { scripts } = browser(t);
  const ads = load("lib/openai-ads.ts");
  const hash = await ads.hashOpenAIAdsEmail(" Buyer@Example.com ");
  assert.equal(hash, createHash("sha256").update("buyer@example.com").digest("hex"));
  ads.initializeOpenAIAds(hash);
  ads.initializeOpenAIAds();
  assert.equal(scripts.length, 1);
  assert.equal(scripts[0].src, "https://bzrcdn.openai.com/sdk/oaiq.min.js");
  assert.deepEqual(window.oaiq.q[0][1].user, { email_sha256: hash });
  assert.deepEqual(window.oaiq.q[1][1].user, {});
  assert.equal(JSON.stringify(window.oaiq.q).includes("buyer@example.com"), false);
});

/** Confirms local/staging/lookalike sites send nothing, even with a NODE_ENV=production build. */
test("live Pixel is disabled outside the canonical production storefront", t => {
  const { scripts } = browser(t);
  const ads = load("lib/openai-ads.ts");
  for (const origin of ["http://localhost:3000", "https://staging.outlierfit.shop", "https://outlierfit.shop.evil.example"]) {
    window.location.origin = origin;
    ads.initializeOpenAIAds();
    assert.equal(ads.isOpenAIAdsEnabled(), false);
  }
  assert.equal(scripts.length, 0);
  assert.equal(window.oaiq, undefined);
});

/** Enables a separate local Pixel only on an explicit opt-in, e.g. reusing the production ID is rejected. */
test("development Pixel requires a separate ID and cannot enable staging or production test mode", t => {
  const previous = { NODE_ENV: process.env.NODE_ENV, NEXT_PUBLIC_OPENAI_ADS_TEST_PIXEL_ID: process.env.NEXT_PUBLIC_OPENAI_ADS_TEST_PIXEL_ID };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  browser(t, "http://localhost:3000");
  process.env.NODE_ENV = "development";
  const ads = load("lib/openai-ads.ts");
  const { openAIAdsConfig } = load("lib/openai-ads-config.ts");
  delete process.env.NEXT_PUBLIC_OPENAI_ADS_TEST_PIXEL_ID;
  assert.equal(ads.isOpenAIAdsEnabled(), false);
  process.env.NEXT_PUBLIC_OPENAI_ADS_TEST_PIXEL_ID = ads.OPENAI_ADS_PIXEL_ID;
  assert.equal(ads.isOpenAIAdsEnabled(), false);
  process.env.NEXT_PUBLIC_OPENAI_ADS_TEST_PIXEL_ID = "separate-development-pixel";
  ads.initializeOpenAIAds();
  assert.equal(window.oaiq.q[0][1].pixelId, "separate-development-pixel");
  assert.equal(window.oaiq.q[0][1].debug, true);
  ads.trackOpenAIAdsPurchase({ eventId: "dev_order_174", amount: 3894, currency: "USD", emailSha256: "a".repeat(64) });
  assert.equal(window.oaiq.q.filter(command => command[0] === "measure").length, 1);
  ads.trackOpenAIAdsPurchase({ eventId: "order_174", amount: 3894, currency: "USD", emailSha256: "a".repeat(64) });
  assert.equal(window.oaiq.q.filter(command => command[0] === "measure").length, 1);
  assert.equal(openAIAdsConfig("https://staging.outlierfit.shop", "development", "separate-development-pixel"), null);
  assert.equal(openAIAdsConfig("http://localhost:3000", "production", "separate-development-pixel"), null);
  assert.equal(openAIAdsConfig("https://outlierfit.shop", "production", "separate-development-pixel").testMode, false);
});

/** Covers Strict Mode/remount/refresh duplication and blocked storage, e.g. order_174 queues once. */
test("paid conversions keep cents and stable IDs and deduplicate repeat confirmation visits", t => {
  const { stored } = browser(t);
  const purchase = { eventId: "order_174", amount: 3894, currency: "USD", emailSha256: "a".repeat(64) };
  const ads = load("lib/openai-ads.ts");
  ads.trackOpenAIAdsPurchase(purchase);
  ads.trackOpenAIAdsPurchase(purchase);
  // Reloading the module models a fresh page; the browser's persistent marker still prevents duplicates.
  load("lib/openai-ads.ts").trackOpenAIAdsPurchase(purchase);
  const events = window.oaiq.q.filter(command => command[0] === "measure");
  assert.deepEqual(events, [["measure", "order_created", { type: "contents", amount: 3894, currency: "USD" }, { event_id: "order_174" }]]);
  assert.deepEqual([...stored.values()], ["queued"]);
  ads.trackOpenAIAdsPurchase({ ...purchase, eventId: "order_175", amount: 38.94 });
  assert.equal(window.oaiq.q.filter(command => command[0] === "measure").length, 1);
  /** Models browsers where persistent storage is blocked. */
  window.localStorage.getItem = () => { throw new Error("Storage blocked"); };
  /** Models the corresponding blocked write without interrupting checkout. */
  window.localStorage.setItem = () => { throw new Error("Storage blocked"); };
  ads.trackOpenAIAdsPurchase({ ...purchase, eventId: "order_176" });
  ads.trackOpenAIAdsPurchase({ ...purchase, eventId: "order_176" });
  assert.equal(window.oaiq.q.filter(command => command[0] === "measure").length, 2);
});

/** Checks paid receipts and dev isolation, e.g. cs_test_ is eligible only on explicitly configured localhost. */
test("purchase measurement requires an owned paid receipt and isolates local Stripe testing", async t => {
  const previous = { NODE_ENV: process.env.NODE_ENV, NEXT_PUBLIC_OPENAI_ADS_TEST_PIXEL_ID: process.env.NEXT_PUBLIC_OPENAI_ADS_TEST_PIXEL_ID };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  let session = { user: { id: "7" } };
  let order = { id: 174, payment_status: "paid", payment_provider: "stripe", payment_reference: "cs_live_receipt", amount: 3894, currency: "usd", email: " Buyer@Example.com " };
  const { GET } = load("app/api/ads/openai/purchase/route.ts", {
    "next-auth": {
      /** Returns the currently simulated authenticated account. */
      getServerSession: async () => session,
    },
    "@/lib/auth": { authOptions: {} },
    "@/backend/database/pool": {
      /** Enforces the expected ownership predicate and supplies a saved payment rather than browser money. */
      query: async (sql, values) => {
        assert.match(sql, /o\.id = \$1 AND o\.user_id = \$2/);
        assert.match(sql, /stripe_checkout_session_id = o\.payment_reference/);
        return { rows: values[0] === 174 && values[1] === 7 ? [order] : [] };
      },
    },
  });
  /** Requests an order by ID without allowing amounts or emails from the caller. */
  function request(id = "174") { return new Request(`https://outlierfit.shop/api/ads/openai/purchase?orderId=${id}`); }
  const response = await GET(request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), {
    eventId: "order_174", amount: 3894, currency: "USD",
    emailSha256: createHash("sha256").update("buyer@example.com").digest("hex"),
  });
  session = null;
  assert.equal((await GET(request())).status, 401);
  session = { user: { id: "8" } };
  assert.equal((await GET(request())).status, 404);
  session = { user: { id: "7" } };
  assert.equal((await GET(request("bad"))).status, 400);
  assert.equal((await GET(request("175"))).status, 404);
  order = { ...order, payment_status: "pending" };
  assert.equal((await GET(request())).status, 202);
  order = { ...order, payment_status: "paid", amount: null };
  assert.equal((await GET(request())).status, 202);
  order = { ...order, amount: 3894, payment_reference: "cs_test_receipt" };
  assert.equal((await GET(request())).status, 204);
  process.env.NODE_ENV = "development";
  process.env.NEXT_PUBLIC_OPENAI_ADS_TEST_PIXEL_ID = "separate-development-pixel";
  const local = new Request("http://localhost:3000/api/ads/openai/purchase?orderId=174");
  const localResponse = await GET(local);
  assert.equal(localResponse.status, 200);
  assert.equal((await localResponse.json()).eventId, "dev_order_174");
  assert.equal((await GET(request())).status, 204);
  process.env.NODE_ENV = "production";
  assert.equal((await GET(local)).status, 204);
  process.env.NODE_ENV = "development";
  process.env.NEXT_PUBLIC_OPENAI_ADS_TEST_PIXEL_ID = load("lib/openai-ads-config.ts").OPENAI_ADS_PIXEL_ID;
  assert.equal((await GET(local)).status, 204);
  process.env.NEXT_PUBLIC_OPENAI_ADS_TEST_PIXEL_ID = "separate-development-pixel";
  order = { ...order, payment_reference: "cs_live_receipt" };
  assert.equal((await GET(local)).status, 204);
  order = { ...order, payment_provider: "mock" };
  assert.equal((await GET(request())).status, 204);
});
