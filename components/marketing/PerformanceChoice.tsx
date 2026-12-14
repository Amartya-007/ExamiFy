"use client";
import { useState, useSyncExternalStore } from "react";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { publicVital } from "@/lib/public-pages";

const key = "examify-performance-v1";
function allowed() {
  try {
    return localStorage.getItem(key) === "yes";
  } catch {
    return false;
  }
}
function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(key, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(key, onChange);
  };
}

export default function PerformanceChoice() {
  const enabled = useSyncExternalStore(subscribe, allowed, () => false);
  const [error, setError] = useState(false);
  function toggle() {
    try {
      localStorage.setItem(key, enabled ? "no" : "yes");
      window.dispatchEvent(new Event(key));
      setError(false);
      // Remove any previously injected measurement script and its listeners.
      if (enabled) window.location.reload();
    } catch {
      setError(true);
    }
  }
  return (
    <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-5 pb-8 text-sm text-muted-foreground sm:px-6">
      <p id="performance-description">
        Optional Vercel Speed Insights measures how quickly this home page loads on your device.
      </p>
      <button
        id="performance-choice"
        type="button"
        className="min-h-10 cursor-pointer underline underline-offset-4"
        aria-label="Performance measurement"
        aria-pressed={enabled}
        aria-describedby="performance-description"
        onClick={toggle}
      >
        Performance measurement {enabled ? "on" : "off"}
      </button>
      {error && (
        <p role="alert">
          Your browser could not save this choice. Check browser storage permissions.
        </p>
      )}
      {enabled && (
        <SpeedInsights
          beforeSend={(event) => publicVital(event, window.location.href, allowed())}
        />
      )}
    </div>
  );
}
