import type { NextRequest } from "next/server";
import { toAuthErrorResult } from "@/auth/http";
import { toNextResponse } from "@/auth/nextRoute";
import { requirePermission } from "@/auth/policy";
import { getCurrentUserFromRequest } from "@/auth/server";
import { adminHttp } from "@/admin/runtime";
import { handleAdminRoute } from "@/admin/nextRoute";

export async function GET(req: NextRequest) {
  try {
    const user = requirePermission(
      await getCurrentUserFromRequest(req),
      "admin:users:read",
    );
    return await handleAdminRoute(req, adminHttp.list, { user });
  } catch (err) {
    return toNextResponse(toAuthErrorResult(err));
  }
}
