import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { authFixture } from "./billing-test-db";

test("RBAC migration, onboarding and delegation on PostgreSQL", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(authFixture);
  const folder = "supabase/migrations/";
  const files = (await readdir(folder)).filter((f) => f.endsWith(".sql")).sort();
  const rbac = "20261130130000_centralized_rbac.sql";
  assert.ok(files.includes(rbac));
  for (const f of files.filter((name) => name < rbac)) await db.exec(await readFile(folder + f, "utf8"));
  async function account(email: string, meta: Record<string, unknown> = {}) {
    const id = randomUUID();
    await db.query("insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)", [
      id,
      email,
      JSON.stringify(meta),
    ]);
    return id;
  }
  const root = await account("old-admin@example.test"),
    admin = await account("other-admin@example.test"),
    customer = await account("customer@example.test");
  await db.query("update billing_accounts set role='admin' where owner_id in($1,$2)", [
    root,
    admin,
  ]);
  await db.query("update auth.users set created_at='2020-01-01', invited_at=now() where id=$1", [
    admin,
  ]);
  await db.query("update auth.users set created_at='2021-01-01' where id=$1", [root]);
  const migrationSql = await readFile(folder + rbac, "utf8");
  await db.exec(migrationSql);
  const firstAuditCount = (
    await db.query<{ count: number }>(
      "select count(*)::int as count from admin_audit_log where reason='RBAC migration'",
    )
  ).rows[0].count;
  await db.exec(migrationSql);
  const secondAuditCount = (
    await db.query<{ count: number }>(
      "select count(*)::int as count from admin_audit_log where reason='RBAC migration'",
    )
  ).rows[0].count;
  assert.equal(secondAuditCount, firstAuditCount, "rerunning RBAC migration must not duplicate backfill audit rows");
  async function state(id: string) {
    return (
      await db.query<{ role: string; permissions: string[]; account_type: string; status: string }>(
        "select * from account_access where owner_id=$1",
        [id],
      )
    ).rows[0];
  }
  const assign = (actor: string, target: string, role: string) =>
    db.query("select change_account_access($1,$2,'role.assign',$3,'Access review')", [
      actor,
      target,
      role,
    ]);
  const mutate = (
    actor: string,
    action: string,
    id: string | null,
    name: string,
    active: boolean,
    perms: string[],
  ) =>
    db.query<{ id: string }>(
      "select change_role($1,$2,$3,$4,'Role description',$5,$6,'Access review') as id",
      [actor, action, id, name, active, perms],
    );
  const ticket = async (email: string, role = "support", actor = root) => {
    const log = await db.query<{ id: number }>(
      "insert into admin_audit_log(admin_id,action,result) values($1,'user.invite','pending') returning id",
      [actor],
    );
    return (
      await db.query<{ token: string }>(
        "select prepare_staff_invitation($1,$2,$3,'active','E123','People','Onboarding',$4) as token",
        [actor, email, role, log.rows[0].id],
      )
    ).rows[0].token;
  };
  let staff: string, custom: string;
  await t.test("preserves legacy administrators and customers", async () => {
    assert.equal((await state(root)).role, "super_admin");
    assert.equal((await state(admin)).role, "admin");
    assert.equal((await state(customer)).role, "user");
    assert.deepEqual((await state(customer)).permissions, []);
  });
  await t.test(
    "email and Google identities always start as customers, including untrusted metadata",
    async () => {
      for (const provider of ["email", "google"]) {
        const id = await account(provider + "@example.test", {
          provider,
          role: "super_admin",
          permissions: ["admin.access"],
          staff_invitation: randomUUID(),
        });
        const row = await state(id);
        assert.equal(row.role, "user");
        assert.equal(row.account_type, "customer");
        assert.deepEqual(row.permissions, []);
      }
    },
  );
  await t.test(
    "role assignment promotes an account to staff without changing its account credentials",
    async () => {
      await assign(root, customer, "hr");
      assert.equal((await state(customer)).account_type, "staff");
      await assign(root, customer, "user");
      assert.equal((await state(customer)).role, "user");
      assert.equal((await state(customer)).account_type, "staff");
    },
  );
  await t.test(
    "only the provider's invitation transition consumes the matching server-created assignment",
    async () => {
      const email = "invited@example.test";
      const token = await ticket(email);
      staff = await account(email, { staff_invitation: token, role: "super_admin" });
      assert.equal((await state(staff)).role, "user");
      await db.query("update auth.users set invited_at=now() where id=$1", [staff]);
      assert.equal((await state(staff)).role, "support");
      assert.equal((await state(staff)).account_type, "staff");
      const replay = await account("other@example.test", { staff_invitation: token });
      await db.query("update auth.users set invited_at=now() where id=$1", [replay]);
      assert.equal((await state(replay)).role, "user");
      await assert.rejects(ticket(email), /already registered/);
      await assert.rejects(ticket("super@example.test", "super_admin", admin), /Access denied/);
      const { rows } = await db.query(
        "select employee_id,department from billing_accounts where owner_id=$1",
        [staff],
      );
      assert.deepEqual(rows, [{ employee_id: "E123", department: "People" }]);
    },
  );
  await t.test("custom grants, in-use deletion safeguards and immediate revocation", async () => {
    custom = (await mutate(root, "role.create", null, "Case reviewer", true, [])).rows[0].id;
    await assign(root, staff, custom);
    assert.deepEqual((await state(staff)).permissions, []);
    await mutate(root, "role.update", custom, "Case review", true, ["admin.access", "users.view"]);
    assert((await state(staff)).permissions.includes("users.view"));
    await assert.rejects(mutate(root, "role.delete", custom, "", true, []), /in use/);
    await mutate(root, "role.update", custom, "Case review", false, ["admin.access", "users.view"]);
    assert.deepEqual((await state(staff)).permissions, []);
    await assert.rejects(assign(root, customer, custom), /Access denied/);
    await assign(root, staff, "employee");
    await mutate(root, "role.delete", custom, "", true, []);
    assert.equal((await db.query("select id from roles where id=$1", [custom])).rows.length, 0);
    const audit = await db.query(
      "select previous_state,new_state from admin_audit_log where admin_id=$1 and affected_user_id=$2 and action='role.assign'",
      [root, staff],
    );
    assert(audit.rows.length >= 3);
  });
  await t.test(
    "self-promotion, higher targets, protected roles and excess delegation are denied",
    async () => {
      await assert.rejects(assign(admin, admin, "super_admin"), /Access denied/);
      await assert.rejects(assign(admin, root, "user"), /Access denied/);
      await assert.rejects(assign(admin, customer, "super_admin"), /Access denied/);
      await assert.rejects(
        mutate(admin, "role.update", "user", "Public", true, ["admin.access"]),
        /Protected role/,
      );
      const limited = (
        await mutate(root, "role.create", null, "Delegated", true, [
          "admin.access",
          "roles.create",
          "roles.update",
          "roles.assign",
          "permissions.manage",
        ])
      ).rows[0].id;
      await assign(root, staff, limited);
      await assert.rejects(
        mutate(staff, "role.create", null, "Too broad", true, ["users.delete"]),
        /denied/,
      );
      await assert.rejects(
        mutate(staff, "role.update", limited, "Self", true, []),
        /Protected role/,
      );
      await assert.rejects(assign(staff, customer, "finance"), /Access denied/);
      await db.query("select change_account_access($1,$2,'user.block','suspended','HR request')", [
        root,
        staff,
      ]);
      assert.deepEqual((await state(staff)).permissions, []);
      await assert.rejects(
        mutate(staff, "role.create", null, "Blocked", true, []),
        /Access denied/,
      );
    },
  );
  await t.test(
    "last active Super Admin survives demotion, suspension, deletion and a self-service deletion lease",
    async () => {
      for (const sql of [
        "update billing_accounts set role='user' where owner_id=$1",
        "update billing_accounts set status='suspended' where owner_id=$1",
        "select begin_account_deletion($1,gen_random_uuid())",
        "delete from auth.users where id=$1",
      ]) {
        await assert.rejects(db.query(sql, [root]), /last active administrator/);
      }
    },
  );
  await t.test(
    "browser database roles cannot grant access, read staff data, or call actor-bearing RPCs",
    async () => {
      for (const role of ["anon", "authenticated"]) {
        await db.exec("set role " + role);
        try {
          for (const sql of [
            "select * from account_access",
            "select * from role_directory",
            "select * from admin_audit_log",
            "update billing_accounts set role='super_admin'",
            "insert into role_permissions values('user','admin.access')",
            "select * from admin_users()",
          ]) {
            await assert.rejects(db.exec(sql), /permission denied/);
          }
          await assert.rejects(assign(root, customer, "super_admin"), /permission denied/);
          await assert.rejects(
            mutate(root, "role.create", null, "Forged actor", true, []),
            /permission denied/,
          );
        } finally {
          await db.exec("reset role");
        }
      }
      // Exercise RLS independently from the production ACLs, inside a rolled-back transaction.
      await db.exec(
        "begin; grant select,update on public.roles to authenticated; set role authenticated",
      );
      try {
        assert.deepEqual((await db.query("select * from roles")).rows, []);
        assert.equal((await db.query("update roles set active=false returning id")).rows.length, 0);
      } finally {
        await db.exec("rollback");
      }
    },
  );
});
