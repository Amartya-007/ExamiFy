import type { PGlite } from "@electric-sql/pglite";

// Only accepts the disposable Postgres instance created by the local test harness.
export async function seedPracticeOwners(db: PGlite) {
 const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
 await db.query(`insert into auth.users (id,email,created_at)
  values ($1,'first@example.test','2026-01-01T00:00:00Z'),
         ($2,'second@example.test','2026-01-02T00:00:00Z')
  on conflict (id) do nothing`,ids);
 return ids;
}
