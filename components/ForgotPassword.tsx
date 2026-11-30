"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowLeft, Loader2, MailCheck } from "lucide-react";
import { sendPasswordResetEmail } from "@/lib/client-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/AuthForm";

export default function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim()))
      return setError("Enter a valid email, like name@example.com.");
    setError("");
    setState("sending");
    try {
      await sendPasswordResetEmail(email.trim());
    } catch (err) {
      setState("idle");
      return setError(
        err instanceof Error ? err.message : "Password reset is unavailable. Try again.",
      );
    }
    setState("sent");
  };

  if (state === "sent")
    return (
      <div className="animate-rise">
        <span className="grid size-12 place-items-center rounded-2xl bg-success-soft text-success">
          <MailCheck className="size-6" />
        </span>
        <h1 className="mt-6 type-page">Check your inbox</h1>
        <p className="mt-2 text-[15px] text-muted-foreground">
          If an account uses <span className="font-medium text-foreground">{email}</span>, a reset
          link is on its way. It expires in one hour.
        </p>
        <Button asChild size="lg" className="mt-8 w-full">
          <Link href="/sign-in">Back to sign in</Link>
        </Button>
        <button
          onClick={() => setState("idle")}
          className="mt-4 w-full cursor-pointer text-sm text-muted-foreground hover:text-foreground"
        >
          Didn&apos;t get it? Send again
        </button>
      </div>
    );

  return (
    <div className="animate-rise">
      <Link
        href="/sign-in"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Sign in
      </Link>
      <h1 className="mt-6 type-page">Reset your password</h1>
      <p className="mt-2 text-[15px] text-muted-foreground">
        Enter your account email and we&apos;ll send you a link to choose a new password.
      </p>
      <form onSubmit={submit} noValidate className="mt-8 flex flex-col gap-4">
        <Field label="Email" id="email" error={error}>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={!!error}
            placeholder="you@example.com"
          />
        </Field>
        <Button type="submit" size="lg" disabled={state === "sending"}>
          {state === "sending" && <Loader2 className="animate-spin" />} Send reset link
        </Button>
      </form>
    </div>
  );
}
