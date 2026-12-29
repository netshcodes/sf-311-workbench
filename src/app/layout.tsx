import type { Metadata } from "next";
import { Inter, Newsreader } from "next/font/google";
import "maplibre-gl/dist/maplibre-gl.css";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });
const newsreader = Newsreader({ subsets: ["latin"], variable: "--font-serif" });

export const metadata: Metadata = {
  title: "SF 311 — Civic Incident Workbench",
  description: "Operational dispatch & spatial-temporal triage over DataSF 311",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${inter.variable} ${newsreader.variable}`}>
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
