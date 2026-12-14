"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export function PublicNav({ pages }: { pages: { href: string; label: string }[] }) {
  const path = usePathname();
  return (
    <nav
      aria-label="Public pages"
      className="order-last flex w-full items-center justify-between gap-0 border-t sm:justify-center md:order-none md:w-auto md:gap-2 md:border-0"
    >
      {pages.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          aria-current={path === href ? "page" : undefined}
          className={cn(
            "my-1.5 inline-flex min-h-10 items-center rounded-lg px-1 text-sm font-medium sm:px-3",
            path === href
              ? "bg-brand-soft text-brand-strong"
              : "text-muted-foreground hover:bg-surface hover:text-foreground",
          )}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
