import Link from "next/link";
import { redirect } from "next/navigation";
import { privilegedDb } from "@/lib/db";
import { verifiedSession } from "@/lib/http";
import { planById } from "@/lib/billing/config";
import { AccountControls, CancelSubscription } from "./controls";

export const metadata = { title: "Restricted account", robots: { index: false } };

const PAGE_SIZE = 20;
const receiptDate = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

export default async function RestrictedAccountPage({
  searchParams,
}: PageProps<"/account-restricted">) {
  const session = await verifiedSession({ readOnly: true });
  if (!session) redirect("/sign-in");
  if (session.account.status === "active") redirect("/dashboard");

  const { page: requestedPage } = await searchParams;
  const page =
    typeof requestedPage === "string" && /^\d{1,7}$/.test(requestedPage)
      ? Math.max(1, Number(requestedPage))
      : 1;
  const offset = (page - 1) * PAGE_SIZE;
  const owner = session.user.id;
  const db = privilegedDb();
  const [payments, subscriptions] = await Promise.all([
    db
      .from("payments")
      .select("id,receipt_no,created_at")
      .eq("owner_id", owner)
      .in("status", ["captured", "refunded"])
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + PAGE_SIZE),
    db
      .from("subscriptions")
      .select("id,product_id")
      .eq("owner_id", owner)
      .in("status", ["created", "authenticated", "active", "pending", "halted"])
      .not("razorpay_id", "is", null)
      .eq("cancel_scheduled", false)
      .order("created_at", { ascending: false }),
  ]);
  const receipts = payments.data?.slice(0, PAGE_SIZE) ?? [];
  const olderReceipts = (payments.data?.length ?? 0) > PAGE_SIZE;

  return (
    <main className="mx-auto max-w-2xl space-y-8 px-5 py-12">
      <header>
        <h1 className="type-page">Your account is suspended</h1>
        <p className="mt-2 text-muted-foreground">
          You can still view past receipts, cancel subscriptions, delete your account, and sign out.
        </p>
      </header>

      <section aria-labelledby="receipts" className="rounded-2xl border bg-card p-5">
        <h2 id="receipts" className="text-lg font-semibold">
          Payment receipts
        </h2>
        {payments.error ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            Receipts are temporarily unavailable.
          </p>
        ) : receipts.length ? (
          <ul className="mt-2 divide-y">
            {receipts.map((receipt) => (
              <li key={receipt.id} className="py-3">
                <Link
                  className="underline underline-offset-4"
                  href={`/billing/receipts/${encodeURIComponent(receipt.id)}`}
                >
                  {receipt.receipt_no
                    ? `Receipt EXM-${String(receipt.receipt_no).padStart(6, "0")}`
                    : "Payment receipt"}
                  {` · ${receiptDate.format(new Date(receipt.created_at))}`}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">No receipts on this page.</p>
        )}
        {(page > 1 || olderReceipts) && (
          <nav
            aria-label="Receipt pages"
            className="mt-3 flex gap-5 text-sm underline underline-offset-4"
          >
            {page > 1 && (
              <Link href={`/account-restricted?page=${page - 1}`}>Previous receipts</Link>
            )}
            {olderReceipts && (
              <Link href={`/account-restricted?page=${page + 1}`}>Older receipts</Link>
            )}
          </nav>
        )}
      </section>

      <section aria-labelledby="subscriptions" className="rounded-2xl border bg-card p-5">
        <h2 id="subscriptions" className="text-lg font-semibold">
          Subscriptions
        </h2>
        {subscriptions.error ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            Subscriptions are temporarily unavailable.
          </p>
        ) : subscriptions.data.length ? (
          <ul className="mt-2 divide-y">
            {subscriptions.data.map((subscription) => (
              <li
                key={subscription.id}
                className="flex flex-wrap items-center justify-between gap-2 py-3"
              >
                <span>{planById(subscription.product_id)?.name ?? "Examify subscription"}</span>
                <CancelSubscription id={subscription.id} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">You have no subscriptions to cancel.</p>
        )}
      </section>

      <AccountControls />
    </main>
  );
}
