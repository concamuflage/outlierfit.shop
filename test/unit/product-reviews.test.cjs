/* eslint-disable @typescript-eslint/no-require-imports -- Jenkins discovers these CommonJS tests via test/unit/*.test.cjs. */
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { test } = require("node:test");
const { Pool } = require("pg");
const ts = require("typescript");

/** Loads a review module with test dependencies, e.g. the route receives a synthetic session. */
function loadReviewSource(relativePath, dependencies = {}) {
  const filename = path.resolve(__dirname, "../..", relativePath);
  const source = new Module(filename, module);
  source.filename = filename;
  /** Resolves mocks and ordinary dependencies, e.g. the review store receives the fixture pool. */
  source.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  source._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText, filename);
  return source.exports;
}

const testDatabase = process.env.PRODUCT_REVIEWS_TEST_DATABASE_URL;
const reviewText = "It's a <b>comfortable</b> fit.";
const replyText = "We're glad it fits. <b>Thank you.</b>";

/** Exercises the real route, migration, and SQL in an isolated PostgreSQL schema. */
test("product reviews require a paid purchase and accept one public admin reply", { skip: !testDatabase }, async () => {
  const schema = `reviews_test_${randomUUID().replaceAll("-", "")}`;
  const pool = new Pool({ connectionString: testDatabase, options: `-c search_path=${schema}` });
  const originalAppUrl = process.env.APP_URL;
  const shopOrigin = "https://shop.example.invalid";
  let sessionId;
  const store = loadReviewSource("lib/server/productReviews.ts", {
    "@/backend/database/pool": pool,
    "@/lib/product-reviews": loadReviewSource("lib/product-reviews.ts"),
    "@/lib/server/storeAdmin": loadReviewSource("lib/server/storeAdmin.ts", {
      "@/backend/env": {
        /** Places the fixture accounts on the shared development admin allowlist. */
        getServerEnv: key => ({
          APP_ENV: "development",
          ADMIN_EMAILS: " ADMIN@example.invalid, pending@example.invalid, deleted@example.invalid ",
        })[key],
      },
    }),
  });
  const route = loadReviewSource("app/api/products/[productId]/reviews/route.ts", {
    "next-auth": {
      /** Represents the selected fixture account, e.g. "12" is the refunded buyer. */
      getServerSession: async () => sessionId ? { user: { id: sessionId } } : null,
    },
    "@/lib/auth": { authOptions: {} },
    "@/lib/product-reviews": loadReviewSource("lib/product-reviews.ts"),
    "@/lib/server/productReviews": store,
  });
  const endpoint = "http://localhost:3000/api/products/13/reviews";
  const context = { params: Promise.resolve({ productId: "13" }) };

  /** Sends a JSON review using the test's active account, e.g. buyer 11 submits five stars. */
  function post(body = { rating: 5, comment: `  ${reviewText}  ` }, origin = new URL(endpoint).origin) {
    return route.POST(new Request(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json", origin }, body: JSON.stringify(body),
    }), context);
  }

  /** Sends a staff reply for the selected review, e.g. review 1 receives "Thank you." */
  function reply(reviewId, text = `  ${replyText}  `, { productId = 13, origin = shopOrigin } = {}) {
    return route.PATCH(new Request(`http://localhost:3000/api/products/${productId}/reviews`, {
      method: "PATCH", headers: { "Content-Type": "application/json", origin },
      body: JSON.stringify({ reviewId, reply: text }),
    }), { params: Promise.resolve({ productId: String(productId) }) });
  }

  /** Reads a public review page with the active account's eligibility flags. */
  async function read(page = 1) {
    const response = await route.GET(new Request(`${endpoint}?page=${page}`), context);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    return response.json();
  }

  try {
    process.env.APP_URL = shopOrigin;
    await pool.query(`
      CREATE SCHEMA "${schema}";
      CREATE TABLE products (id integer PRIMARY KEY);
      CREATE TABLE users (id integer PRIMARY KEY, email_verified boolean, deleted_at timestamptz);
      CREATE TABLE product_variants (id integer PRIMARY KEY, product_id integer REFERENCES products(id));
      CREATE TABLE orders (id bigint PRIMARY KEY, user_id integer REFERENCES users(id), payment_status text);
      CREATE TABLE orders_variants (
        order_id integer REFERENCES orders(id), variant_id integer REFERENCES product_variants(id), quantity integer
      );
      INSERT INTO products VALUES (13), (14);
      INSERT INTO users VALUES (11, true), (12, true), (13, true), (14, false), (15, true);
      INSERT INTO product_variants VALUES (1, 13), (2, 14);
      INSERT INTO orders VALUES (1, 11, 'paid'), (2, 12, 'refunded'), (3, 13, 'paid'),
        (4, 14, 'paid'), (5, 15, 'unpaid');
      INSERT INTO orders_variants VALUES (1, 1, 2), (2, 1, 1), (3, 2, 1), (4, 1, 1), (5, 1, 1);
    `);
    const statements = [];
    require("../../migrations/2026112900000_product_reviews").up({
      /** Collects the actual migration SQL before executing it in the fixture schema. */
      sql: statement => statements.push(statement),
    });
    await pool.query(statements.join("\n"));
    await pool.query(`
      ALTER TABLE users ADD COLUMN email text;
      INSERT INTO users (id, email_verified, deleted_at, email) VALUES
        (16, true, NULL, 'admin@example.invalid'),
        (17, false, NULL, 'pending@example.invalid'),
        (18, true, now(), 'deleted@example.invalid');
    `);
    require("../../migrations/2026113000000_product_review_replies").up({
      /** Executes the reply migration in the fixture schema. */
      sql: statement => statements.push(statement),
    });
    await pool.query(statements.at(-1));

    assert.equal((await post()).status, 401);
    assert.deepEqual(await read(), { reviews: [], count: 0, averageRating: null, canReview: false, hasReviewed: false, canReply: false });
    for (const id of ["12", "13", "14", "15"]) {
      sessionId = id;
      assert.equal((await post()).status, 403);
      assert.equal((await read()).canReview, false);
    }

    sessionId = "11";
    assert.equal((await read()).canReview, true);
    assert.equal((await post({ rating: 6, comment: "Fits well." })).status, 400);
    assert.equal((await post({ rating: 4.5, comment: "Fits well." })).status, 400);
    assert.equal((await post({ rating: 4, comment: "   " })).status, 400);
    assert.equal((await post({ rating: 4, comment: "x".repeat(2001) })).status, 400);
    assert.equal((await post({ rating: 4, comment: "a\0b" })).status, 400);
    assert.equal((await post({ rating: 4, comment: { text: "Fits well." } })).status, 400);
    assert.equal((await post(undefined, "https://example.invalid")).status, 403);
    // The public shop origin can differ from the internal route URL behind a proxy.
    const submitted = await Promise.all([post(), post(undefined, shopOrigin)]);
    assert.deepEqual(submitted.map(response => response.status).sort(), [201, 409]);

    const own = await read();
    assert.equal(own.hasReviewed, true);
    assert.equal(own.averageRating, 5);
    assert.equal(own.count, 1);
    assert.deepEqual(Object.keys(own.reviews[0]).sort(), ["adminReply", "comment", "createdAt", "id", "rating"]);
    assert.equal(own.reviews[0].comment, reviewText);
    assert.equal(own.reviews[0].adminReply, null);
    await pool.query(`
      INSERT INTO users SELECT id, true FROM generate_series(21, 30) id;
      INSERT INTO product_reviews (product_id, user_id, rating, comment)
      SELECT 13, id, 4, 'Additional review' FROM generate_series(21, 30) id;
    `);
    sessionId = undefined;
    const firstPage = await read();
    const secondPage = await read(2);
    assert.equal(firstPage.canReview, false);
    assert.equal(firstPage.hasReviewed, false);
    assert.equal(firstPage.count, 11);
    assert.equal(firstPage.reviews.length, 10);
    assert.equal(secondPage.averageRating, (5 + 10 * 4) / 11);
    assert.deepEqual(secondPage.reviews, own.reviews);
    const reviewId = own.reviews[0].id;
    assert.equal((await reply(reviewId)).status, 401);
    for (const id of ["11", "17", "18"]) {
      sessionId = id;
      assert.equal((await read()).canReply, false);
      assert.equal((await reply(reviewId)).status, 403);
    }
    sessionId = "16";
    assert.equal((await read()).canReply, true);
    assert.equal((await reply(reviewId, " ")).status, 400);
    assert.equal((await reply(reviewId, "x".repeat(2001))).status, 400);
    assert.equal((await reply(reviewId, "a\0b")).status, 400);
    assert.equal((await reply(reviewId, { text: "Thank you." })).status, 400);
    assert.equal((await reply(reviewId, "Thank you.", { origin: "https://other.example.invalid" })).status, 403);
    assert.equal((await reply(reviewId, undefined, { productId: 14 })).status, 404);
    const replies = await Promise.all([reply(reviewId), reply(reviewId)]);
    assert.deepEqual(replies.map(response => response.status).sort(), [200, 409]);
    assert.deepEqual(await replies.find(response => response.ok).json(), { reply: replyText });
    sessionId = undefined;
    const repliedPage = await read(2);
    assert.equal(repliedPage.canReply, false);
    assert.equal(repliedPage.reviews[0].adminReply, replyText);
    assert.equal(repliedPage.averageRating, secondPage.averageRating);
    await pool.query("UPDATE users SET deleted_at = now() WHERE id = 30");
    assert.equal((await read()).count, 10);
  } finally {
    if (originalAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = originalAppUrl;
    try {
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await pool.end();
    }
  }
});
