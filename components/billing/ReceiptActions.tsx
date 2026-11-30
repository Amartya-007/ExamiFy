"use client";
// Page-level action bar for the receipt view.
// Lives outside the receipt document so the PDF and Print buttons are always visible.
import { useState } from "react";
import { ArrowLeft, Check, Copy, Download, ExternalLink, Printer } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { Receipt } from "@/lib/billing/receipt";

// ── Download PDF ─────────────────────────────────────────────────────────────

export function DownloadReceiptButton({ id, filename }: { id: string; filename: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function download() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/billing/receipts/${encodeURIComponent(id)}`, {
        headers: { Accept: "application/pdf" },
        cache: "no-store",
      });
      if (res.status === 401) throw new Error("Sign in again to download.");
      if (res.status === 404) throw new Error("Receipt no longer available.");
      if (!res.ok || res.headers.get("content-type")?.split(";")[0] !== "application/pdf")
        throw new Error("Could not prepare the PDF. Try again.");
      const blob = await res.blob();
      if ((await blob.slice(0, 5).text()) !== "%PDF-") throw new Error("Invalid PDF. Try again.");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : "Download failed. Check your connection.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1.5">
      <Button variant="default" disabled={busy} onClick={download} className="gap-2">
        <Download className="size-4" />
        {busy ? "Preparing…" : "Download PDF"}
      </Button>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

// ── Copy-to-clipboard cell ────────────────────────────────────────────────────

export function CopyCell({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  }

  return (
    <div className="min-w-0">
      <p className="mb-1 text-xs text-muted-foreground">{label}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all font-mono text-xs">{value}</code>
        <TooltipProvider delayDuration={300}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={copy}
                aria-label={`Copy ${label}`}
                className="shrink-0 rounded p-1 text-muted-foreground transition hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {copied ? (
                  <Check className="size-3.5 text-success" />
                ) : (
                  <Copy className="size-3.5" />
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent>{copied ? "Copied!" : "Copy"}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
    </div>
  );
}

// ── External invoice link ─────────────────────────────────────────────────────

export function InvoiceLink({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-strong hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      View Razorpay invoice
      <ExternalLink className="size-3.5 opacity-70" />
    </a>
  );
}

// ── Back link ─────────────────────────────────────────────────────────────────

export function BackToBilling({ restricted }: { restricted: boolean }) {
  return (
    <Link
      href={restricted ? "/account-restricted" : "/billing"}
      className="inline-flex items-center gap-1.5 rounded-lg px-1 text-sm text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ArrowLeft className="size-4" />
      {restricted ? "Back to account" : "Back to Billing"}
    </Link>
  );
}

// ── Full receipt shell (server-rendered content + client buttons) ──────────────

export function ReceiptShell({
  receipt,
  id,
  restricted,
  children,
}: {
  receipt: Receipt;
  id: string;
  restricted: boolean;
  children: React.ReactNode;
}) {
  return (
    <>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <BackToBilling restricted={restricted} />
          <div className="mt-1 flex items-baseline gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">Payment Receipt</h1>
            <span className="hidden font-mono text-sm text-muted-foreground sm:inline">
              {receipt.number}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" asChild>
            <a
              href={`/api/billing/receipts/${encodeURIComponent(id)}?print=1`}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Print preview (opens receipt PDF in a new tab)"
            >
              <Printer className="size-4" />
              Print preview
            </a>
          </Button>
          <DownloadReceiptButton id={id} filename={receipt.filename} />
        </div>
      </div>

      {children}
    </>
  );
}
