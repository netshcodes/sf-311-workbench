import type { ReactNode } from "react";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="auth-shell">
      <div className="auth-frame">
        <header className="auth-masthead">
          <span className="auth-eyebrow">SF 311 · Civic Incident Workbench</span>
        </header>
        {children}
        <footer className="auth-footer">City &amp; County of San Francisco · Internal use</footer>
      </div>
    </main>
  );
}
