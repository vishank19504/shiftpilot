import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ServiceWorker } from "@/components/ServiceWorker";
import { Toaster } from "@/components/ui";
import { SessionProvider } from "@/lib/session";
import "./globals.css";

export const metadata: Metadata = {
  title: "ShiftPilot",
  description: "Shift scheduling for hourly campus teams",
  manifest: "/manifest.json",
};

export const viewport: Viewport = { themeColor: "#2a55e0" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <SessionProvider>{children}</SessionProvider>
        <Toaster />
        <ServiceWorker />
      </body>
    </html>
  );
}
