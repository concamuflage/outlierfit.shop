/* eslint-disable @typescript-eslint/no-require-imports -- The unit runner discovers CommonJS tests. */
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readFileSync } = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { test } = require("node:test");
const { Pool } = require("pg");
const ts = require("typescript");

/** Loads a TS server module with explicit test dependencies, e.g. a temporary PostgreSQL pool. */
function loadSource(file, dependencies = {}) {
  const filename = path.resolve(__dirname, "../..", file);
  const source = new Module(filename, module);
  source.filename = filename;
  /** Resolves aliases to the test's provided dependency when one is configured. */
  source.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  source._compile(ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, filename);
  return source.exports;
}

const database = process.env.ORDER_SHIPMENTS_TEST_DATABASE_URL;

/** Checks shared admin grants with isolated configuration, e.g. ADMIN_EMAILS authorizes a production account. */
test("order and review permissions require ADMIN_EMAILS in all environments", async t => {
  const previousNodeEnv = process.env.NODE_ENV;
  t.after(() => {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });
  const settings = {};
  const env = {
    /** Supplies the same isolated settings to both admin and referral modules, e.g. staging APP_URL. */
    getServerEnv: key => settings[key],
  };
  let deletedAt = null;
  const referralAllowlist = {
    /** Represents an account already authorized for local referral administration. */
    isReferralAdmin: () => true,
  };
  const storeAdmin = loadSource("lib/server/storeAdmin.ts", {
    "@/backend/env": env,
  });
  const { referralUser } = loadSource("lib/server/referralAuth.ts", {
    "@/backend/env": env,
    "next-auth": {
      /** Supplies the test admin's signed-in session. */
      getServerSession: async () => ({ user: { id: "42" } }),
    },
    "@/lib/auth": { authOptions: {} },
    "@/backend/database/pool": {
      /** Returns the verified account record and its current deletion status. */
      query: async () => ({ rows: [{ email: "admin@example.invalid", deleted_at: deletedAt }] }),
    },
    "@/lib/server/referrals": referralAllowlist,
    "@/lib/server/storeAdmin": storeAdmin,
  });
  for (const [environment, appUrl] of [
    ["development", "http://localhost:3000"],
    ["production", "https://staging.outlierfit.shop"],
    ["production", "https://outlierfit.shop"],
  ]) {
    process.env.NODE_ENV = environment;
    settings.APP_URL = appUrl;
    delete settings.ADMIN_EMAILS;
    assert.equal((await referralUser()).canManageOrders, false);
    assert.equal(storeAdmin.isStoreAdmin("admin@example.invalid"), false);
    settings.ADMIN_EMAILS = "";
    assert.equal((await referralUser()).canManageOrders, false);
    settings.ADMIN_EMAILS = "other@example.invalid, ADMIN@example.invalid ";
    assert.equal((await referralUser()).canManageOrders, true);
    assert.equal(storeAdmin.isStoreAdmin("admin@example.invalid"), true);
    assert.equal(storeAdmin.isStoreAdmin("buyer@example.invalid"), false);
  }
  deletedAt = new Date();
  assert.equal((await referralUser()).canManageOrders, false);
});

