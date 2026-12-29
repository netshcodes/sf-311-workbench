"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { isNavItemActive, type NavItem } from "@/auth/nav";
import { AUTH_ROUTES } from "@/auth/routes";
import type { Role } from "@/auth/types";

export default function AppNav(props: {
  items: NavItem[];
  user: { email: string; role: Role };
}) {
  const { items, user } = props;
  const pathname = usePathname();
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState(false);

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(false);
    try {
      const res = await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
      if (!res.ok) {
        setSignOutError(true);
        setSigningOut(false);
        return;
      }
      router.replace(AUTH_ROUTES.login);
      router.refresh();
    } catch {
      setSignOutError(true);
      setSigningOut(false);
    }
  }

  return (
    <header className="app-nav">
      <div className="app-nav-inner">
        <Link href={AUTH_ROUTES.dispatch} className="app-brand">
          SF 311 <span className="app-brand-sub">Dispatch Workbench</span>
        </Link>
        <nav className="app-nav-links" aria-label="Primary">
          {items.map((item) => (
            <Link
              key={item.key}
              href={item.href}
              className="app-nav-link"
              aria-current={
                isNavItemActive(pathname ?? "", item.href) ? "page" : undefined
              }
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="app-nav-user">
          <span className="app-user-email" title={user.email}>
            {user.email}
          </span>
          <span className={`role-badge role-${user.role.toLowerCase()}`}>
            {user.role}
          </span>
          <button
            type="button"
            className="app-signout"
            onClick={handleSignOut}
            disabled={signingOut}
          >
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
          {signOutError && (
            <span className="app-user-error" role="alert">
              Sign out failed
            </span>
          )}
        </div>
      </div>
    </header>
  );
}
