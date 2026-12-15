/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS matches the repository's Node test runner. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const ts = require("typescript");
const bcrypt = require("bcryptjs");

/** Loads real source with isolated dependencies, e.g. a fixture pool replaces all production SQL access. */
function load(relative, mocks = {}) {
  const filename = path.resolve(__dirname, "../..", relative);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  /** Resolves injected dependencies before native modules, e.g. never opens the configured production pool. */
  loaded.require = function dependency(id) {
    return Object.hasOwn(mocks, id) ? mocks[id] : Module.prototype.require.call(this, id);
  };
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText, filename);
  return loaded.exports;
}

/** Exercises actual JWT/session callbacks, e.g. a client update cannot upgrade version 1 to version 2. */
test("session callbacks reject revoked, legacy, invalid and unavailable account state", async t => {
  let state = { verifiedEmail: true, sessionVersion: 2 };
  let unavailable = false;
  const errors = t.mock.method(console, "error", () => {});
  const { authOptions } = load("lib/auth.ts", {
    "@/lib/server/storeApi": {},
    "@/lib/server/authUserStore": {
      /** Returns the selected account authority, e.g. null represents a deleted account. */
      getUserSessionState: async () => {
        if (unavailable) throw new Error("fixture database unavailable");
        return state;
      },
      /** Reproduces the former verification-only boundary when running this test against the old source. */
      isUserEmailVerified: async () => state?.verifiedEmail === true,
    },
  });
  /** Sends a JWT through both callbacks, as the NextAuth session handler does on each server access. */
  async function read(token, extra = {}) {
    const checked = await authOptions.callbacks.jwt({ token: { ...token }, ...extra });
    return authOptions.callbacks.session({ session: { user: { email: "buyer@example.invalid" } }, token: checked });
  }
  const valid = { userId: "7", verifiedEmail: true, sessionVersion: 2 };
  assert.equal((await read(valid)).user.id, "7");
  for (const sessionVersion of [undefined, null, "2", -1, 1, 2.5, NaN]) {
    assert.equal((await read({ ...valid, sessionVersion }, {
      trigger: "update", session: { sessionVersion: 2, user: { sessionVersion: 2 } },
    })).user, undefined);
  }
  for (state of [null, { verifiedEmail: false, sessionVersion: 2 }, { verifiedEmail: true, sessionVersion: 3 }]) {
    assert.equal((await read(valid)).user, undefined);
  }
  assert.equal((await read({})).user, undefined);
  unavailable = true;
  assert.equal((await read(valid)).user, undefined);
  assert.equal(errors.mock.callCount(), 1);
});

/** Keeps storefront DTOs free of internal fields even if a database fixture includes extra cost columns. */
test("public catalog preserves prices and galleries without exposing purchasing costs", async () => {
  const queries = [];
  const controller = load("backend/controllers/productsController.js", {
    "../database/pool": {
      /** Supplies deliberately sensitive rows to challenge output field selection. */
      async query(sql) {
        queries.push(sql);
        return { rows: [{ product_id: 13, name: "Cotton Shirt", product_name: "Cotton Shirt", variant_id: 4,
          sku: "9653", color: "White", size: "M", price_usd: "49.90", cost_rmb: "88.00",
          qty: 3, weight_kg: "0.45", garment_chest_cm: "106", image_link: "/products/test/front.webp" }] };
      },
    },
  });
  for (const [method, params] of [["getProductById", { id: "13" }],
    ["getProductsByStyleName", { styleName: "Shirts" }], ["getAllProducts", {}]]) {
    const response = await controller[method]({ params });
    assert.equal(response.status, 200);
    const product = await response.json();
    assert.doesNotMatch(JSON.stringify(product), /cost_rmb|88\.00/);
    if (method === "getProductById") {
      assert.equal(product.variants[0].price_usd, 49.9);
      assert.equal(product.variants[0].qty, 3);
      assert.equal(product.variants[0].garment_measurements.chest_cm, 106);
      assert.ok(product.variants[0].images.includes("/products/test/front.webp"));
    }
  }
  for (const sql of queries) assert.doesNotMatch(sql, /cost_rmb/);
});

const database = process.env.SESSION_REVOCATION_TEST_DATABASE_URL;

