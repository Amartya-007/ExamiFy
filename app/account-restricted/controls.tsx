"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { deleteAccount } from "@/lib/actions/auth.action";
import { cancelSubscription } from "@/lib/billing/client";
import { signOut } from "@/lib/client-auth";

export function CancelSubscription({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function cancel() {
    if (!window.confirm("Cancel this subscription?")) return;
    setBusy(true);
    setError("");
    try {
      await cancelSubscription(id);
      toast.success("Subscription cancellation confirmed.");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not cancel the subscription.");
      setBusy(false);
    }
  }

  return (
    <div>
      <Button type="button" variant="outline" size="sm" onClick={cancel} disabled={busy}>
        {busy ? "Cancelling…" : "Cancel subscription"}
      </Button>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function AccountControls() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function finish(remove: boolean) {
    if (remove && !window.confirm("Permanently delete your account, interviews and reports?"))
      return;
    setBusy(true);
    setError("");
    try {
      if (remove) {
        const result = await deleteAccount();
        if (!result.success) throw new Error(result.message || "Could not delete your account.");
      } else {
        await signOut();
      }
      router.replace("/sign-in");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Request failed. Try again.");
      setBusy(false);
    }
  }

  return (
    <section aria-label="Account actions">
      <div className="flex flex-wrap gap-3">
        <Button type="button" variant="outline" disabled={busy} onClick={() => finish(false)}>
          Sign out
        </Button>
        <Button type="button" variant="destructive" disabled={busy} onClick={() => finish(true)}>
          Delete account
        </Button>
      </div>
      <p className="mt-3 text-sm text-muted-foreground">
        Account deletion requires a recent sign-in. Sign out and sign back in if asked.
      </p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
