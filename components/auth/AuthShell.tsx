import Link from "next/link";
import type { ReactNode } from "react";

import { Logo } from "@/components/brand/Logo";
import ThemeToggle from "@/components/ThemeToggle";

export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-[100dvh] flex-col bg-background px-5 py-6 sm:px-10">
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between">
        <Logo />
        <ThemeToggle compact />
      </div>
      <main className="mx-auto flex w-full max-w-[420px] flex-1 flex-col justify-center py-10">
        <div className="rounded-2xl border bg-card p-6 shadow-sm sm:p-8">{children}</div>
      </main>
      <p className="text-center text-xs text-muted-foreground">
        By continuing you agree to the{" "}
        <Link href="/#faq" className="underline underline-offset-2 hover:text-foreground">
          terms and privacy notes
        </Link>
        .
      </p>
    </div>
  );
}
