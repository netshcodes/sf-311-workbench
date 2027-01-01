import Link from "next/link";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { visibleNavItems } from "@/auth/nav";
import { AUTH_ROUTES } from "@/auth/routes";
import { getCurrentUser } from "@/auth/server";
import AppNav from "@/components/AppNav";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect(AUTH_ROUTES.login);
  const items = visibleNavItems(user.role);
  return (
    <div className="app-shell">
      <AppNav items={items} user={{ email: user.email, role: user.role }} />
      <div className="app-main">{children}</div>
      <footer className="app-footer">
        <span>
          Built by{" "}
          <a
            href="https://github.com/netshcodes"
            target="_blank"
            rel="noopener noreferrer"
          >
            @netshcodes
          </a>{" "}
          · MIT License · <Link href="/about">How it’s built</Link>
        </span>
        <span>
          Data from{" "}
          <a
            href="https://data.sfgov.org/City-Infrastructure/311-Cases/vw6y-z8j6"
            target="_blank"
            rel="noopener noreferrer"
          >
            DataSF 311 Service Requests
          </a>
        </span>
      </footer>
    </div>
  );
}
