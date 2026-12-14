/** Adds a password-bound session generation, e.g. resetting version 0 revokes all version 0 cookies. */
exports.up = pgm => {
  pgm.sql(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version integer NOT NULL DEFAULT 0
      CHECK (session_version >= 0);
  `);
};

// Preserve revocation history when rolling back application code.
exports.down = false;
