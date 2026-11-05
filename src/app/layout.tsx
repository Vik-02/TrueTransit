import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "leaflet/dist/leaflet.css";
import "./globals.css";
import { AppHeader } from "@/components/app-header";
import { SimRuntime } from "@/components/sim-runtime";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "TrueTransit · UVA Gold Line",
  description:
    "Shuttle tracking and context-aware arrival predictions for University of Virginia students. Demo build using simulated vehicle data.",
};

export const viewport: Viewport = {
  themeColor: "#232d4b",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} h-full antialiased`}>
      <body className="flex h-full min-h-dvh flex-col bg-background text-foreground">
        <TooltipProvider delay={250}>
          <SimRuntime />
          <AppHeader />
          <main className="flex min-h-0 flex-1 flex-col">{children}</main>
          <Toaster position="top-center" />
        </TooltipProvider>
      </body>
    </html>
  );
}
