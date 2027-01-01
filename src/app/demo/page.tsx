import type { Metadata } from "next";
import Demo from "./Demo";
export const metadata: Metadata = { title: "Demo mode — SF 311 Workbench" };
export default function DemoPage() {
  return <Demo />;
}
