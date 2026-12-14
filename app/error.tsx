"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function ErrorPage({ retry }: { retry: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <div
      className="flex min-h-[70dvh] flex-col items-center justify-center px-6 text-center"
      role="alert"
    >
      <span className="grid size-12 place-items-center rounded-2xl bg-destructive-soft text-destructive">
        <AlertTriangle className="size-5" />
      </span>
      <h1 ref={heading} tabIndex={-1} className="mt-6 type-page">
        This page is temporarily unavailable
      </h1>
      <p className="mt-2 max-w-sm text-[15px] text-muted-foreground">
        Try loading the page again. If the problem continues, contact support.
      </p>
      <div className="mt-8 flex flex-wrap justify-center gap-2">
        <Button type="button" onClick={() => retry()}>
          <RotateCcw /> Try again
        </Button>
        <Button asChild variant="outline">
          <Link href="/">Back to home</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/contact">Contact support</Link>
        </Button>
      </div>
    </div>
  );
}
