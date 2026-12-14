import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { CalendarDays, List } from "lucide-react";
import PublicHero from "./PublicHero";

export type PolicySection = { id: string; title: string; content: ReactNode };

export default function LegalDoc({
  title,
  intro,
  icon,
  sections,
}: {
  title: string;
  intro: string;
  icon: LucideIcon;
  sections: PolicySection[];
}) {
  return (
    <article>
      <PublicHero title={title} intro={intro} icon={icon}>
        <p className="mt-5 flex items-center gap-2 text-sm text-muted-foreground">
          <CalendarDays aria-hidden="true" className="size-4" /> Updated{" "}
          <time dateTime="2026-12-01">1 December 2026</time>
        </p>
      </PublicHero>
      <div className="mt-8 grid items-start gap-8 md:grid-cols-[13rem_minmax(0,1fr)] lg:mt-11 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-16">
        <nav
          aria-label="On this page"
          className="rounded-2xl border bg-card p-5 md:sticky md:top-5"
        >
          <h2 className="mb-3 flex items-center gap-2 text-base font-semibold">
            <List aria-hidden="true" className="size-4 text-brand-strong" /> On this page
          </h2>
          <ul className="grid gap-x-3 sm:grid-cols-2 md:grid-cols-1">
            {sections.map((s) => (
              <li key={s.id}>
                <a
                  className="block rounded-md py-2 text-sm leading-snug text-muted-foreground hover:text-brand-strong hover:underline"
                  href={`#${s.id}`}
                >
                  {s.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="max-w-[70ch] divide-y">
          {sections.map((s) => (
            <section
              key={s.id}
              id={s.id}
              aria-labelledby={`${s.id}-heading`}
              className="scroll-mt-6 py-7 first:pt-0 last:pb-0"
            >
              <h2 id={`${s.id}-heading`} className="mb-3 text-2xl font-semibold tracking-tight">
                {s.title}
              </h2>
              <div className="space-y-3 text-base leading-[1.8] text-foreground/80 [&_a]:font-medium [&_a]:text-brand-strong [&_a]:underline [&_a]:underline-offset-4 [&_li]:pl-1 [&_strong]:font-semibold [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5">
                {s.content}
              </div>
            </section>
          ))}
        </div>
      </div>
    </article>
  );
}