/** Exercises the shipment route, including saving a shipment when the first email attempt fails. */
test("order admins ship paid orders once and can retry a failed customer notice", { skip: !database }, async t => {
  const schema = `shipments_test_${randomUUID().replaceAll("-", "")}`;
  const pool = new Pool({ connectionString: database, options: `-c search_path=${schema}` });
  const origin = "https://shop.example.invalid";
  let isAdmin = false;
  let deliverySucceeds = false;
  const outbound = [];
  const env = {
    /** Provides isolated test mail settings, e.g. APP_URL=https://shop.example.invalid. */
    getServerEnv: key => ({ APP_URL: origin, RESEND_API_KEY: "test-key", RESEND_FROM_EMAIL: "store@example.invalid" })[key],
  };
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url, "https://api.resend.com/emails");
    outbound.push(request);
    return new Response(deliverySucceeds ? "" : "provider details must stay private", { status: deliverySucceeds ? 200 : 503 });
  });
  t.mock.method(console, "error", () => {});
  const mail = loadSource("lib/server/invoiceEmail.ts", { "@/backend/env": env });
  const store = loadSource("lib/server/adminOrders.ts", {
    "@/backend/database/pool": pool,
    "@/lib/server/invoiceEmail": mail,
  });
  const route = loadSource("app/api/admin/orders/[orderId]/shipment/route.ts", {
    "@/backend/env": env,
    "@/lib/order-shipments": loadSource("lib/order-shipments.ts"),
    "@/lib/server/adminOrders": store,
    "@/lib/server/invoiceEmail": mail,
    "@/lib/server/referralAuth": {
      /** Supplies the active test viewer's order admin permission. */
      referralUser: async () => ({ canManageOrders: isAdmin }),
    },
  });
  const ship = { action: "ship", shippingCarrier: " UPS ", trackingNumber: "1Z999AA10123456784" };

  /** Sends a JSON mutation through the real route, e.g. a shipment for order 42. */
  function patch(orderId, body = ship, requestOrigin = origin) {
    return route.PATCH(new Request(`http://localhost:3000/api/admin/orders/${orderId}/shipment`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: requestOrigin },
      body: JSON.stringify(body),
    }), { params: Promise.resolve({ orderId }) });
  }

  try {
    await pool.query(`
      CREATE SCHEMA "${schema}";
      CREATE TABLE users (id integer PRIMARY KEY, email text, deleted_at timestamptz);
      CREATE TABLE orders (
        id bigint PRIMARY KEY, user_id integer REFERENCES users(id), invoice_number text,
        total_usd numeric DEFAULT 43.94, currency_code char(3) DEFAULT 'USD', payment_status text,
        shipment_status text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
      );
      INSERT INTO users (id, email) VALUES (1, 'buyer@example.invalid');
      INSERT INTO orders (id, user_id, payment_status, shipment_status) VALUES
        (42, 1, 'paid', 'unshipped'), (43, 1, 'refunded', 'unshipped'), (44, 1, 'paid', 'return received');
    `);
    const migration = [];
    require("../../migrations/2026113000001_order_shipments").up({
      /** Captures the migration SQL for execution in the temporary schema. */
      sql: statement => migration.push(statement),
    });
    await pool.query(migration.join("\n"));

    assert.equal((await patch("42")).status, 403);
    isAdmin = true;
    assert.equal((await patch("42", ship, "https://other.example.invalid")).status, 403);
    assert.equal((await patch("42", { ...ship, trackingNumber: "\u0000" })).status, 400);
    assert.equal((await patch("9223372036854775808")).status, 400);
    assert.equal((await patch("43")).status, 409);
    assert.equal((await patch("44")).status, 409);

    const attempts = await Promise.all([patch("42"), patch("42")]);
    assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409]);
    assert.deepEqual(await attempts.find(response => response.ok).json(), {
      emailSent: false, emailError: "Resend rejected the shipping email (HTTP 503).",
    });
    assert.equal(outbound.length, 1);
    const { orders } = await store.listAdminOrders(1);
    assert.deepEqual(orders.map(order => order.shipmentStatus), ["return received", "unshipped", "shipped"]);
    assert.equal(orders[2].shippingCarrier, "UPS");
    assert.equal(orders[2].trackingNumber, ship.trackingNumber);
    assert.equal(orders[2].shipmentEmailSentAt, null);

    deliverySucceeds = true;
    const retries = await Promise.all([patch("42", { action: "retry-email" }), patch("42", { action: "retry-email" })]);
    for (const retry of retries) assert.deepEqual(await retry.json(), { emailSent: true });
    assert.equal(outbound.length, 2);
    assert.equal(outbound[0].headers["Idempotency-Key"], outbound[1].headers["Idempotency-Key"]);
    assert.deepEqual(JSON.parse(outbound[1].body), {
      from: "store@example.invalid",
      to: ["buyer@example.invalid"],
      subject: "Your OutlierFit order #42 has shipped",
      text: "Hi there,\n\n"
        + "Thank you for shopping with OutlierFit! We're happy to let you know that your order #42 has shipped.\n\n"
        + "Shipping company: UPS\nTracking number: 1Z999AA10123456784\n\n"
        + "You can view your order details at the link below.\nhttps://shop.example.invalid/profile/orders\n\n"
        + "We hope you enjoy your order!\n\nBest,\nThe OutlierFit team\n",
    });
    assert.ok((await store.listAdminOrders(1)).orders[2].shipmentEmailSentAt instanceof Date);
  } finally {
    try {
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await pool.end();
    }
  }
});
