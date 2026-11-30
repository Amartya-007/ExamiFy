import Image from "next/image";
import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * Examify mark: a rounded square holding three bars. Read one way it is an "E";
 * read the other, a voice level meter, the moment you start speaking.
 * The middle bar carries the brand accent.
 */
export function LogoMark({ className, title = "Examify" }: { className?: string; title?: string }) {
  return (
    <Image
      src="/brain_logo_main.png"
      alt={title}
      width={64}
      height={64}
      priority
      className={cn("size-8 shrink-0 rounded-lg object-contain", className)}
    />
  );
}
export function Logo({
  href = "/",
  className,
  size = "md",
}: {
  href?: string | null;
  className?: string;
  size?: "sm" | "md" | "lg";
}) {
  const inner = (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <LogoMark
        className={size === "lg" ? "size-10" : size === "sm" ? "size-7" : "size-8"}
        title=""
      />
      {/* The original script wordmark (Grand Hotel), with the flowing brand gradient. */}
      <span
        className={cn(
          "font-wordmark text-magic-flow -mb-[0.08em] pr-[0.12em] pb-[0.08em] leading-[1.15] font-normal",
          size === "lg" ? "text-[2.1rem]" : size === "sm" ? "text-[1.5rem]" : "text-[1.75rem]",
        )}
      >
        ExamiFy
      </span>
    </span>
  );
  if (!href) return inner;
  return (
    <Link href={href} aria-label="Examify home" className="rounded-md">
      {inner}
    </Link>
  );
}
