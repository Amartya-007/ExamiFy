"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

export default function AiPause({ paused }: { paused: boolean }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const router = useRouter();
  async function update() {
    if (
      !window.confirm(
        paused
          ? "Allow new AI requests subject to the configured limits?"
          : "Pause all new AI requests? Existing streams will finish.",
      )
    )
      return;
    setPending(true);
    try {
      const response = await fetch("/api/admin/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused: !paused }),
      });
      if (!response.ok || (await response.json()).paused !== !paused) throw Error();
      setMessage(paused ? "Pause removed." : "New AI requests paused.");
      router.refresh();
    } catch {
      setMessage("Could not confirm the change. Refresh to check current status.");
    } finally {
      setPending(false);
    }
  }
  return (
    <div>
      <button
        type="button"
        className="rounded-lg border px-3 py-2 text-sm font-semibold"
        disabled={pending}
        onClick={update}
      >
        {pending ? "Updating…" : paused ? "Resume AI" : "Pause AI"}
      </button>
      <p role="status" className="text-sm">
        {message}
      </p>
    </div>
  );
}
