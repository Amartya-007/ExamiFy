/**
 * Layout for policy pages. Text marked with <Fill> is a placeholder the business must
 * replace with its own details before going live (Razorpay reviews these pages).
 */
export function Fill({ children }: { children: React.ReactNode }) {
  return <mark className="rounded bg-warning-soft px-1 text-warning">[{children}]</mark>;
}

export default function LegalDoc({
  title,
  updated,
  children,
  draft = false,
}: {
  title: string;
  updated: string;
  children: React.ReactNode;
  draft?: boolean;
}) {
  return (
    <article className="max-w-[68ch]">
      <h1 className="type-page">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">Last updated {updated}</p>
      {draft && (
        <p className="mt-4 rounded-2xl border border-dashed p-4 text-sm text-muted-foreground">
          Draft policy pending confirmation by the project owner.
        </p>
      )}
      <div className="legal-prose mt-10">{children}</div>
    </article>
  );
}
