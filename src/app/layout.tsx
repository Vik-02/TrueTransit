import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "leaflet/dist/leaflet.css";
import "./globals.css";
import { AppHeader } from "@/components/app-header";
import { LiveRuntime } from "@/components/live-runtime";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "TrueTransit · UVA buses",
  description:
    "Live UVA bus tracking: every UTS line plus the CAT routes that serve Grounds, with AI arrival predictions learned from recorded trips.",
};

export const viewport: Viewport = {
  themeColor: "#232d4b",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} h-full antialiased`}>
      <body className="flex h-full min-h-dvh flex-col bg-background text-foreground">
        <TooltipProvider delay={250}>
          <LiveRuntime />
          <AppHeader />
          <main className="flex min-h-0 flex-1 flex-col">{children}</main>
          <Toaster position="top-center" />
        </TooltipProvider>
      </body>
    </html>
  );
}
