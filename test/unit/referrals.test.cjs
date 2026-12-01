const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const ts = require("typescript");

/** Loads actual TypeScript with explicit dependencies, e.g. a fake pool prevents network access in policy checks. */
function load(relative, mocks = {}) {
  const filename = path.resolve(__dirname, "../..", relative);
  const source = new Module(filename, module);
  source.filename = filename;
  source.paths = Module._nodeModulePaths(path.dirname(filename));
  /** Resolves only supplied test doubles before ordinary dependencies, e.g. the PostgreSQL pool. */
  source.require = function dependency(id) { return Object.hasOwn(mocks, id) ? mocks[id] : Module.prototype.require.call(this, id); };
  source._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText, filename);
  return source.exports;
}
const policy = load("lib/referrals.ts");

/** Exercises proxy origins, e.g. HTTPS staging JSON reaches localhost:3002 while foreign origins remain rejected. */
test("referral mutations accept the configured public origin behind a reverse proxy", () => {
  let appUrl = "https://staging.outlierfit.shop/";
  const { validReferralMutation } = load("lib/server/referralAuth.ts", {
    "next-auth": {},
    "@/lib/auth": {},
    "@/backend/database/pool": {},
    "@/lib/server/referrals": {},
    "@/lib/server/storeAdmin": {},
    "@/backend/env": {
      /** Supplies only the configured public origin; no database or local env file is read. */
      getServerEnv: key => key === "APP_URL" ? appUrl : undefined,
    },
  });
  /** Models the internal URL while varying browser headers, e.g. the public Origin remains HTTPS. */
  function mutation(headers = {}) {
    return new Request("http://localhost:3002/api/referrals", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
    });
  }
  assert.equal(validReferralMutation(mutation({ origin: "https://staging.outlierfit.shop", "sec-fetch-site": "same-origin" })), true);
  assert.equal(validReferralMutation(mutation({ origin: "http://localhost:3002" })), true);
  assert.equal(validReferralMutation(mutation()), true);
  for (const origin of ["https://evil.example", "https://staging.outlierfit.shop.evil.example", "null"]) {
    assert.equal(validReferralMutation(mutation({ origin, "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" })), false);
  }
  assert.equal(validReferralMutation(mutation({ origin: "https://staging.outlierfit.shop", "sec-fetch-site": "cross-site" })), false);
  assert.equal(validReferralMutation(mutation({ origin: "https://staging.outlierfit.shop", "content-type": "text/plain" })), false);
  for (const setting of [undefined, "invalid-url"]) {
    appUrl = setting;
    assert.equal(validReferralMutation(mutation({ origin: "https://staging.outlierfit.shop" })), false);
    assert.equal(validReferralMutation(mutation({ origin: "http://localhost:3002" })), true);
  }
});

/** Checks the admin filter contract, e.g. a padded email search still filters pending bonuses on page two. */
test("admin referral filters are validated and only available to admins", async () => {
  let isAdmin = true;
  const calls = [];
  const route = load("app/api/admin/referrals/route.ts", {
    "@/lib/referrals": policy,
    "@/lib/server/referralAuth": {
      /** Models the same signed-in account with and without admin access. */
      referralUser: async () => ({ id: 1, isAdmin }),
    },
    "@/lib/server/referrals": {
      /** Records what the route forwards to the bonus query without connecting to PostgreSQL. */
      listReferralBonuses: async (...args) => {
        calls.push(args);
        return { bonuses: [], page: args[1], hasMore: false };
      },
    },
  });
  const url = "http://localhost/api/admin/referrals";
  const response = await route.GET(new Request(`${url}?page=2&referrer=%20Owner%40Example.invalid%20&status=pending`));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(calls, [[null, 2, { referrer: "Owner@Example.invalid", status: "pending" }]]);
  for (const query of ["status=paid", "status=toString", `referrer=${"a".repeat(255)}`]) {
    assert.equal((await route.GET(new Request(`${url}?${query}`))).status, 400);
  }
  isAdmin = false;
  assert.equal((await route.GET(new Request(`${url}?status=pending`))).status, 403);
  assert.equal(calls.length, 1);
});

