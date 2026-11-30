import { PGlite } from "@electric-sql/pglite";
// Behavioural catalog of a database built from the given SQL, for schema comparisons.
import { authFixture } from "./billing-test-db";

// Everything that defines behaviour: columns, constraints, indexes, policies,
// function bodies, triggers and grants. Names of system-generated
// constraints are excluded because they depend on creation order.
export const catalogQuery = `
  select 'col ' || table_schema || '.' || table_name || '.' || column_name || ' ' || data_type
         || ' null=' || is_nullable || ' default=' || coalesce(column_default, '-') as item
  from information_schema.columns where table_schema in ('public', 'private')
  union all
  select 'con ' || conrelid::regclass || ' ' || pg_get_constraintdef(oid)
  from pg_constraint where connamespace in ('public'::regnamespace, 'private'::regnamespace)
    and contype <> 'n'
  union all
  select 'idx ' || indexdef from pg_indexes where schemaname in ('public', 'private')
  union all
  select 'pol ' || tablename || '.' || policyname || ' ' || cmd || ' ' || permissive || ' ' || roles::text || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '')
  from pg_policies where schemaname in ('public', 'private')
  union all
  select 'fn ' || p.oid::regprocedure || ' owner=' || pg_get_userbyid(p.proowner) || ' ' || pg_get_functiondef(p.oid)
  from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
  union all
  select 'fnacl ' || p.oid::regprocedure || ' ' || coalesce(array_to_string(p.proacl, ','), 'default')
  from pg_proc p where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
  union all
  select 'trg ' || t.tgname || ' ' || pg_get_triggerdef(t.oid)
  from pg_trigger t join pg_proc f on f.oid = t.tgfoid
  where not t.tgisinternal and f.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
  union all
  select 'grant ' || n.nspname || '.' || c.relname || ' ' || r.rolname || ' ' || p.privilege_type
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  cross join pg_roles r
  -- Compare client access and the service_role operations the app uses; Supabase grants
  -- additional platform-default maintenance privileges to service_role in hosted projects.
  cross join (values ('SELECT'), ('INSERT'), ('UPDATE')) as p(privilege_type)
  where c.relkind = 'r' and n.nspname in ('public', 'private')
    and r.rolname in ('anon', 'authenticated', 'service_role')
    and has_table_privilege(r.rolname, c.oid, p.privilege_type)
  union all
  select 'colgrant ' || c.table_name || '.' || c.column_name || ' authenticated UPDATE'
  from information_schema.columns c
  where c.table_schema = 'public'
    and has_column_privilege('authenticated', c.table_schema || '.' || c.table_name, c.column_name, 'UPDATE')
  union all
  select 'rls ' || relnamespace::regnamespace || '.' || relname || ' ' || relrowsecurity
  from pg_class where relkind = 'r' and relnamespace in ('public'::regnamespace, 'private'::regnamespace)
  order by 1`;

// Function sources keep their comments and layout; compare code only.
export const normalize = (item: string) =>
  item
    .replace(/--[^\n]*/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();

export async function catalogOf(sql: string[]) {
  const db = new PGlite();
  try {
    await db.exec(authFixture);
    for (const s of sql) await db.exec(s);
    return (await db.query<{ item: string }>(catalogQuery)).rows.map((r) => normalize(r.item));
  } finally {
    await db.close();
  }
}
