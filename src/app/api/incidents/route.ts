import type { NextRequest } from "next/server";
import { toAuthErrorResult } from "@/auth/http";
import { toNextResponse } from "@/auth/nextRoute";
import { requirePermission } from "@/auth/policy";
import { getCurrentUserFromRequest } from "@/auth/server";
import { incidentHttp } from "@/incidents/runtime";
import { handleIncidentRoute } from "@/incidents/nextRoute";

export async function GET(req: NextRequest) {
  try {
    const user = requirePermission(
      await getCurrentUserFromRequest(req),
      "incidents:read",
    );
    return await handleIncidentRoute(req, incidentHttp.list, { user });
  } catch (err) {
    return toNextResponse(toAuthErrorResult(err));
  }
}
