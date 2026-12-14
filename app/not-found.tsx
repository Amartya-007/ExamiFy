import Link from "next/link";
import { Logo } from "@/components/brand/Logo";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center px-6 text-center">
      <Logo href={null} />
      <p className="num mt-12 text-sm text-muted-foreground">404</p>
      <h1 className="mt-2 type-page" tabIndex={-1}>
        Page not found
      </h1>
      <p className="mt-2 max-w-sm text-[15px] text-muted-foreground">
        The link may have expired, or your account may not have access. Check the link and make sure
        you&apos;re signed in to the right account.
      </p>
      <div className="mt-8 flex flex-wrap justify-center gap-2">
        <Button asChild>
          <Link href="/dashboard">Go to dashboard</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/">Back to home</Link>
        </Button>
      </div>
    </main>
  );
}
