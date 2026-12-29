import type { NextRequest } from "next/server";
import { toAuthErrorResult } from "@/auth/http";
import { toNextResponse } from "@/auth/nextRoute";
import { requirePermission } from "@/auth/policy";
import { getCurrentUserFromRequest } from "@/auth/server";
import { adminHttp } from "@/admin/runtime";
import { handleAdminRoute } from "@/admin/nextRoute";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = requirePermission(
      await getCurrentUserFromRequest(req),
      "admin:users:manage",
    );
    const { id } = await context.params;
    return await handleAdminRoute(req, adminHttp.updateAccess, {
      user,
      userId: id,
      parseJsonBody: true,
    });
  } catch (err) {
    return toNextResponse(toAuthErrorResult(err));
  }
}
