import { PGlite } from "@electric-sql/pglite";
import { readdir, readFile } from "node:fs/promises";

export const authFixture = `
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb, created_at timestamptz default now(), invited_at timestamptz,email_confirmed_at timestamptz);
    create table auth.sessions(id uuid primary key, user_id uuid, user_agent text,
      not_after timestamptz, refreshed_at timestamp, created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table auth.mfa_factors(user_id uuid references auth.users on delete cascade, status text);
    create function auth.jwt() returns jsonb language sql stable as
      $$select jsonb_build_object('aal',current_setting('request.jwt.claim.aal',true))$$;
    grant usage on schema auth to authenticated;
  `;

// Applies every migration to an in-memory Postgres with a stub auth schema.
export async function migratedDb() {
  const db = new PGlite();
  await db.exec(authFixture);
  const path = "supabase/migrations/";
  for (const file of (await readdir(path)).filter((f) => f.endsWith(".sql")).sort())
    await db.exec(await readFile(path + file, "utf8"));
  return db;
}
