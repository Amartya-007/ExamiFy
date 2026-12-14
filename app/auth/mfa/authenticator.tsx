"use client";
import { useState } from "react";
import Link from "next/link";
import { api, jsonBody } from "@/lib/browser-api";
import { signOut } from "@/lib/client-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Setup = { secret: string; qr: string; factorId: string };
export default function Authenticator({
  factorIds,
  challenge,
  mandatory,
  enrolled,
  destination,
}: {
  factorIds: string[];
  challenge: boolean;
  mandatory: boolean;
  enrolled: boolean;
  destination: string;
}) {
  const [setup, setSetup] = useState<Setup>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [factorId, setFactorId] = useState(factorIds[0]);
  const disabling = enrolled && !challenge && factorIds.length > 0;
  const canDisable = disabling && !mandatory;
  const run = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setSuccess("");
    try {
      await operation();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const path = "/api/auth/mfa";
  return (
    <section className="grid gap-5">
      <h1 className="type-page">Two-step verification</h1>
      {enrolled && !factorIds.length && (
        <p role="alert">
          Examify cannot verify this type of sign-in factor. Contact support for help restoring
          access.
        </p>
      )}
      {!enrolled && !setup && (
        <>
          <p>
            Use an authenticator app to add a second sign-in step. Sign in again first if it has
            been more than ten minutes.
          </p>
          <Button
            disabled={busy}
            onClick={() =>
              run(async () =>
                setSetup(await api<Setup>(path, jsonBody("POST", { action: "enroll" }))),
              )
            }
          >
            Set up authenticator
          </Button>
        </>
      )}
      {setup && (
        <>
          <p>
            Scan this code in your authenticator app or enter the setup key. Keep a backup in a
            secure password manager. Anyone with the key can generate codes.
          </p>
          {/* Render the Supabase TOTP SVG data URL directly without enabling dangerouslyAllowSVG on /_next/image */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            width={192}
            height={192}
            className="mx-auto bg-white p-2"
            src={setup.qr}
            alt="Authenticator QR code. The setup key follows."
          />
          <code className="select-all break-all">{setup.secret}</code>
        </>
      )}
      {disabling && (
        <p>
          {mandatory
            ? "Your staff account requires two-step verification."
            : "Removing your authenticator signs you out on all devices. Enter a fresh code to confirm."}
        </p>
      )}
      {(setup || (factorIds.length > 0 && (challenge || canDisable))) && (
        <form
          className="grid gap-3"
          aria-busy={busy}
          onSubmit={(event) => {
            event.preventDefault();
            const code = new FormData(event.currentTarget).get("code");
            void run(async () => {
              await api(
                path,
                jsonBody("POST", {
                  action: canDisable ? "disable" : "verify",
                  factorId: setup?.factorId ?? factorId,
                  code,
                }),
              );
              setSuccess(
                canDisable
                  ? "Authenticator removed. Signing you out…"
                  : setup
                    ? "Two-step verification enabled. Redirecting…"
                    : "Verification successful. Redirecting…",
              );
              const nextUrl = canDisable ? "/sign-in" : destination;
              window.setTimeout(() => {
                window.location.replace(nextUrl);
              }, 900);
            });
          }}
        >
          {factorIds.length > 1 && (
            <label>
              Authenticator
              <select value={factorId} onChange={(e) => setFactorId(e.target.value)}>
                {factorIds.map((id, index) => (
                  <option key={id} value={id}>
                    Authenticator {index + 1}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label htmlFor="code">Six-digit authenticator code</label>
          <Input
            required
            id="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            name="code"
            pattern="[0-9]{6}"
            maxLength={6}
          />
          <Button
            className="h-auto min-h-10 whitespace-normal"
            disabled={busy || Boolean(success)}
            variant={canDisable ? "destructive" : "default"}
          >
            {busy
              ? canDisable
                ? "Removing authenticator…"
                : "Verifying code…"
              : canDisable
                ? "Remove authenticator and sign out"
                : "Verify code"}
          </Button>
        </form>
      )}
      {success && (
        <p role="status" className="rounded-lg bg-success-soft px-3 py-2.5 text-sm text-success">
          {success}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-lg bg-destructive-soft px-3 py-2.5 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      <p className="text-sm">
        Lost your device? Restore your authenticator backup or{" "}
        <Link className="underline" href="/contact">
          contact support
        </Link>{" "}
        for identity verification. Never send anyone your code, QR image or setup key.
      </p>
      {!challenge && (
        <Link className="underline" href={destination}>
          Continue
        </Link>
      )}
      <Button
        variant="outline"
        disabled={busy}
        onClick={() =>
          run(async () => {
            await signOut();
            window.location.replace("/sign-in");
          })
        }
      >
        Sign out
      </Button>
    </section>
  );
}
