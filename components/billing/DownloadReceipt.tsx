"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";

export function DownloadReceipt({ id, filename }: { id: string; filename: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function download() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/billing/receipts/${encodeURIComponent(id)}`, {
        headers: { Accept: "application/pdf" },
        cache: "no-store",
      });
      if (response.status === 401) throw new Error("Sign in again to download your receipt.");
      if (response.status === 404) throw new Error("This receipt is no longer available.");
      if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "application/pdf")
        throw new Error("We couldn’t prepare the PDF. Please try again.");
      const file = await response.blob();
      if ((await file.slice(0, 5).text()) !== "%PDF-")
        throw new Error("The PDF could not be read. Please try again.");
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (cause) {
      setError(
        cause instanceof Error && !(cause instanceof TypeError)
          ? cause.message
          : "Download failed. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant="brand" onClick={download} disabled={busy}>
        <Download />
        {busy ? "Preparing PDF…" : "Download PDF"}
      </Button>
      {error && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      )}
    </>
  );
}
