import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { Logo } from "@/components/brand/Logo";
import ThemeToggle from "@/components/ThemeToggle";
import { PublicNav } from "./public-nav";

const pages = [
  { href: "/pricing", label: "Pricing" },
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/refunds", label: "Refunds" },
  { href: "/contact", label: "Contact" },
];

export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-card focus:p-4"
      >
        Skip to content
      </a>
      <header className="border-b bg-card">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 px-3 min-[380px]:px-5 sm:px-8">
          <div className="flex h-16 items-center">
            <Logo />
          </div>
          <PublicNav pages={pages} />
          <div className="flex items-center gap-3">
            <ThemeToggle compact />
            <Link
              href="/"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-full border px-4 text-sm font-medium hover:bg-surface"
            >
              Home <ArrowUpRight className="size-4" />
            </Link>
          </div>
        </div>
      </header>
      <main
        id="main"
        className="mx-auto w-full max-w-6xl flex-1 px-5 pt-6 pb-16 sm:px-8 sm:pt-10 lg:pb-24"
      >
        {children}
      </main>
      <footer className="border-t bg-card">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-6 sm:px-8">
          <Logo size="sm" />
          <nav aria-label="Footer" className="flex flex-wrap gap-x-5 text-sm text-muted-foreground">
            {pages.map(({ href, label }) => (
              <Link
                key={href}
                href={href}
                className="inline-flex min-h-11 items-center hover:text-foreground"
              >
                {label}
              </Link>
            ))}
          </nav>
        </div>
      </footer>
    </div>
  );
}
