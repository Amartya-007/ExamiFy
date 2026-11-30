"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { getBalance, type Balance } from "@/lib/billing/client";
import { interviewCost } from "@/lib/billing/config";
import Paywall, { type PaywallRequest } from "@/components/billing/Paywall";
type Ctx = {
  balance: Balance;
  refresh: () => Promise<Balance>;
  setBalance: (b: Balance) => void;
  /** Opens the payment wall. Resolves true if the user ended up with enough credits. */
  openPaywall: (req?: Omit<PaywallRequest, "resolve">) => Promise<boolean>;
  /** True if the balance covers an interview with this many questions; otherwise opens the paywall. */
  ensureCredits: (questions: number, context?: string) => Promise<boolean>;
};
const BillingContext = createContext<Ctx | null>(null);
export function useBilling() {
  const ctx = useContext(BillingContext);
  if (!ctx) throw new Error("useBilling must be used inside <BillingProvider>");
  return ctx;
}
export default function BillingProvider({
  initial,
  user,
  children,
}: {
  initial: Balance;
  user: { name: string; email: string };
  children: React.ReactNode;
}) {
  const [balance, setBalance] = useState<Balance>(initial);
  const [request, setRequest] = useState<PaywallRequest | null>(null);
  // Each opening gets a fresh Paywall, so no selection or checkout state carries over.
  const [requestKey, setRequestKey] = useState(0);
  const refresh = useCallback(async () => {
    const b = await getBalance();
    setBalance(b);
    return b;
  }, []);
  useEffect(() => {
    const on = () => void refresh().catch(() => {});
    on();
    window.addEventListener("focus", on);
    return () => window.removeEventListener("focus", on);
  }, [refresh]);
  const openPaywall = useCallback(
    (req: Omit<PaywallRequest, "resolve"> = {}) =>
      new Promise<boolean>((resolve) => {
        setRequestKey((k) => k + 1);
        setRequest({ ...req, resolve });
      }),
    [],
  );
  const ensureCredits = useCallback(
    async (questions: number, context?: string) => {
      const needed = interviewCost(questions);
      const current = (await refresh().catch(() => balance)).credits;
      if (current >= needed) return true;
      return openPaywall({ needed, context });
    },
    [balance, openPaywall, refresh],
  );
  const value = useMemo(
    () => ({ balance, refresh, setBalance, openPaywall, ensureCredits }),
    [balance, refresh, openPaywall, ensureCredits],
  );
  return (
    <BillingContext.Provider value={value}>
      {children}
      <Paywall
        key={requestKey}
        request={request}
        balance={balance}
        user={user}
        onBalance={setBalance}
        onClose={(ok) => {
          request?.resolve(ok);
          setRequest(null);
        }}
      />
    </BillingContext.Provider>
  );
}