/** Uses the actual policy functions, e.g. $24.99 - $5 referral - $5 credit leaves $14.99 merchandise. */
test("referral codes and integer-cent benefits", () => {
  const code = "OF" + "A".repeat(20);
  assert.equal(policy.normalizeReferralCode(` ${code.toLowerCase()} `), code);
  assert.equal(policy.validReferralCode(code), true);
  for (const value of ["", "FRIEND", code + "x", "<script>"]) assert.equal(policy.validReferralCode(value), false);
  assert.deepEqual(policy.referralAmounts(2499, true, 500, true), { discountCents: 500, creditCents: 500, totalDiscountCents: 1000 });
  assert.deepEqual(policy.referralAmounts(699, true, 500, true), { discountCents: 500, creditCents: 199, totalDiscountCents: 699 });
  assert.deepEqual(policy.referralAmounts(2499, false, 500, false), { discountCents: 0, creditCents: 0, totalDiscountCents: 0 });
  assert.throws(() => policy.referralAmounts(499, true, 500, true), /at least/);
  assert.throws(() => policy.referralAmounts(2499.5, true, 500, true), /at least/);
  assert.throws(() => policy.referralAmounts(2499, false, NaN, true), /balance/);
});

/** Checks local and staging grants, e.g. a staging admin receives no grant at https://outlierfit.shop. */
test("referral admin allowlists are scoped to local development and staging", () => {
  const original = {
    NODE_ENV: process.env.NODE_ENV,
    APP_ENV: process.env.APP_ENV,
    APP_URL: process.env.APP_URL,
    DEV_ADMIN_EMAILS: process.env.DEV_ADMIN_EMAILS,
    ADMIN_EMAILS: process.env.ADMIN_EMAILS,
  };
  const service = load("lib/server/referrals.ts", { "@/backend/database/pool": {}, "@/lib/referrals": policy });
  try {
    process.env.DEV_ADMIN_EMAILS = " zhanlian@bu.edu , second@example.invalid ";
    process.env.ADMIN_EMAILS = " staging-admin@example.invalid ";
    process.env.APP_URL = "http://localhost:3000";
    process.env.NODE_ENV = "development";
    delete process.env.APP_ENV;
    assert.equal(service.isReferralAdmin("ZHANLIAN@BU.EDU"), true);
    assert.equal(service.isReferralAdmin("other@example.invalid"), false);
    assert.equal(service.isReferralAdmin(null), false);
    process.env.NODE_ENV = "production";
    for (const environment of ["production", "staging", ""]) {
      process.env.APP_ENV = environment;
      assert.equal(service.isReferralAdmin("zhanlian@bu.edu"), false);
    }
    process.env.APP_ENV = "development";
    assert.equal(service.isReferralAdmin("zhanlian@bu.edu"), true);
    process.env.APP_ENV = "staging";
    process.env.APP_URL = "https://staging.outlierfit.shop/";
    assert.equal(service.isReferralAdmin("STAGING-ADMIN@EXAMPLE.INVALID"), true);
    assert.equal(service.isReferralAdmin("zhanlian@bu.edu"), false);
    for (const origin of ["https://outlierfit.shop", "https://staging.outlierfit.shop.example.invalid"]) {
      process.env.APP_URL = origin;
      assert.equal(service.isReferralAdmin("staging-admin@example.invalid"), false);
    }
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

/** Rejects self and returning buyers before quoting a discount; requests cannot supply their own reward amount. */
test("referral quotes reject self referrals and previous paid orders", async () => {
  let owner = 1;
  let priorOrder = false;
  const db = {
    /** Models only read results; all code/owner lookups retain parameterized inputs. */
    async query(sql, values) {
      if (sql.includes("FROM referral_codes")) { assert.equal(values[0], "OF" + "A".repeat(20)); return { rows: [{ user_id: owner }] }; }
      if (sql.includes("FROM orders WHERE")) return { rows: priorOrder ? [{ id: 10 }] : [] };
      return { rows: [{ earned: 500, spent: 0, held: 0 }] };
    },
  };
  const service = load("lib/server/referrals.ts", { "@/backend/database/pool": db, "@/lib/referrals": policy });
  const code = "OF" + "A".repeat(20);
  await assert.rejects(service.quoteReferral(1, code, false, 2499), /own referral/);
  owner = 2;
  priorOrder = true;
  await assert.rejects(service.quoteReferral(1, code, false, 2499), /first paid order/);
  priorOrder = false;
  assert.equal((await service.quoteReferral(1, code, true, 2499)).totalDiscountCents, 1000);
});

/** Verifies gross and net Stripe values independently, e.g. $43.94 gross must become exactly $38.94 after $5 off. */
test("Stripe referral validation rejects a missing or altered discount", () => {
  const payments = load("lib/server/orderPayments.ts", {
    "@/backend/database/pool": {}, "@/lib/invoice": {}, "@/lib/domestic-shipping": {},
  });
  const payload = { subtotalUsd: 34.99, shippingUsd: 8.95, totalUsd: 38.94, shippingMethod: "USPS",
    shippingAddressId: 1, billingAddressId: 1, referralReservationId: "12345678-1234-1234-1234-123456789abc",
    referralDiscountCents: 500, referralCreditCents: 0, items: [{ cartItemId: "1-1", quantity: 1, unitPriceUsd: 34.99 }] };
  assert.equal(payments.isValidCheckoutOrderPayload(payload), true);
  assert.equal(payments.isValidCheckoutOrderPayload({ ...payload, referralDiscountCents: 501 }), false);
  assert.equal(payments.isValidCheckoutOrderPayload({ ...payload, referralCreditCents: -1 }), false);
  const checkoutSession = { amount_subtotal: 4394, amount_total: 3894, currency: "usd", total_details: { amount_discount: 500 } };
  payments.assertStripePaymentMatchesCheckoutPayload({ payload, checkoutSession, paymentIntent: { amount_received: 3894, currency: "usd" } });
  for (const changed of [{ amount_total: 4394 }, { total_details: { amount_discount: 0 } }, { amount_subtotal: 3894 }]) {
    assert.throws(() => payments.assertStripePaymentMatchesCheckoutPayload({ payload, checkoutSession: { ...checkoutSession, ...changed } }), /does not match/);
  }
});

/** Confirms the invoice retains A's code and never subtracts $5 twice from an already-net $38.94 order. */
test("referral invoice includes its code and net total before and after payment linking", async () => {
  const code = "OF" + "A".repeat(20);
  let linked = false;
  const service = load("lib/server/orderInvoiceStore.ts", { "@/backend/database/pool": {
    /** Returns owned reservation snapshots while checking the SQL order/user join. */
    async query(sql, values) {
      if (sql.includes("FROM orders o")) {
        assert.deepEqual(values, [42, 2]);
        assert.match(sql, /rc\.user_id = o\.user_id/);
        assert.match(sql, /rc\.state = 'consumed'/);
        return { rows: [{ invoice_number: "OF-FIXTURE-42", paid_at: "2026-11-28T12:00:00Z", customer_email: "buyer@example.invalid",
          subtotal_usd: "34.99", shipping_usd: "8.95", total_usd: "38.94", shipping_method: "USPS",
          referral_code: code, has_referral_benefits: true, discount_amount: 500, discount_currency: "usd", paid_amount: linked ? 3894 : null }] };
      }
      return { rows: [{ quantity: 1, snapshot_price: "34.99", product_name: "Fixture Shirt", color: "White", size: "M" }] };
    },
  } });
  for (linked of [false, true]) {
    const invoice = await service.getInvoicePayloadForOrder(2, 42);
    assert.equal(invoice.referralCode, code);
    assert.equal(invoice.discountAmountUsd, 5);
    assert.equal(invoice.totalUsd, 38.94);
    const pdf = Buffer.from(load("lib/invoice.ts").buildInvoicePdf(invoice)).toString("latin1");
    for (const value of ["Referral code", code, "Discount", "-$5.00", "$38.94"]) assert.ok(pdf.includes(`(${value}) Tj`));
  }
});

/** Tests SQL maturity, parallel credit holds and admin filters in an isolated schema; opt in with RUN_REFERRAL_DB_TESTS=1. */
test("referral delivery, returns, refunds and concurrent credit reservations", { skip: process.env.RUN_REFERRAL_DB_TESTS !== "1" }, async () => {
  const { getServerEnv } = require("../../backend/env");
  assert.ok(["localhost", "127.0.0.1"].includes(getServerEnv("PGHOST")), "Integration fixture is local-only");
  assert.equal(getServerEnv("PGPORT"), "5433", "Refusing a non-dev database port");
  assert.equal(getServerEnv("PGDATABASE"), "clothes", "Refusing a non-dev database");
  const pool = require("../../backend/database/pool");
  const schema = "referral_test_" + randomUUID().replaceAll("-", "");
  const fixture = await pool.connect();
  try {
    await fixture.query(`CREATE SCHEMA "${schema}"`);
    await fixture.query(`SET search_path TO "${schema}"`);
    await fixture.query(`CREATE TABLE users(id integer PRIMARY KEY,email text,email_verified boolean DEFAULT true);
      CREATE TABLE orders(id bigserial PRIMARY KEY,user_id integer REFERENCES users(id),paid_at timestamptz DEFAULT now(),
        payment_status text DEFAULT 'paid',shipment_status text DEFAULT 'unshipped',updated_at timestamptz DEFAULT now());`);
    const statements = [];
    require("../../migrations/2026112800000_referral_store_credit.js").up({
      /** Captures the real additive migration so fixture tables cannot drift from production referral storage. */
      sql: statement => statements.push(statement),
    });
    for (const sql of statements) await fixture.query(sql);
    const db = {
      /** Confines every service transaction to the random test schema, never public customer data. */
      async connect() {
        const client = await pool.connect();
        try { await client.query(`SET search_path TO "${schema}"`); return client; }
        catch (error) { client.release(); throw error; }
      },
      /** Executes one scoped read/write and always returns its connection to the pool. */
      async query(sql, values) {
        const client = await this.connect();
        try { return await client.query(sql, values); } finally { client.release(); }
      },
    };
    const service = load("lib/server/referrals.ts", { "@/backend/database/pool": db, "@/lib/referrals": policy });
    await fixture.query("INSERT INTO users(id,email) VALUES(1,'owner@example.invalid'),(2,'buyer@example.invalid'),(3,'new@example.invalid')");
    await fixture.query("INSERT INTO orders(id,user_id) VALUES(1,2),(2,1)");
    await fixture.query("INSERT INTO referral_rewards(order_id,referrer_id,referee_id) VALUES(1,1,2)");
    assert.equal((await service.listReferralBonuses(1)).bonuses[0].status, "awaiting_delivery");
    assert.equal((await service.referralBalance(1)).balanceCents, 0);
    await fixture.query("UPDATE orders SET delivered_at=now()-interval '29 days',shipment_status='received by customer' WHERE id=1");
    assert.equal((await service.listReferralBonuses(1)).bonuses[0].status, "pending");
    await fixture.query("UPDATE orders SET delivered_at=now()-interval '31 days' WHERE id=1");
    assert.equal((await service.referralBalance(1)).balanceCents, 500);
    await fixture.query("UPDATE orders SET shipment_status='returned on the way' WHERE id=1");
    assert.equal((await service.referralBalance(1)).balanceCents, 0);
    await fixture.query("UPDATE orders SET shipment_status='received by customer' WHERE id=1");
    const parallel = await Promise.allSettled([service.reserveReferral(1, "", true, 2499), service.reserveReferral(1, "", true, 2499)]);
    assert.equal(parallel.filter(result => result.status === "fulfilled").length, 1);
    const hold = parallel.find(result => result.status === "fulfilled").value;
    assert.equal((await service.referralBalance(1)).reservedCents, 500);
    assert.equal((await service.referralBalance(1)).balanceCents, 0);
    await service.attachReferralSession(hold.id, "cs_test_owned_fixture");
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await service.consumeReferral(client, 1, "cs_test_owned_fixture", 2, hold.id);
      await client.query("COMMIT");
      await client.query("BEGIN");
      await assert.rejects(service.consumeReferral(client, 1, "cs_test_owned_fixture", 2, hold.id), /unavailable/);
      await client.query("ROLLBACK");
    } finally { client.release(); }
    assert.equal((await service.referralBalance(1)).balanceCents, 0);
    await fixture.query("UPDATE orders SET payment_status='refunded' WHERE id=2");
    assert.equal((await service.referralBalance(1)).balanceCents, 500);
    await fixture.query("UPDATE orders SET referral_disqualified=true WHERE id=1");
    assert.equal((await service.referralBalance(1)).balanceCents, 0);

    // Put 51 newer, unrelated bonuses ahead of order 1 so post-pagination filtering would miss it.
    await fixture.query(`INSERT INTO orders(id,user_id,delivered_at)
      SELECT id,2,now()-interval '1 day' FROM generate_series(100,150) AS ids(id)`);
    await fixture.query(`INSERT INTO referral_rewards(order_id,referrer_id,created_at)
      SELECT id,3,now()+interval '1 day' FROM generate_series(100,150) AS ids(id)`);
    const filtered = await service.listReferralBonuses(null, 1, { referrer: "OWNER@EXAMPLE", status: "cancelled" });
    assert.deepEqual(filtered.bonuses.map(bonus => Number(bonus.orderId)), [1]);
    assert.equal(filtered.hasMore, false);
    assert.equal((await service.listReferralBonuses(null, 1, { referrer: "owner", status: "pending" })).bonuses.length, 0);
    assert.equal((await service.listReferralBonuses(null, 2, { status: "pending" })).bonuses.length, 1);
    assert.equal((await service.listReferralBonuses(null, 1, { referrer: "%" })).bonuses.length, 0);
  } finally {
    await fixture.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    fixture.release();
    await pool.end();
  }
});
