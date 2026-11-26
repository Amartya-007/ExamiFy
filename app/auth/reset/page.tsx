"use client";
import { useState } from "react";
export default function ResetPassword() {
  const [message, setMessage] = useState("");
  return (
    <main>
      <h1>Choose a new password</h1>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const password = new FormData(event.currentTarget).get("password");
          try {
            const response = await fetch("/api/auth/password", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ password }),
            });
            setMessage(
              response.ok
                ? "Password updated."
                : "Unable to update password. Request a new link.",
            );
          } catch {
            setMessage("Connection failed. Try again.");
          }
        }}
      >
        <label>
          New password{" "}
          <input
            type="password"
            name="password"
            autoComplete="new-password"
            minLength={8}
            maxLength={128}
            required
          />
        </label>
        <button type="submit">Save password</button>
      </form>
      <p role="status">{message}</p>
    </main>
  );
}
