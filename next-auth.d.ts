import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  /** Server-authorized login state, e.g. sessionVersion 3 follows a password reset. */
  interface User {
    verifiedEmail?: boolean;
    sessionVersion?: number;
  }

  interface Session {
    user?: DefaultSession["user"] & {
      id: string;
    };
  }
}

declare module "next-auth/jwt" {
  /** Cookie authority checked against users.session_version; legacy cookies have no version. */
  interface JWT {
    userId?: string;
    verifiedEmail?: boolean;
    sessionVersion?: number;
  }
}
