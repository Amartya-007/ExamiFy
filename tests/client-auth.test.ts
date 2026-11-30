import assert from "node:assert/strict";
import test from "node:test";
import {
  signIn,
  signUp,
  signOut,
  sendPasswordResetEmail,
  changePassword,
} from "../lib/client-auth";

test("auth helpers preserve confirmation state and propagate server failures", async () => {
  const original = globalThis.fetch;
  const calls: { path: string; body: unknown }[] = [];
  globalThis.fetch = async (path, init) => {
    calls.push({
      path: String(path),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Response.json({ ok: true, signedIn: false });
  };
  try {
    assert.equal((await signUp("Candidate", "test@example.com", "secret123")).signedIn, false);
    await signIn("test@example.com", "secret123");
    await changePassword("old", "new");
    await signOut();
    assert.deepEqual(
      calls.map((call) => call.path),
      ["/api/auth/signup", "/api/auth/signin", "/api/settings/password", "/api/auth/signout"],
    );
    assert.deepEqual(calls[2].body, {
      currentPassword: "old",
      newPassword: "new",
    });
    globalThis.fetch = async () =>
      Response.json({ error: { message: "Email delivery unavailable." } }, { status: 503 });
    await assert.rejects(sendPasswordResetEmail("test@example.com"), /Email delivery unavailable/);
    await assert.rejects(signOut(), /Email delivery unavailable/);
  } finally {
    globalThis.fetch = original;
  }
});
