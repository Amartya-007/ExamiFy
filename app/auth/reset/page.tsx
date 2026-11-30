"use client";

import Link from "next/link";
import { useState } from "react";
import { api, jsonBody } from "@/lib/browser-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export default function ResetPassword() {
  const [pending, setPending] = useState(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState("");

  return (
    <section className="animate-rise">
      <h1 className="type-page">Choose a new password</h1>
      {complete ? (
        <>
          <p className="mt-2 text-[15px] text-muted-foreground" role="status">
            Password updated.
          </p>
          <Link
            href="/dashboard"
            className="mt-6 inline-flex min-h-10 items-center text-sm font-medium text-foreground underline-offset-2 hover:underline"
          >
            Continue to your dashboard
          </Link>
        </>
      ) : (
        <form
          aria-busy={pending}
          className="mt-8 flex flex-col gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (pending) return;
            const fields = new FormData(event.currentTarget);
            const password = fields.get("password");
            if (password !== fields.get("confirmPassword")) {
              setError("The passwords do not match.");
              return;
            }
            setPending(true);
            setError("");
            try {
              await api("/api/auth/password", jsonBody("POST", { password }));
              setComplete(true);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setPending(false);
            }
          }}
        >
          <div className="grid gap-1.5">
            <label htmlFor="new-password" className="text-sm font-medium">
              New password
            </label>
            <Input
              id="new-password"
              type="password"
              name="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              required
            />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="confirm-password" className="text-sm font-medium">
              Confirm password
            </label>
            <Input
              id="confirm-password"
              type="password"
              name="confirmPassword"
              autoComplete="new-password"
              minLength={8}
              maxLength={128}
              required
            />
          </div>
          {error && (
            <p
              className="rounded-lg bg-destructive-soft px-3 py-2.5 text-sm text-destructive"
              role="alert"
            >
              {error}
            </p>
          )}
          <Button type="submit" size="lg" className="mt-1 w-full" disabled={pending}>
            {pending ? "Saving password" : "Save password"}
          </Button>
        </form>
      )}
      {!complete && (
        <nav className="mt-6 text-center">
          <Link
            href="/forgot-password"
            className="text-sm font-medium text-foreground underline-offset-2 hover:underline"
          >
            Request a new reset link
          </Link>
        </nav>
      )}
    </section>
  );
}
