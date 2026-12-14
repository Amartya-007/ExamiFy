import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "@fontsource-variable/bricolage-grotesque/standard.css";
import "@fontsource-variable/instrument-sans";
import "@fontsource/grand-hotel";
import { GeistMono } from "geist/font/mono";
import { publicOrigin } from "@/lib/public-pages";

import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(publicOrigin()),
  title: { default: "Examify: AI mock interviews with instant feedback", template: "%s · Examify" },
  description:
    "Practice real interviews out loud with an AI interviewer, then get a scored report across five categories with the full transcript. Practice smarter. Perform better.",
  openGraph: {
    title: "Examify: AI mock interviews",
    description: "Practice out loud with an AI interviewer and get scored feedback.",
    type: "website",
    images: [{url:"/brain_logo_main.png",alt:"Examify"}],
  },
  twitter: { card: "summary", images: ["/brain_logo_main.png"] },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8f9fd" },
    { media: "(prefers-color-scheme: dark)", color: "#0b1024" },
  ],
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={GeistMono.variable}>
        <ThemeProvider nonce={nonce}>
          <TooltipProvider delayDuration={200}>
            {children}
            <Toaster position="top-center" richColors closeButton />
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
