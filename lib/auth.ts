import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { loginAccount } from "@/lib/server/storeApi";
import { getUserSessionState } from "@/lib/server/authUserStore";

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      /** Binds sign-in to the checked password version, e.g. a concurrent reset cannot upgrade an old login. */
      async authorize(credentials, request) {
        if (!credentials?.email || !credentials?.password) return null;
        const response = await loginAccount(
          credentials.email,
          credentials.password,
          new Headers(request.headers as Record<string, string>)
        );
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(payload?.error || "Invalid email or password.");
        }
        if (!payload?.id || !payload?.email) return null;
        if (payload.emailVerified === false) {
          throw new Error("Please verify your email before signing in.");
        }
        if (!Number.isSafeInteger(payload.sessionVersion) || payload.sessionVersion < 0) return null;
        return {
          id: String(payload.id),
          email: payload.email,
          name: [payload.firstName, payload.lastName].filter(Boolean).join(" ").trim() || payload.email,
          verifiedEmail: true,
          sessionVersion: payload.sessionVersion,
        };
      },
    }),
  ],
  session: { strategy: "jwt" },
  callbacks: {
    /** Rejects revoked and legacy sessions, e.g. JWT version 2 fails after the database advances to 3. */
    async jwt({ token, user }) {
      if (user?.id) {
        token.userId = user.id;
        token.sessionVersion = user.sessionVersion;
      }
      token.verifiedEmail = false;
      if (typeof token.userId === "string") {
        try {
          const current = await getUserSessionState(token.userId);
          // Never adopt the database version on renewal or from a client session-update payload.
          // Legacy cookies without a version must sign in again instead of surviving a past reset.
          token.verifiedEmail = current?.verifiedEmail === true &&
            Number.isSafeInteger(token.sessionVersion) && token.sessionVersion === current.sessionVersion;
        } catch (error) {
          console.error("account session check error:", error);
          token.verifiedEmail = false;
        }
      }
      if (!token.verifiedEmail) delete token.userId;
      return token;
    },
    /** Exposes only a revalidated identity, e.g. a revoked version returns a session without user. */
    async session({ session, token }) {
      if (token.verifiedEmail !== true || typeof token.userId !== "string") return { ...session, user: undefined };
      if (session.user && typeof token.userId === "string") session.user.id = token.userId;
      return session;
    },
  },
  pages: { signIn: "/login" },
};
