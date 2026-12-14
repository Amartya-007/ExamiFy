import { z } from "zod";
import { endpoint, HttpError, mfaSession } from "@/lib/http";
import { readJson } from "@/lib/request-body";

const actionSchema = z.union([
  z.strictObject({ action: z.literal("enroll") }),
  z.strictObject({
    action: z.enum(["verify", "disable"]),
    factorId: z.uuid(),
    code: z.string().regex(/^\d{6}$/),
  }),
]);

export function POST(req: Request) {
  return endpoint(req, async () => {
    const session = await mfaSession();
    if (!session) throw new HttpError(401, "Sign in to continue.");
    const { db, user, account, mandatory, enrolled, challenge } = session;
    const input = actionSchema.parse(await readJson(req));
    const factors = (user.factors ?? []).filter((f) => f.factor_type === "totp");
    const denied = new HttpError(403, "This factor cannot be changed.");
    if (
      input.action === "enroll" ||
      factors.some((f) => f.id === input.factorId && f.status === "unverified")
    ) {
      if (account.status !== "active" || enrolled) throw denied;
      const { data, error } = await db.auth.getClaims();
      const now = Date.now() / 1000;
      if (
        error ||
        data?.claims.sub !== user.id ||
        !data.claims.amr?.some(
          (method) =>
            typeof method === "object" &&
            method.method !== "token_refresh" &&
            method.timestamp <= now &&
            method.timestamp > now - 600,
        )
      )
        throw new HttpError(403, "Sign out and sign back in before setting up your authenticator.");
    }
    if (input.action === "enroll") {
      // Replace interrupted setup only. A verified factor must never be silently removed.
      for (const pending of factors.filter(
        (f) => f.status === "unverified" && f.friendly_name === "Examify",
      )) {
        const removed = await db.auth.mfa.unenroll({ factorId: pending.id });
        if (removed.error) throw denied;
      }
      const setup = await db.auth.mfa.enroll({
        factorType: "totp",
        issuer: "Examify",
        friendlyName: "Examify",
      });
      if (setup.error)
        throw new HttpError(503, "Authenticator setup is unavailable. Try again later.");
      return {
        factorId: setup.data.id,
        secret: setup.data.totp.secret,
        qr: setup.data.totp.qr_code,
      };
    }
    const factor = factors.find((f) => f.id === input.factorId);
    if (!factor || (factor.status !== "verified" && (enrolled || account.status !== "active")))
      throw denied;
    if (
      input.action === "disable" &&
      (challenge || mandatory || account.status !== "active" || factor.status !== "verified")
    )
      throw denied;
    const { error } = await db.auth.mfa.challengeAndVerify({
      factorId: factor.id,
      code: input.code,
    });
    if (error)
      throw new HttpError(
        error.status === 429 ? 429 : 400,
        "Check the code or wait for the next code and try again.",
      );
    if (input.action === "disable") {
      const result = await db.auth.mfa.unenroll({ factorId: factor.id });
      if (result.error) throw denied;
      const revoked = await db.auth.signOut({ scope: "global" });
      if (revoked.error)
        throw new HttpError(
          503,
          "Authenticator removed. Sign out of your devices and contact support.",
        );
    }
    return { ok: true };
  });
}
