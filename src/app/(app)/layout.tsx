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
    </div>
  );
}
