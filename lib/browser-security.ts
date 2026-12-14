export function contentSecurityPolicy(nonce: string, dev: boolean) {
  const livekit = URL.parse(process.env.LIVEKIT_URL ?? "");
  const connections = ["'self'", "https://api.razorpay.com"];
  // The browser exchanges invite and recovery credentials directly with Supabase.
  const auth = URL.parse(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
  if (
    auth &&
    !auth.username &&
    !auth.password &&
    auth.pathname === "/" &&
    !auth.search &&
    !auth.hash &&
    !auth.host.includes("*") &&
    (auth.protocol === "https:" ||
      (dev &&
        auth.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(auth.hostname)))
  ) {
    connections.push(auth.origin);
  }
  if (livekit) {
    const { protocol, host, hostname } = livekit;
    if (protocol === "wss:" || protocol === "https:") {
      // The browser SDK also uses HTTPS for region discovery and signaling validation.
      connections.push(`wss://${host}`, `https://${host}`);
      const cloudDomain = ["livekit.cloud", "livekit.run"].find((domain) =>
        hostname.endsWith(`.${domain}`),
      );
      if (cloudDomain) connections.push(`wss://*.${cloudDomain}`, `https://*.${cloudDomain}`);
    } else if (dev && (protocol === "ws:" || protocol === "http:")) {
      connections.push(`ws://${host}`, `http://${host}`);
    }
  }

  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' https://checkout.razorpay.com${dev ? " 'unsafe-eval'" : ""}`,
    // Radix positioning, theme switching and progress indicators use browser-written styles.
    "style-src 'self' 'unsafe-inline'",
    // Profiles support HTTPS photo URLs alongside local and uploaded photos.
    "img-src 'self' https: data: blob:",
    "font-src 'self'",
    `connect-src ${connections.join(" ")}`,
    "frame-src https://api.razorpay.com https://checkout.razorpay.com",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "worker-src 'self' blob:",
    "media-src 'self' blob:",
  ].join("; ");
}
