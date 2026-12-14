import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  decryptJson,
  decryptString,
  getDataKeyProvider,
  parseCiphertextEnvelope,
  type KeyProvider,
  type AadContext,
} from "../../lib/security/crypto";

type Scope = "attempts" | "feedback";
const page = z
  .array(z.object({ id: z.uuid(), owner_id: z.uuid(), fields: z.record(z.string(), z.unknown()) }))
  .max(50);
type FetchPage = (scope: Scope, after: string | null) => Promise<unknown>;

// This is an ordered pass. Quiesce old writers before using it to authorize retirement.
export async function verifyFields(provider: KeyProvider, read: FetchPage) {
  const ciphertextsByKid: Record<string, number> = Object.create(null);
  let verifiedCiphertexts = 0,
    unencryptedLegacyFields = 0,
    failed = 0;
  for (const scope of ["attempts", "feedback"] as const) {
    let after: string | null = null;
    for (;;) {
      const rows = page.parse(await read(scope, after));
      if (!rows.length) break;
      for (const { id, owner_id, fields } of rows) {
        if (after !== null && id <= after) throw Error("Invalid verification cursor");
        after = id;
        for (const field of scope === "attempts" ? ["transcript", "scratchpad"] : ["report"]) {
          const column = field + "_enc";
          if (!Object.hasOwn(fields, column) || !Object.hasOwn(fields, field))
            throw Error("Missing field in verification page");
          const legacy = fields[field];
          if (
            legacy != null &&
            (typeof legacy === "string"
              ? legacy.length
              : typeof legacy !== "object" || Object.keys(legacy).length)
          )
            unencryptedLegacyFields++;
          const enc = fields[column];
          if (enc === null) continue;
          try {
            const { kid } = parseCiphertextEnvelope(enc);
            ciphertextsByKid[kid] = (ciphertextsByKid[kid] ?? 0) + 1;
            const ctx: AadContext = {
              entity: scope === "attempts" ? "attempt" : "feedback",
              id,
              field,
              ownerId: owner_id,
            };
            if (field === "scratchpad") decryptString(enc, ctx, provider);
            else decryptJson(enc, ctx, provider);
            verifiedCiphertexts++;
          } catch {
            failed++;
          }
        }
      }
    }
  }
  return {
    activeKid: provider.activeKid(),
    verifiedCiphertexts,
    unencryptedLegacyFields,
    ciphertextsByKid,
    failed,
  };
}

export function assertRetirable(result: Awaited<ReturnType<typeof verifyFields>>, kid: string) {
  if (result.failed || result.activeKid === kid || result.ciphertextsByKid[kid])
    throw Error("Cannot retire an active, referenced or unverifiable key.");
}

export async function inspectStoredFields(env: Record<string, string | undefined>) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw Error("Missing database configuration.");
  const origin = new URL(url);
  if (
    (origin.protocol !== "https:" &&
      !(
        origin.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)
      )) ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw Error("Invalid database origin.");
  const db = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init) =>
        fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(30000) }),
    },
  });
  return verifyFields(getDataKeyProvider(env), async (scope, after) => {
    const { data, error } = await db.rpc("crypto_backfill_page", {
      p_scope: scope,
      p_after: after,
      p_limit: 50,
    });
    if (error) throw Error("Database verification unavailable.");
    return data;
  });
}
