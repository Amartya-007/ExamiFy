import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

export default function PublicHero({
  title,
  intro,
  icon: Icon,
  children,
}: {
  title: string;
  intro: string;
  icon: LucideIcon;
  children?: ReactNode;
}) {
  return (
    <header className="relative isolate overflow-hidden rounded-3xl border bg-card">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-0 hidden w-[36%] overflow-hidden sm:block"
      >
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_right,var(--brand-soft),transparent_75%)]" />
        <div className="absolute inset-0 bg-[radial-gradient(var(--input)_1px,transparent_1px)] bg-size-[12px_12px] mask-l-from-50%" />
        <div className="absolute top-1/2 left-[54%] grid size-52 -translate-1/2 place-items-center rounded-full border border-brand/10 lg:size-64">
          <div className="grid size-[74%] place-items-center rounded-full border border-brand/20">
            <div className="grid size-[66%] -rotate-6 place-items-center rounded-3xl border border-brand/25 bg-card text-brand-strong shadow-[0_12px_30px_var(--brand-soft)]">
              <Icon className="size-[50%]" strokeWidth={1.35} />
            </div>
          </div>
        </div>
      </div>
      <div className="relative px-6 py-8 sm:w-[68%] sm:px-9 sm:py-10 lg:px-12 lg:py-12">
        <h1 className="text-[clamp(2.3rem,5.4vw,4.1rem)] leading-[1.02] font-semibold tracking-[-0.055em]">
          {title}
        </h1>
        <p className="mt-4 max-w-[52ch] text-base leading-relaxed text-muted-foreground sm:text-lg">
          {intro}
        </p>
        {children}
      </div>
    </header>
  );
}
