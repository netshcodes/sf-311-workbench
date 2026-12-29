import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AUTH_ROUTES } from "@/auth/routes";
import { getCurrentUser } from "@/auth/server";
import { listAdminUsers } from "@/db/adminUsers";
import { listRoleAudit } from "@/db/roleAudit";
import {
  ADMIN_AUDIT_FEED_LIMIT,
  adminAccessForRole,
  toAdminUserView,
  toRoleAuditView,
} from "@/domain/admin";
import AdminUsersClient from "./AdminUsersClient";

export const metadata: Metadata = { title: "User access — SF 311 Workbench" };
export const dynamic = "force-dynamic";

export default async function AdminUsersPage() {
  const user = await getCurrentUser();
  if (!user) redirect(AUTH_ROUTES.login);
  // Gate on live session role BEFORE any admin query or serialization.
  if (!adminAccessForRole(user.role).canView) redirect(AUTH_ROUTES.dispatch);
  const [users, audit] = await Promise.all([
    listAdminUsers(),
    listRoleAudit(ADMIN_AUDIT_FEED_LIMIT),
  ]);
  return (
    <AdminUsersClient
      currentUserId={user.id}
      initialUsers={users.map(toAdminUserView)}
      initialAudit={audit.map(toRoleAuditView)}
    />
  );
}
