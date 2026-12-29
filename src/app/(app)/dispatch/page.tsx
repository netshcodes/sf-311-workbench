import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { dispatchAccessForRole } from "@/auth/nav";
import { AUTH_ROUTES } from "@/auth/routes";
import { getCurrentUser } from "@/auth/server";
import Workbench from "@/components/Workbench";

export const metadata: Metadata = { title: "Dispatch — SF 311 Workbench" };
export const dynamic = "force-dynamic";

export default async function DispatchPage() {
  const user = await getCurrentUser();
  if (!user) redirect(AUTH_ROUTES.login);
  const { canTriage } = dispatchAccessForRole(user.role);
  return <Workbench canTriage={canTriage} />;
}
