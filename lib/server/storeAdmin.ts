import { getServerEnv } from "@/backend/env";

/** Checks the shared order and review allowlist, e.g. ADMIN_EMAILS=admin@example.com grants both permissions. */
export function isStoreAdmin(email: string) {
  const address = email.trim().toLowerCase();
  const allowlist = getServerEnv("ADMIN_EMAILS");
  return Boolean(address && allowlist?.split(",").some(entry => entry.trim().toLowerCase() === address));
}
