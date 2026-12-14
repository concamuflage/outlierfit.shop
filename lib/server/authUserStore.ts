import pool from "@/backend/database/pool";

/** Reads current session authority, e.g. reset version 3 invalidates a JWT issued at version 2. */
export async function getUserSessionState(userId: string) {
  const numericUserId = Number(userId);
  if (!Number.isInteger(numericUserId) || numericUserId <= 0) {
    return null;
  }

  const result = await pool.query(
    `
      SELECT email_verified, session_version
      FROM users
      WHERE id = $1
        AND deleted_at IS NULL
    `,
    [numericUserId]
  );

  const user = result.rows[0];
  if (!user || !Number.isSafeInteger(user.session_version) || user.session_version < 0) return null;
  return { verifiedEmail: user.email_verified === true, sessionVersion: user.session_version as number };
}
