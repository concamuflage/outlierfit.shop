/* eslint-disable @typescript-eslint/no-require-imports -- The unit runner discovers CommonJS tests. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

/** Loads actual tracking code with offline dependencies, e.g. no Google conversion request is transmitted. */
function load(relative, dependencies = {}) {
  const filename = path.resolve(__dirname, "../..", relative);
  const source = new Module(filename, module);
  source.filename = filename;
  source.paths = Module._nodeModulePaths(path.dirname(filename));
  /** Replaces only supplied dependencies, e.g. React effects are driven without mounting a real browser. */
  source.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : Module.prototype.require.call(source, id);
  source._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, filename);
  return source.exports;
}

/** Installs an offline tag recorder and persistent markers, e.g. confirmation refresh reuses the same storage. */
function browser(t) {
  const previous = { window: global.window, fetch: global.fetch };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete global[key]; else global[key] = value;
    }
  });
  const calls = [];
  const stored = new Map();
  global.window = {
    location: { origin: "https://outlierfit.shop" },
    /** Records commands to the existing Google tag without loading a second tag. */
    gtag: (...args) => { calls.push(args); },
    localStorage: {
      /** Reads fake-browser purchase markers. */
      getItem: key => stored.get(key) ?? null,
      /** Records marker writes rather than persisting real customer data. */
      setItem: (key, value) => { stored.set(key, value); },
    },
    clearTimeout,
    setTimeout,
  };
  return { calls, stored };
}

const purchase = { eventId: "order_174", amount: 3894, currency: "USD" };

/** Checks dollar conversion, exact destination, and refresh deduplication, e.g. 3894 cents reports $38.94. */
test("Google purchase reports actual USD value and order ID once across reloads", t => {
  const { calls, stored } = browser(t);
  const ads = load("lib/google-ads.ts");
  assert.equal(ads.trackGoogleAdsPurchase(purchase), true);
  ads.trackGoogleAdsPurchase(purchase);
  load("lib/google-ads.ts").trackGoogleAdsPurchase(purchase);
  assert.deepEqual(calls, [["event", "conversion", {
    send_to: "AW-18606070440/JstxCOWi88IdEKi1iKhF", value: 38.94, currency: "USD", transaction_id: "174",
  }]]);
  assert.deepEqual([...stored.values()], ["queued"]);
});

/** Rejects test traffic and malformed payment data, e.g. CNY and dev_order_174 never enter live reporting. */
test("Google purchase excludes local/staging/test events and unexpected currencies", t => {
  const { calls } = browser(t);
  const ads = load("lib/google-ads.ts");
  for (const origin of ["http://localhost:3000", "https://staging.outlierfit.shop", "https://outlierfit.shop.evil.example"]) {
    window.location.origin = origin;
    ads.trackGoogleAdsPurchase(purchase);
  }
  window.location.origin = "https://outlierfit.shop";
  for (const change of [{ eventId: "dev_order_174" }, { amount: -1 }, { amount: 38.94 }, { currency: "CNY" }, { eventId: "" }]) {
    ads.trackGoogleAdsPurchase({ ...purchase, ...change });
  }
  assert.deepEqual(calls, []);
});

/** Waits for the tag without dropping the conversion and tolerates blocked storage while deduplicating in memory. */
test("Google purchase waits for gtag and tolerates unavailable local storage", t => {
  const { calls, stored } = browser(t);
  const ads = load("lib/google-ads.ts");
  const tag = window.gtag;
  delete window.gtag;
  assert.equal(ads.trackGoogleAdsPurchase(purchase), false);
  assert.equal(stored.size, 0);
  window.gtag = tag;
  /** Models a browser that denies persistent storage reads. */
  window.localStorage.getItem = () => { throw new Error("Storage blocked"); };
  /** Models a browser that denies marker writes. */
  window.localStorage.setItem = () => { throw new Error("Storage blocked"); };
  assert.equal(ads.trackGoogleAdsPurchase(purchase), true);
  ads.trackGoogleAdsPurchase(purchase);
  assert.equal(calls.length, 1);
});

/** Proves one server receipt drives both platforms and an OpenAI failure cannot suppress Google reporting. */
test("purchase component verifies once and keeps ad platforms independent", async t => {
  browser(t);
  let effect;
  const google = [];
  const requests = [];
  global.fetch = async url => {
    requests.push(url);
    return Response.json({ ...purchase, emailSha256: "a".repeat(64) });
  };
  const { default: Component } = load("components/analytics/PurchaseConversions.tsx", {
    react: {
      /** Captures the real tracking effect for deterministic execution. */
      useEffect: callback => { effect = callback; },
    },
    "@/lib/openai-ads": {
      /** Models production eligibility without downloading the SDK. */
      isOpenAIAdsEnabled: () => true,
      /** Models a blocked or broken OpenAI tag. */
      trackOpenAIAdsPurchase: () => { throw new Error("Pixel blocked"); },
    },
    "@/lib/google-ads": {
      /** Models the same production origin for Google reporting. */
      isGoogleAdsEnabled: () => true,
      /** Records the unchanged authoritative receipt returned by the server. */
      trackGoogleAdsPurchase: value => { google.push(value); return true; },
    },
  });
  Component({ orderId: "174" });
  const cleanup = effect();
  await new Promise(setImmediate);
  assert.deepEqual(requests, ["/api/ads/openai/purchase?orderId=174"]);
  assert.equal(google.length, 1);
  assert.equal(google[0].amount, 3894);
  assert.equal(google[0].currency, "USD");
  cleanup();
  requests.length = 0;
  Component({ orderId: "invalid" });
  effect();
  assert.equal(requests.length, 0);
});

/** Keeps pending/unauthorized orders out of measurement, e.g. a webhook-pending response only schedules a read retry. */
test("purchase component does not measure pending or unauthorized receipts", async t => {
  browser(t);
  let effect;
  let measured = 0;
  let retries = 0;
  let status = 202;
  /** Records a retry without starting a timer or submitting any payment. */
  window.setTimeout = () => { retries++; return 1; };
  /** Supplies no paid receipt for pending or unauthorized responses. */
  global.fetch = async () => new Response(null, { status });
  const { default: Component } = load("components/analytics/PurchaseConversions.tsx", {
    react: {
      /** Captures each mount's real effect callback. */
      useEffect: callback => { effect = callback; },
    },
    "@/lib/openai-ads": {
      /** Enables only Google's production path for this check. */
      isOpenAIAdsEnabled: () => false,
      /** Would reveal any attempt to measure an unconfirmed purchase. */
      trackOpenAIAdsPurchase: () => { measured++; },
    },
    "@/lib/google-ads": {
      /** Allows Google's guard to start the owned-order read. */
      isGoogleAdsEnabled: () => true,
      /** Counts incorrect measurements of an unpaid/unauthorized order. */
      trackGoogleAdsPurchase: () => { measured++; return true; },
    },
  });
  for (const responseStatus of [202, 401, 404]) {
    status = responseStatus;
    Component({ orderId: "174" });
    const cleanup = effect();
    await new Promise(setImmediate);
    cleanup();
  }
  assert.equal(measured, 0);
  assert.equal(retries, 1);
});