/** Runs real reset SQL and session callbacks in an isolated schema, e.g. both old device sessions fail after reset. */
test("password reset atomically revokes devices and rejects token reuse while new logins work", { skip: !database }, async () => {
  const { Pool } = require("pg");
  const schema = `session_test_${randomUUID().replaceAll("-", "")}`;
  const pool = new Pool({ connectionString: database, options: `-c search_path=${schema}` });
  const passwordReset = load("backend/services/passwordReset.js", {
    "../env": { getServerEnv: () => undefined },
  });
  const auth = load("backend/controllers/authController.js", {
    "../database/pool": pool,
    "../services/emailVerification": {},
    "../services/passwordReset": passwordReset,
  });
  const store = load("lib/server/authUserStore.ts", { "@/backend/database/pool": pool });
  const { authOptions } = load("lib/auth.ts", {
    "@/lib/server/authUserStore": store,
    "@/lib/server/storeApi": {
      /** Uses the real credential check without sending mail or calling an HTTP endpoint. */
      loginAccount: (email, password) => auth.login({ body: { email, password } }),
    },
  });
  const oldPassword = "Old-test-password-123!";
  const newPassword = "New-test-password-456!";
  /** Mints a session through the actual credentials provider and version-checking JWT callback. */
  async function login(password) {
    const provider = authOptions.providers[0];
    const user = await provider.options.authorize({ email: "buyer@example.invalid", password }, { headers: {} });
    assert.ok(user);
    return authOptions.callbacks.jwt({ token: {}, user });
  }
  /** Resolves current authority into a customer identity, e.g. revoked cookies have no session.user. */
  async function session(token) {
    return authOptions.callbacks.session({ session: { user: {} },
      token: await authOptions.callbacks.jwt({ token: { ...token } }) });
  }
  try {
    await pool.query(`CREATE SCHEMA "${schema}";
      CREATE TABLE users (id serial PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL,
        email_verified boolean NOT NULL DEFAULT true);`);
    // Exercise the additive migration twice: it must preserve existing accounts and be bootstrap-compatible.
    const statements = [];
    require("../../migrations/2026120300000_user_session_version").up({
      /** Captures the real additive DDL, e.g. an existing account receives version 0. */
      sql: statement => statements.push(statement),
    });
    await pool.query("INSERT INTO users (email, password_hash) VALUES ($1, $2)",
      ["buyer@example.invalid", await bcrypt.hash(oldPassword, 4)]);
    await pool.query(statements[0]);
    await pool.query(statements[0]);
    const first = await login(oldPassword);
    const second = await login(oldPassword);
    let presentedToken = first;
    let orderReads = 0;
    const orders = load("app/api/profile/orders/route.ts", {
      "next-auth": {
        /** Revalidates the presented device token instead of bypassing the application's callbacks. */
        getServerSession: () => session(presentedToken),
      },
      "@/lib/auth": { authOptions },
      "@/lib/server/profileStore": {},
      "@/backend/database/pool": {
        /** Records authorized order reads; revoked sessions must return before this query. */
        query: async () => { orderReads++; return { rows: [] }; },
      },
    });
    assert.equal(first.sessionVersion, 0);
    assert.equal((await session(first)).user.id, "1");
    assert.equal((await orders.GET()).status, 200);
    assert.equal(orderReads, 1);
    const { rawToken, hashedToken, expiresAt } = passwordReset.createPasswordResetToken();
    await pool.query("UPDATE users SET password_reset_token = $1, password_reset_expires = $2", [hashedToken, expiresAt]);
    const request = { body: { email: "buyer@example.invalid", token: rawToken, password: newPassword } };
    assert.equal((await auth.resetPassword({ body: { ...request.body, token: "wrong-token" } })).status, 400);
    assert.equal((await session(first)).user.id, "1");
    const results = await Promise.all([auth.resetPassword(request), auth.resetPassword(request)]);
    assert.deepEqual(results.map(response => response.status).sort(), [200, 400]);
    for (const token of [first, second]) assert.equal((await session(token)).user, undefined);
    assert.equal((await orders.GET()).status, 401);
    assert.equal(orderReads, 1);
    assert.equal((await auth.resetPassword(request)).status, 400);
    await assert.rejects(login(oldPassword), /Invalid credentials/);
    const fresh = await login(newPassword);
    assert.equal(fresh.sessionVersion, 1);
    assert.equal((await session(fresh)).user.id, "1");
    presentedToken = fresh;
    assert.equal((await orders.GET()).status, 200);
    assert.equal(orderReads, 2);
    // An authorization result from before reset must not be upgraded if JWT issuance occurs afterward.
    const raced = await authOptions.callbacks.jwt({ token: {}, user: { id: "1", verifiedEmail: true, sessionVersion: 0 } });
    assert.equal((await session(raced)).user, undefined);
    await pool.query("UPDATE users SET deleted_at = NOW()");
    assert.equal((await session(fresh)).user, undefined);
  } finally {
    try { await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
    finally { await pool.end(); }
  }
});

/** Checks bucket gallery order across catalog routes, including the two white Z8038 views. */
test("shirt catalog routes preserve curated white galleries and registered photos for other colors", async () => {
  for (const sku of ["9653", "Z8038"]) {
    const curated = sku === "9653"
      ? ["/api/product-images/9653/1.webp", "/api/product-images/9653/2.webp", "/api/product-images/9653/3.webp"]
      : ["/api/product-images/Z8038/1.webp", "/api/product-images/Z8038/2.webp"];
    for (const color of ["White", "Black"]) {
      const photos = [1, 2].map(n => "/api/product-images/" + sku + "/" + n + ".jpg");
      const whiteGallery = sku === "9653" ? [...curated, ...photos] : curated;
      const expected = color === "White" ? whiteGallery : photos;
      const controller = load("backend/controllers/productsController.js", {
        "../database/pool": {
          /** Supplies joined image rows for one variant, including two registered cloud photos. */
          query: async () => ({ rows: photos.map(image_link => ({
            product_id: 13, variant_id: 4, sku, color, size: "M", price_usd: "19.90", image_link,
          })) }),
        },
      });
      for (const [method, params] of [["getProductById", { id: "13" }],
        ["getProductsByStyleName", { styleName: "Shirts" }], ["getAllProducts", {}]]) {
        const response = await controller[method]({ params });
        assert.equal(response.status, 200);
        const result = await response.json();
        assert.deepEqual(method === "getProductById" ? result.variants[0].images : result[0].photos, expected);
      }
    }
  }
});
