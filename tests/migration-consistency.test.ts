import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("migration defines server dependencies and explicit RLS/function grants", async () => {
  const sql = await readFile(
    "supabase/migrations/20261126114350_examify_backend.sql",
    "utf8",
  );
  for (const name of [
    "worker_id",
    "last_activity_at",
    "create_profile",
    "open_voice_job",
    "claim_grading",
    "finish_grading",
    "reserve_ai_use",
    "usage_windows",
  ])
    assert.ok(sql.includes(name), `Missing database dependency ${name}`);
  for (const statement of [
    "ALTER TABLE public.profiles",
    "ALTER TABLE public.interviews",
    "ALTER TABLE public.attempts",
    "ALTER TABLE public.feedback",
    "ALTER TABLE private.usage_windows",
    "REVOKE ALL ON FUNCTION public.open_voice_job(UUID, UUID)",
    "GRANT EXECUTE ON FUNCTION public.open_voice_job(UUID, UUID)\nTO service_role",
  ])
    assert.ok(
      sql.includes(statement),
      `Missing migration statement: ${statement}`,
    );
  for (const statement of [
    "ALTER TABLE public.profiles\nENABLE ROW LEVEL SECURITY",
    "ALTER TABLE public.interviews\nENABLE ROW LEVEL SECURITY",
    "ALTER TABLE public.attempts\nENABLE ROW LEVEL SECURITY",
    "ALTER TABLE public.feedback\nENABLE ROW LEVEL SECURITY",
    "ALTER TABLE private.usage_windows\nENABLE ROW LEVEL SECURITY",
    "REVOKE ALL ON FUNCTION public.open_voice_job(UUID, UUID)\nFROM PUBLIC, anon, authenticated",
  ])
    assert.ok(
      sql.includes(statement),
      `Missing RLS or permission statement: ${statement}`,
    );
});

test("settings and interview source are isolated in the follow-up migration", async () => {
  const base = await readFile(
    "supabase/migrations/20261126114350_examify_backend.sql",
    "utf8",
  );
  const settings = await readFile(
    "supabase/migrations/20261126123826_preferences_and_settings.sql",
    "utf8",
  );
  assert.equal(base.includes("CREATE TABLE public.user_preferences"), false);
  assert.match(settings, /CREATE TABLE public\.user_preferences/);
  assert.match(settings, /ALTER TABLE public\.interviews\s+ADD COLUMN source/);
  assert.match(
    settings,
    /CHECK \(source IN \('form', 'voice', 'quick_start', 'retake'\)\)/,
  );
  assert.match(
    settings,
    /ALTER TABLE public\.user_preferences ENABLE ROW LEVEL SECURITY/,
  );
  assert.match(settings, /CREATE POLICY own_preferences/);
  const scratchpad = await readFile(
    "supabase/migrations/20261126124933_interview_scratchpad.sql",
    "utf8",
  );
  assert.match(scratchpad, /ADD COLUMN scratchpad TEXT NOT NULL DEFAULT ''/);
});
