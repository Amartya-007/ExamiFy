"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, jsonBody } from "@/lib/browser-api";

type PageState = "checking" | "password" | "confirmed" | "invalid" | "complete";

export default function AcceptInvitePage() {
  const router = useRouter();
  const client = useRef<SupabaseClient | null>(null);
  const [state, setState] = useState<PageState>("checking");
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const type = new URLSearchParams(window.location.hash.slice(1)).get("type");
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
      {
        auth: {
          autoRefreshToken: false,
          detectSessionInUrl: true,
          flowType: "implicit",
          persistSession: false,
        },
      },
    );
    client.current = supabase;
    void supabase.auth
      .getSession()
      .then(({ data, error: sessionError }) => {
        const sessionEmail = data.session?.user.email;
        if (sessionError || !sessionEmail) {
          setState("invalid");
          return;
        }
        setEmail(sessionEmail);
        setState(type === "invite" || type === "recovery" ? "password" : "confirmed");
      })
      .catch(() => setState("invalid"));
  }, []);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !client.current) return;
    const form = new FormData(event.currentTarget);
    const password = form.get("password");
    if (typeof password !== "string" || password.length < 8 || password.length > 128) {
      setError("Use at least 8 characters.");
      return;
    }
    if (!/[0-9]|[^A-Za-z]/.test(password)) {
      setError("Add a number or symbol.");
      return;
    }
    if (password !== form.get("confirmPassword")) {
      setError("The passwords do not match.");
      return;
    }

    setPending(true);
    setError("");
    try {
      const { error: updateError } = await client.current.auth.updateUser({ password });
      if (updateError) throw updateError;
    } catch {
      setError("Could not save this password. Request a fresh setup link and try again.");
      setPending(false);
      return;
    }

    setState("complete");
    try {
      const result = await api<{ restricted?: boolean }>(
        "/api/auth/signin",
        jsonBody("POST", { email, password }),
      );
      router.replace(result.restricted ? "/account-restricted" : "/dashboard");
      router.refresh();
    } catch {
      setPending(false);
      setError("Your password is saved. Sign in with it to continue.");
    }
  };

  return (
    <section className="animate-rise">
      {state === "checking" && (
        <>
          <h1 className="type-page">Checking your link</h1>
          <p className="mt-2 text-[15px] text-muted-foreground" role="status">
            One moment…
          </p>
        </>
      )}
      {state === "password" && (
        <>
          <h1 className="type-page">Set your password</h1>
          <p className="mt-2 text-[15px] text-muted-foreground">
            Choose a password for <span className="break-all text-foreground">{email}</span>. You
            can change it later in Settings.
          </p>
          <form onSubmit={submit} aria-busy={pending} className="mt-8 flex flex-col gap-4">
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
                aria-describedby="password-hint"
              />
              <p id="password-hint" className="text-[13px] text-muted-foreground">
                At least 8 characters, with a number or symbol.
              </p>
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
              {pending && <LoaderCircle className="animate-spin" aria-hidden="true" />}
              {pending ? "Saving password" : "Set password and continue"}
            </Button>
          </form>
        </>
      )}
      {state === "confirmed" && (
        <>
          <h1 className="type-page">Email confirmed</h1>
          <p className="mt-2 text-[15px] text-muted-foreground">
            Your email is confirmed. Sign in to continue.
          </p>
          <Button asChild size="lg" className="mt-8 w-full">
            <Link href="/sign-in">Sign in</Link>
          </Button>
        </>
      )}
      {state === "invalid" && (
        <>
          <h1 className="type-page">Link expired or already used</h1>
          <p className="mt-2 text-[15px] text-muted-foreground">
            This setup link is no longer valid. Ask the administrator to resend it or create your
            account with a password.
          </p>
          <Button asChild variant="outline" size="lg" className="mt-8 w-full">
            <Link href="/sign-in">Return to sign in</Link>
          </Button>
        </>
      )}
      {state === "complete" && !error && (
        <>
          <h1 className="type-page">Password saved</h1>
          <p className="mt-2 text-[15px] text-muted-foreground">
            Taking you to your Examify account…
          </p>
          <p className="mt-4 text-sm text-muted-foreground" role="status">
            Please wait.
          </p>
        </>
      )}
      {state === "complete" && error && (
        <>
          <h1 className="type-page">Password saved</h1>
          <p className="mt-2 text-[15px] text-muted-foreground" role="alert">
            {error}
          </p>
          <Link
            href="/sign-in"
            className="mt-6 inline-flex min-h-10 items-center text-sm font-medium text-foreground underline-offset-2 hover:underline"
          >
            Sign in with your new password
          </Link>
        </>
      )}
    </section>
  );
}
