/** Adds ordinary-user referral rewards and checkout credit holds, e.g. a $5 reward matures 30 days after delivery. */
exports.up = pgm => {
  pgm.sql(`
    ALTER TABLE orders ADD COLUMN delivered_at timestamptz;
    ALTER TABLE orders ADD COLUMN referral_disqualified boolean NOT NULL DEFAULT false;
    CREATE TABLE referral_codes (
      user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      code text UNIQUE NOT NULL CHECK (code ~ '^OF[A-F0-9]{20}$'),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE referral_rewards (
      id bigserial PRIMARY KEY,
      order_id bigint UNIQUE NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      referrer_id integer REFERENCES users(id) ON DELETE SET NULL,
      referee_id integer UNIQUE REFERENCES users(id) ON DELETE SET NULL,
      amount_cents integer NOT NULL DEFAULT 500 CHECK (amount_cents = 500),
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (referrer_id <> referee_id)
    );
    CREATE INDEX referral_rewards_referrer_idx ON referral_rewards(referrer_id);
    CREATE TABLE referral_checkouts (
      id uuid PRIMARY KEY,
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      referrer_id integer REFERENCES users(id) ON DELETE SET NULL,
      code text,
      discount_cents integer NOT NULL CHECK (discount_cents IN (0, 500)),
      credit_cents integer NOT NULL CHECK (credit_cents >= 0),
      stripe_session_id text UNIQUE,
      order_id bigint UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
      state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved', 'consumed', 'released')),
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (referrer_id <> user_id),
      CHECK (discount_cents = 0 OR code IS NOT NULL)
    );
    CREATE UNIQUE INDEX referral_checkouts_active_user_idx ON referral_checkouts(user_id) WHERE state = 'reserved';
    CREATE TABLE referral_admin_events (
      id bigserial PRIMARY KEY,
      order_id bigint NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      admin_user_id integer REFERENCES users(id) ON DELETE SET NULL,
      action text NOT NULL,
      note text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE referral_payment_reversals (
      stripe_payment_intent_id text PRIMARY KEY,
      fully_refunded boolean NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
};

// A rollback would destroy issued credit and its audit trail; use a forward migration instead.
exports.down = false;
