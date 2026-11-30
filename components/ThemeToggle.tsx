"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect } from "react";
import { useBrowserValue } from "@/lib/use-browser-value";
import { cn } from "@/lib/utils";
import { api, jsonBody } from "@/lib/browser-api";
import { toast } from "sonner";

const OPTIONS = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System", Icon: Monitor },
] as const;

/** Segmented Light / Dark / System switch. `compact` shows a single cycling button. */
export function ThemeToggle({
  compact = false,
  className,
  persist = false,
}: {
  compact?: boolean;
  className?: string;
  persist?: boolean;
}) {
  const { theme, setTheme, resolvedTheme } = useTheme();
  // False during SSR and hydration, true after: the theme is only known in the browser.
  const mounted = useBrowserValue(() => true, false);
  useEffect(() => {
    if (!persist) return;
    let active = true;
    api<{ preferences: { theme: string } }>("/api/settings")
      .then(({ preferences }) => {
        if (active) {
          setTheme(preferences.theme);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [setTheme, persist]);
  const choose = async (value: "light" | "dark" | "system") => {
    try {
      if (persist) await api("/api/settings", jsonBody("PATCH", { theme: value }));
      setTheme(value);
    } catch {
      toast.error("Could not save your theme. Try again.");
    }
  };

  if (compact) {
    const next = mounted && resolvedTheme === "dark" ? "light" : "dark";
    return (
      <button
        type="button"
        onClick={() => void choose(next)}
        aria-label={`Switch to ${next} theme`}
        className={cn(
          "grid size-9 place-items-center rounded-lg text-muted-foreground transition hover:bg-accent hover:text-foreground",
          className,
        )}
      >
        {mounted && resolvedTheme === "dark" ? (
          <Sun className="size-4" />
        ) : (
          <Moon className="size-4" />
        )}
      </button>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      className={cn("inline-flex rounded-lg border bg-surface p-0.5", className)}
    >
      {OPTIONS.map(({ value, label, Icon }) => {
        const on = mounted && theme === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => void choose(value)}
            className={cn(
              "inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 text-[13px] transition",
              on
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
            {label}
          </button>
        );
      })}
    </div>
  );
}
export default ThemeToggle;
