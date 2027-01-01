"use client";
import Link from "next/link";
import { useState } from "react";
import Workbench from "@/components/Workbench";
import { createDemoSession } from "./session";

export default function Demo() {
  const [session, setSession] = useState(() => createDemoSession());
  return (
    <div className="app-shell demo-shell">
      <header className="app-nav">
        <nav className="app-nav-inner" aria-label="Demo">
          <span className="app-brand">
            SF 311 <span className="app-brand-sub">Dispatch</span>
          </span>
          <strong className="demo-chip">Demo mode</strong>
          <Link href="/about">About</Link>
          <button
            className="app-signout"
            onClick={() => setSession(createDemoSession())}
          >
            Reset
          </button>
          <Link href="/login">Exit</Link>
        </nav>
      </header>
      <Workbench canTriage demo={session} />
    </div>
  );
}
