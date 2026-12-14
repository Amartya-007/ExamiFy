"use client";

import Link from "next/link";

// The root layout and its providers may themselves be unavailable.
export default function GlobalError({ retry }: { retry: () => void }) {
  return (
    <html lang="en">
      <head>
        <title>Examify is temporarily unavailable</title>
        <meta name="robots" content="noindex" />
      </head>
      <body>
        <main
          style={{
            maxWidth: "32rem",
            margin: "12vh auto",
            padding: "1.5rem",
            fontFamily: "system-ui, sans-serif",
          }}
        >
          <h1>Examify is temporarily unavailable</h1>
          <p>
            Try loading this page again. If the problem continues, please come back in a few
            minutes.
          </p>
          <button
            type="button"
            autoFocus
            style={{ font: "inherit", padding: "0.75rem 1rem" }}
            onClick={() => retry()}
          >
            Try again
          </button>{" "}
          <Link href="/" prefetch={false}>
            Back to home
          </Link>
        </main>
      </body>
    </html>
  );
}
